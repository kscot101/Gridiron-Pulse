'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const C = require('../assets/season-consistency.js');
const now = Date.parse('2026-12-04T15:00:00Z');
const source = {seasonYear: 2026, seasonWeek: 13, generatedAt: '2026-12-04T14:00:00Z'};
const base = {teamId:'2',abbreviation:'BUF', currentRecord:'10-1', gamesPlayed:11, remainingGames:6, projectedRecord:'13-4', projectedWins:{low:11,mean:13.2,high:16}, playoffPct:98,divisionPct:80, confidence:94,confidenceLabel:'HIGH', rank:1, scheduleRank:18, nextGames:[{week:13,kickoff:'2026-12-06T18:00:00Z',opponent:'DET',winProbability:60}]};
const history = {teamId:'2',abbreviation:'BUF',canonicalAbbreviation:'BUF',currentRecord:'10-1',games:11,historical:{active:true,count:40,meanWins:13.4}, metrics:{},adjusted:{projectedRecord:'13-4',projectedWins:{low:11,mean:13.1,high:16},playoffPct:97,divisionPct:79},adjustedRank:2};
const copy = value => JSON.parse(JSON.stringify(value));
function view(team=base,h=history,s=source,hs=source){return C.view(team,h,s,hs,now);}
assert.equal(view().available,true);
assert.equal(view().historicalAdjusted,true);
assert.equal(view().currentRecord,'10-1');
assert.equal(view().next.week,13);
assert.equal(view(base,{...history,adjusted:{...history.adjusted,confidence:88}}).confidence,88);
assert.equal(view(base,{...history,adjusted:{...history.adjusted,confidence:88}}).confidenceLabel,'Historical model');
assert.equal(view().confidence,null,'Missing historical confidence must not inherit confidence from a different forecast.');

// Reproductions of the observed impossible undefeated forecasts, including ties.
for (const current of ['10-1','9-2','7-3-1']) {
  const team={...base,currentRecord:current,projectedRecord:'17-0',projectedWins:{low:17,mean:17,high:17}};
  const result=view(team,null);
  assert.equal(result.available,false,current);
  for (const key of ['projectedRecord','projection','playoffPct','divisionPct','confidence','rank','next']) assert.equal(result[key],null,key);
  assert.equal(result.currentRecord,current);
}
for (const [label,mutate] of [
  ['below existing wins', t=>{t.projectedRecord='9-8';}],
  ['removes a tie', t=>{t.currentRecord='7-3-1';t.projectedRecord='13-4';}],
  ['more than17 games',t=>{t.projectedRecord='13-5';}],
  ['upper range erases loss',t=>{t.projectedWins.high=17;}],
  ['range order',t=>{t.projectedWins.low=14;}],
  ['missing mean',t=>{t.projectedWins.mean=null;}],
  ['division exceeds playoff',t=>{t.divisionPct=99;}],
  ['invalid playoff percentage',t=>{t.playoffPct=101;}],
  ['negative playoff percentage',t=>{t.playoffPct=-1;}],
  ['missing playoff percentage',t=>{t.playoffPct=null;}],
  ['missing division percentage',t=>{delete t.divisionPct;}],
  ['boolean playoff percentage',t=>{t.playoffPct=false;}],
  ['empty playoff percentage',t=>{t.playoffPct='';}],
  ['remaining count double counts results',t=>{t.remainingGames=16;}],
  ['negative remaining count',t=>{t.remainingGames=-1;}],
  ['completed count disagrees',t=>{t.gamesPlayed=10;}],
  ['past next week',t=>{t.nextGames=[{week:2,opponent:'DET'}];}],
  ['completed next game',t=>{t.nextGames[0].status={completed:true};}],
  ['past next kickoff',t=>{t.nextGames[0].kickoff='2026-11-01T18:00:00Z';}]
]) {const team=copy(base);mutate(team);assert.equal(view(team,null).available,false,label);}

const tied={...base,currentRecord:'7-3-1',projectedRecord:'11-5-1',projectedWins:{low:9,mean:11,high:13}};
assert.equal(view(tied,null).available,true);
assert.equal(C.record(' 7–3–1 ').ties,1);
for(const bad of [null,undefined,'','garbage','10.5-1','-1-2','18-0',{},10])assert.equal(C.record(bad),null);

assert.equal(view(base,history,{...source,generatedAt:'2026-12-01T14:00:00Z'}).available,false);
assert.equal(view(base,history,{...source,generatedAt:'2026-12-05T14:00:00Z'}).available,false);
assert.equal(view(base,history,{...source,generatedAt:'2026-12-04T14:00:00'}).available,false);
assert.equal(view(base,history,{...source,seasonYear:2025}).available,false);
const mismatch=copy(history);mismatch.currentRecord='11-1';mismatch.games=12;
assert.equal(view(base,mismatch).currentRecord,'11-1');
assert.equal(view(base,mismatch).available,false);
const conflicting=copy(history);conflicting.currentRecord='9-2';
assert.equal(view(base,conflicting).currentRecord,null);
assert.equal(view(base,conflicting).available,false);

// A bad or old historical adjustment cannot contaminate a coherent base model.
const badHistory=copy(history);badHistory.adjusted.projectedRecord='17-0';
assert.equal(view(base,badHistory).available,true);
assert.equal(view(base,badHistory).historicalAdjusted,false);
assert.equal(view(base,badHistory).projectedRecord,'13-4');
assert.equal(view(base,history,source,{...source,seasonYear:2025}).historicalAdjusted,false);
assert.equal(view(base,history,source,{...source,generatedAt:'2026-12-01T14:00:00Z'}).historicalAdjusted,false);
for (const generatedAt of ['2026-12-01T14:00:00Z','2026-12-05T14:00:00Z']) {
  const result=view(base,mismatch,source,{...source,generatedAt});
  assert.equal(result.available,true,'Unusable historical records must not suppress a fresh, consistent base.');
  assert.equal(result.currentRecord,'10-1');
  assert.equal(result.historicalAdjusted,false);
}
const inconsistentHistory={...mismatch,games:11};
assert.equal(view(base,inconsistentHistory).available,true);
assert.equal(view(base,inconsistentHistory).currentRecord,'10-1');
for(const wrongHistory of [
  {...history,teamId:'3',abbreviation:'CHI',canonicalAbbreviation:'CHI',currentRecord:'9-2'},
  {...history,teamId:'3'},
  {...history,abbreviation:'CHI',canonicalAbbreviation:'CHI'},
  {...history,teamId:null,abbreviation:null,canonicalAbbreviation:null}
]) {
  const result=view(base,wrongHistory);
  assert.equal(result.available,true);
  assert.equal(result.currentRecord,'10-1');
  assert.equal(result.historyContextActive,false);
  assert.equal(result.historicalAdjusted,false);
}
assert.equal(view({...base,teamId:'28',abbreviation:'WSH'},{...history,teamId:'28',abbreviation:'WAS',canonicalAbbreviation:'WAS'}).historicalAdjusted,true);
assert.equal(view(base,history,{...source,available:false}).available,false);
const zeros={...base,playoffPct:0,divisionPct:0,nextGames:[{...base.nextGames[0],winProbability:0}]};
assert.equal(view(zeros,null).available,true);
assert.equal(view(zeros,null).playoffPct,0);
assert.equal(view(zeros,null).next.winProbability,0);
for (const value of [null,undefined,'',false,-1,101,NaN,{},[]]) {
  assert.equal(C.percentLabel(value),'—');
  assert.equal(view({...base,scheduleRank:value},null).scheduleRank,null);
}
assert.equal(C.percentLabel(0),'0%');
assert.equal(C.valueLabel(0,null,0,100),'0');

const final={...base,currentRecord:'13-4',gamesPlayed:17,remainingGames:0,projectedRecord:'13-4',projectedWins:{low:13,mean:13,high:13},nextGames:[]};
assert.equal(view(final,null).completedGames,17);
assert.equal(view(final,null).available,true);
const tiedFinal={...final,currentRecord:'8-8-1',projectedRecord:'8-8-1',projectedWins:{low:8,mean:8,high:8}};
assert.equal(view(tiedFinal,null).available,true);
assert.equal(view(tiedFinal,null).currentRecord,'8-8-1');
assert.equal(view(tiedFinal,null).projectedRecord,'8-8-1');
assert.equal(C.nextGame({...base,nextGames:[{week:14,opponent:'DET'}]},source,now),null);
assert.deepEqual(base.currentRecord,'10-1');

// Minimal reproduction from the public Workers captured on 2026-12-04.
// The base counted 16 remaining games after 11 results; history capped 22-0
// into 17-0, erasing an actual loss. Neither output is a valid replacement.
const capturedBase={...base,rank:2,remainingGames:16,projectedRecord:'22-0',projectedWins:{mean:22.3,low:21,high:24},playoffPct:100,divisionPct:99.7,nextGames:[{gameId:'401872932',date:'2026-09-18T00:15Z',week:2,homeAway:'HOME',opponentId:'8',opponent:'DET',winProbability:73.1}]};
const capturedHistory={...history,adjusted:{projectedRecord:'17-0',projectedWins:{mean:17,low:17,high:17},playoffPct:100,divisionPct:99.2,deltaWins:-0.6}};
const captured=view(capturedBase,capturedHistory,{...source,generatedAt:'2026-12-04T14:00:46.774Z'},{...source,generatedAt:'2026-12-04T14:30:54.480Z'});
assert.equal(captured.available,false);
assert.equal(captured.currentRecord,'10-1');
assert.equal(captured.remainingGames,6);
assert.equal(captured.historyContextActive,true);
assert.equal(captured.historicalAdjusted,false);
assert.equal(captured.next,null);
assert.match(captured.reason,/game counts/);
assert.equal(view(base,capturedHistory).available,true);
assert.equal(view(base,capturedHistory).historicalAdjusted,false);

// Check the real page renderer, not a duplicate: withheld forecasts must not
// leak through rank, confidence, chances, driver text, or the next-game row.
const html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) if(match[1].trim())new vm.Script(match[1]);
function extract(name){const start=html.indexOf('    function '+name+'(');assert(start>=0);const end=html.slice(start+5).search(/\n    (?:async )?function /);return html.slice(start,end<0?html.length:start+5+end);}
let activeTeam={...base,projectedRecord:'17-0',projectedWins:{low:17,mean:17,high:17},drivers:[{label:'Bad source',detail:'17-0 high confidence'}]};
const context={
  teamKey:t=>t.abbreviation,findHistoricalTeam:()=>null,seasonTeamView:t=>C.view(t,null,source,null,now),
  color:()=>'',list:v=>Array.isArray(v)?v:[],imageOrFallback:()=>'',favoriteButton:()=>'',GPSeasonConsistency:C
};
vm.createContext(context);
vm.runInContext(['text','number','escapeHtml','percentLabel','signedLabel','seasonDriverMarkup','seasonStat','seasonTeamCard'].map(extract).join('\n'),context);
const card=context.seasonTeamCard(activeTeam);
assert(card.includes('10-1'));
assert(card.includes('Forecast awaiting update'));
assert(!card.includes('17-0'));
assert(!card.includes('HIGH confidence'));
assert(!card.includes('98%'));
assert(!card.includes('Week 2'));
const profileStart=html.indexOf('      if (seasonForecast && teamMode) {');
const profileEnd=html.indexOf('      if (seasonForecast && !teamMode) {',profileStart);
context.seasonForecast=activeTeam;
context.historicalForecast=null;
context.teamMode=true;
vm.runInContext('var seasonMarkup="";\n'+html.slice(profileStart,profileEnd),context);
assert(context.seasonMarkup.includes('10-1'));
assert(context.seasonMarkup.includes('Projection withheld'));
assert(!context.seasonMarkup.includes('17-0'));
assert(!context.seasonMarkup.includes('98%'));
context.seasonForecast=base;
vm.runInContext('var seasonMarkup="";\n'+html.slice(profileStart,profileEnd),context);
assert(context.seasonMarkup.includes('13-4'));
assert(context.seasonMarkup.includes('98%'));
assert(!context.seasonMarkup.includes('Projection withheld'));
const profile=team=>{context.seasonForecast=team;vm.runInContext('var seasonMarkup="";\n'+html.slice(profileStart,profileEnd),context);return context.seasonMarkup;};
assert(context.seasonTeamCard(zeros).includes('0% win probability'));
assert(profile(zeros).includes('0% playoffs'));
const unknowns={...base,scheduleRank:null,confidence:null,change:{},nextGames:[{...base.nextGames[0],week:null,winProbability:null}]};
const unknownCard=context.seasonTeamCard(unknowns);
assert(unknownCard.includes('Win probability unavailable'));
assert(unknownCard.includes('Confidence unavailable'));
assert(!unknownCard.includes('#0'));
assert(!unknownCard.includes('Week 1'));
assert(!unknownCard.includes('EVEN 0 wins'));
assert(profile(unknowns).includes('Schedule difficulty unavailable'));
assert(context.seasonTeamCard(tiedFinal).includes('Regular season complete'));
assert(profile(tiedFinal).includes('8-8-1'));
assert(!context.seasonTeamCard({...base,nextGames:[]}).includes('Regular season complete'));

// Missing historical metrics remain unavailable, and legitimate zeroes survive.
context.findHistoricalTeam=()=>history;
context.seasonTeamView=t=>C.view(t,history,source,source,now);
context.historicalForecast=history;
assert(context.seasonTeamCard(base).includes('<strong>—</strong><small>Offense pulse'));
assert(profile(base).includes('Offense —'));
history.metrics.offensePulse=0;
assert(context.seasonTeamCard(base).includes('<strong>0</strong><small>Offense pulse'));
assert(profile(base).includes('Offense 0'));

// Render real captured records on both surfaces; valid comparison context is
// retained but neither raw 22-0 nor adjusted 17-0 can leak back into the UI.
context.findHistoricalTeam=()=>capturedHistory;
context.seasonTeamView=t=>C.view(t,capturedHistory,source,source,now);
context.historicalForecast=capturedHistory;
for(const rendered of [context.seasonTeamCard(capturedBase),profile(capturedBase)]) {
  assert(rendered.includes('10-1'));
  assert(!rendered.includes('22-0'));
  assert(!rendered.includes('17-0'));
  assert(!rendered.includes('HIGH confidence'));
  assert(!rendered.includes('Week 2'));
}

// The production escape function covers source text on cards and profiles.
context.findHistoricalTeam=()=>null;
context.seasonTeamView=t=>C.view(t,null,source,null,now);
context.historicalForecast=null;
const attack='<img src=x onerror="alert(1)">';
const malicious={...base,displayName:attack,confidenceLabel:attack,drivers:[{label:attack,detail:attack}],nextGames:[{...base.nextGames[0],opponent:attack}]};
for(const rendered of [context.seasonTeamCard(malicious),profile(malicious)]) {
  assert(!rendered.includes(attack));
  assert(rendered.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'));
}

// The season Worker's reported count is distinct from verified appearances;
// source disclosure must not change the model's forecast or supplied interval.
context.state={seasonOutlook:source};
vm.runInContext(['playerKey','displayNumber','seasonPlayerCard'].map(extract).join('\n'),context);
const baker={athleteId:'3052587',name:'Baker Mayfield',team:'TB',positionGroup:'QB',primaryMetric:'passingYards',actualGames:7,primaryProjection:4176,projections:{passingYards:{label:'Passing yards',mean:4176,low:3825,high:4527}}};
const playerCard=context.seasonPlayerCard(baker);
context.seasonForecast=baker;
context.teamMode=false;
const playerProfileEnd=html.indexOf('      var contextMarkup = boards.length',profileEnd);
vm.runInContext('var seasonMarkup="";\n'+html.slice(profileEnd,playerProfileEnd),context);
for(const rendered of [playerCard,context.seasonMarkup]) {
  assert(rendered.includes('7 model-reported games'));
  assert(rendered.includes('Season-model source updated '+C.dateLabel(source.generatedAt)));
  assert(rendered.includes('verified recorded appearances are shown in player history'));
  assert(!rendered.includes('7 actual games'));
  assert(rendered.includes(context.displayNumber(4176)));
  assert(rendered.includes(context.displayNumber(3825)+'–'+context.displayNumber(4527)));
}
assert(playerCard.includes('Games reported by season model'));
console.log('PASS: actual Worker reproduction, W/L/T bounds, probability ordering and zeroes, source freshness/identity, game counts, historical fallback, unknown fields, HTML escaping, and shared card/profile decisions.');
