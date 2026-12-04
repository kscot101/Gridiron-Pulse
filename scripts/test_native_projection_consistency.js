'use strict';
// Exercise the real native renderer with the shared saved-forecast validator.
// No browser, network or forecast-ledger mutation is used.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');
const NOW=Date.parse('2026-12-04T15:00:00Z'),HOUR=3600000;
const iso=t=>new Date(t).toISOString();
const clone=v=>JSON.parse(JSON.stringify(v));
function fixture(){
  const row={id:'game|123|v2.1-tracked-1',gameId:'game',athleteId:'123',playerName:'Player',position:'QB',team:'AAA',opponent:'BBB',season:2026,week:13,model:'v2.1-tracked-1',kickoff:iso(NOW+2*24*HOUR),recordedAt:iso(NOW-HOUR),sourceGeneratedAt:iso(NOW-1.5*HOUR),forecastHash:'a'.repeat(64),predictions:{passing_yards:200}};
  const mirror={ok:true,fetchedAt:iso(NOW-60000),scoreboard:{season:{year:2026,type:2},week:{number:13},events:[{id:'game',date:row.kickoff,status:{type:{state:'pre',completed:false}},competitions:[{competitors:[{homeAway:'away',team:{id:'1',abbreviation:'AAA'}},{homeAway:'home',team:{id:'2',abbreviation:'BBB'}}]}]}]}};
  return {data:{trialOnly:true,forecasts:[row],outcomes:{}},mirror,p:{athleteId:'123',gameId:'game',team:'AAA',opponent:'BBB'}};
}
async function load(f){
  const starts=[],timers=[],clock={now:NOW};
  class ClockDate extends Date{static now(){return clock.now;}}
  const context={Date:ClockDate,console,AbortSignal:{timeout(){return{};}},setTimeout(fn,delay){const t={fn,delay,cancelled:false};timers.push(t);return t;},clearTimeout(t){if(t)t.cancelled=true;},localStorage:{getItem(){return null;}},addEventListener(){},document:{readyState:'loading',addEventListener(name,fn){if(name==='DOMContentLoaded')starts.push(fn);},getElementById(){return null;},querySelector(){return null;}},fetch:async()=>({ok:true,json:async()=>f.data}),playerProjectionMarkup(){},GPPickReasons:{markup(){return '';},details(){return '<details><summary>Details</summary></details>';}}};
  context.window=context;
  vm.createContext(context);
  for(const file of ['homepage-feed.js','homepage-score-source.js','saved-picks.js','projection-trial.js'])vm.runInContext(fs.readFileSync(path.join(__dirname,'../assets',file),'utf8'),context,{filename:file});
  // Supply the known mirror through the production API bridge's same selector.
  context.GPSavedPicks.upcoming=(data,now,selected)=>context.GPSavedPicks.select(data,f.mirror,now,selected);
  starts.at(-1)();
  await new Promise(setImmediate);
  return {context,tracker:context.GPExactTracker,clock,timers};
}
test('native cards show model and original capture time outside collapsed details',async()=>{
  const f=fixture(),{context,tracker}=await load(f),row=tracker.findUpcoming(f.p);
  assert.equal(row.predictions.passing_yards,200);
  const html=context.playerProjectionMarkup(f.p);
  assert.match(html,/data-record-id="game\|123\|v2.1-tracked-1"/);
  assert.match(html,/Saved pregame · Standard · Dec 4/);
  assert.ok(html.indexOf('gp-exact-provenance')<html.indexOf('<details>'));
  assert.match(context.spotlightPickedProjections([f.p]),/Saved pregame · Standard/);
});
test('native upcoming cards reject invalid captures while historical lookup remains available',async()=>{
  const f=fixture();f.data.outcomes[f.data.forecasts[0].id]={status:'INVALID_CAPTURE'};
  const {context,tracker}=await load(f);
  assert.equal(tracker.findUpcoming(f.p),null);
  assert.ok(tracker.find(f.p));
  assert.doesNotMatch(context.playerProjectionMarkup(f.p),/data-record-id/);
  assert.equal(context.spotlightPickedProjections([f.p]),'');
});
test('native cards expire at kickoff and arm a repaint for that boundary',async()=>{
  const f=fixture(),{context,tracker,clock,timers}=await load(f),kick=Date.parse(f.data.forecasts[0].kickoff);
  assert.ok(tracker.findUpcoming(f.p,undefined,kick-1));
  assert.equal(tracker.findUpcoming(f.p,undefined,kick),null);
  const expiry=timers.find(t=>t.delay===kick-NOW+50&&!t.cancelled);
  assert.ok(expiry,'kickoff expiration repaint must be armed');
  let html='';context.renderEdges=()=>{html=context.playerProjectionMarkup(f.p);};
  clock.now=kick+50;expiry.fn();
  assert.doesNotMatch(html,/data-record-id/);
  assert.ok(tracker.find(f.p),'completed forecasts remain in the historical lookup');
});
test('native selection uses only exact current fixture and valid saved values',async()=>{
  for(const alter of [f=>{f.data.forecasts[0].opponent='CCC';},f=>{f.data.forecasts[0].kickoff=iso(NOW+3*24*HOUR);},f=>{f.data.forecasts[0].predictions.passing_yards='200';},f=>{f.data.forecasts[0].recordedAt=iso(NOW+3*24*HOUR);}]){
    const f=fixture();alter(f);const {tracker}=await load(f);assert.equal(tracker.findUpcoming(f.p),null);
  }
});
test('selected model wins and an available alternative is visibly disclosed',async()=>{
  const f=fixture(),trial=clone(f.data.forecasts[0]);trial.model='workload-trial-1';trial.id='game|123|workload-trial-1';trial.predictions.passing_yards=180;f.data.forecasts.push(trial);
  const {tracker}=await load(f);
  assert.equal(tracker.findUpcoming(f.p,'workload-trial-1').predictions.passing_yards,180);
  assert.equal(tracker.findUpcoming(f.p,'v2.1-tracked-1').predictions.passing_yards,200);
  f.data.forecasts.pop();const fallback=tracker.findUpcoming(f.p,'workload-trial-1');
  assert.equal(fallback.model,'v2.1-tracked-1');assert.equal(fallback.modelFallback,true);
  assert.match(tracker.strip(fallback),/Saved pregame · Standard.*Selected model unavailable/);
});
test('native cards fail closed until their shared schedule validator is available',async()=>{
  const f=fixture(),{context,tracker}=await load(f);
  delete context.GPSavedPicks.upcoming;
  assert.equal(tracker.findUpcoming(f.p),null);
  assert.doesNotMatch(context.playerProjectionMarkup(f.p),/data-record-id/);
});
