/* Same-origin scoreboard transport. This does not create or grade predictions. */
(function(root){
  'use strict';
  var api=root.GPHomepageFeed;if(!api)return;
  var SCHEDULE_MAX_AGE=72*3600000;
  function list(v){return Array.isArray(v)?v:[];}
  function scheduleInfo(mirror,now){
    now=now===undefined?Date.now():now;
    var checked=Date.parse(mirror&&mirror.fetchedAt||''),raw=mirror&&mirror.scoreboard;
    var valid=!!(mirror&&mirror.ok===true&&Number.isFinite(checked)&&checked<=now+300000&&now-checked<=SCHEDULE_MAX_AGE&&api.validBoard(raw,checked));
    if(!valid)return {board:null,raw:null,checkedAt:null,fresh:false,upcoming:[]};
    var ids=new Set(),duplicates=new Set();
    raw.events.forEach(function(e){var id=String(e&&e.id||'');if(ids.has(id))duplicates.add(id);ids.add(id);});
    var upcoming=raw.events.filter(function(e){
      var competition=list(e&&e.competitions)[0],status=e&&((e.status||{}).type||(competition&&competition.status||{}).type)||{},kickoff=Date.parse(e&&e.date||'');
      var sides=list(competition&&competition.competitors);
      return e&&e.id&&!duplicates.has(String(e.id))&&status.state==='pre'&&!status.completed&&!/cancel|postpon|suspend/i.test(String(status.name||'')+' '+String(status.description||''))&&Number.isFinite(kickoff)&&kickoff>now&&kickoff-now<=8*86400000&&sides.length===2&&sides.every(function(c){return c.team&&c.team.abbreviation;})&&sides[0].team.abbreviation!==sides[1].team.abbreviation;
    });
    var fresh=now-checked<=api.MAX_AGE;
    // An older schedule still identifies future fixtures. It cannot establish
    // current scores, injuries, or whether a game is now live or final.
    var board=fresh?raw:Object.assign({},raw,{events:upcoming.map(function(e){
      var c=list(e.competitions)[0];
      var competitors=list(c.competitors).map(function(side){return Object.assign({},side,{score:null,statistics:[],leaders:[]});});
      return Object.assign({},e,{status:{type:{state:'pre',completed:false,description:'Saved upcoming schedule',shortDetail:'Saved upcoming schedule'}},competitions:[Object.assign({},c,{competitors:competitors,situation:null,details:[],leaders:[]})]});
    })});
    return {board:board,raw:raw,checkedAt:mirror.fetchedAt,fresh:fresh,upcoming:upcoming};
  }
  function composeSources(candidates,mirror,archive,now){
    now=now===undefined?Date.now():now;
    var info=scheduleInfo(mirror,now),board=info.board;
    candidates=list(candidates).filter(Boolean).sort(function(a,b){return (Date.parse(b.generatedAt)||0)-(Date.parse(a.generatedAt)||0);});
    // Validate analysis against the full saved slate, not only its still-future
    // subset. A newer, valid analysis snapshot may provide fresher scores.
    var valid=candidates.filter(function(s){return api.current(s,info.raw,now);}).sort(function(a,b){return Date.parse(b.generatedAt)-Date.parse(a.generatedAt);})[0];
    var useAnalysis=valid&&(!info.fresh||Date.parse(valid.generatedAt)>=Date.parse(info.checkedAt));
    var result=api.compose(useAnalysis?null:board,valid?[valid]:[],info.fresh&&mirror?mirror.previousScoreboard:null,archive,now);
    // Saved results remain available even when their original analysis is old.
    result.results=api.mergeResults(candidates,list(archive&&archive.results));
    result.modelPerformance=candidates[0]&&candidates[0].modelPerformance||null;
    result.feedStatus.analysisGeneratedAt=valid?valid.generatedAt:candidates[0]&&candidates[0].generatedAt||null;
    result.feedStatus.analysisSourceGeneratedAt=api.reportedSourceTime(valid||candidates[0]);
    result.feedStatus.modelRecordAsOf=candidates[0]&&candidates[0].generatedAt||null;
    if(!useAnalysis&&!info.fresh){
      result.playerEdge=[];
      result.availability={items:[],message:'Availability reports are awaiting a current update. No reports does not mean every player is healthy.'};
      result.summary.edgePickCount=null;
      result.summary.availabilityConcernCount=null;
      result.feedStatus.analysisCurrent=false;
      result.feedStatus.mode=board&&board.events.length?'saved-schedule':'unavailable';
    }
    if(useAnalysis){
      result.generatedAt=valid.generatedAt;
      result.feedStatus.gamesCheckedAt=valid.generatedAt;
      result.feedStatus.scoreSource='analysis-feed';
    }else if(board){
      result.generatedAt=info.checkedAt;
      result.feedStatus.gamesCheckedAt=info.checkedAt;
      result.feedStatus.scoreSource=info.fresh?'timestamped-scoreboard-snapshot':'saved-upcoming-schedule';
    }
    result.feedStatus.scheduleCurrent=!!(useAnalysis||info.fresh);
    result.feedStatus.liveScoresCurrent=!!(useAnalysis||info.fresh);
    result.feedStatus.savedSchedule=!!(!useAnalysis&&!info.fresh&&board&&board.events.length);
    result.feedStatus.available=!!(useAnalysis||(board&&(info.fresh||board.events.length)));
    result.mode=result.games.some(function(g){return (g.status||{}).state==='in';})?'live':'pregame';
    return result;
  }
  async function get(url){
    var controller=new AbortController(),timer=setTimeout(function(){controller.abort();},15000);
    try{
      var response=await root.fetch(url+(url.indexOf('?')<0?'?':'&')+'_gp='+Date.now(),{cache:'no-store',headers:{Accept:'application/json'},signal:controller.signal});
      if(!response.ok)throw Error('HTTP '+response.status);
      return await response.json();
    }finally{clearTimeout(timer);}
  }
  api.load=async function(agent){
    var values=await Promise.allSettled([get(agent+'/latest'),get('./data/homepage-snapshot.json'),get('./data/homepage-scoreboard.json'),get('./data/homepage-result-archive.json')]);
    function value(i){return values[i].status==='fulfilled'?values[i].value:null;}
    var candidates=[value(0),value(1)].filter(function(p){return p&&p.ok===true&&p.snapshot;}).map(function(p){return p.snapshot;});
    return composeSources(candidates,value(2),value(3),Date.now());
  };
  var oldPaint=api.paint;
  api.paint=function(snapshot){
    oldPaint(snapshot);
    if(!root.document)return;
    var doc=root.document,status=(snapshot||{}).feedStatus||{};
    var label=doc.getElementById('connection-label');
    if(label&&!status.available)label.textContent='Game updates temporarily unavailable';
    else if(label&&status.savedSchedule)label.textContent='Upcoming schedule saved · live updates unavailable';
    if(!status.analysisCurrent){
      doc.querySelectorAll('.spotlight-summary strong').forEach(function(el){el.textContent='\u2014';});
      var availability=doc.getElementById('availability-grid');if(availability)availability.innerHTML='<div class="empty" style="grid-column:1/-1">Availability reports are awaiting a current update. No reports shown does not mean there are no injuries.</div>';
    }
  };
  api.scheduleInfo=scheduleInfo;
  api.composeSources=composeSources;
  api.SCHEDULE_MAX_AGE=SCHEDULE_MAX_AGE;
  // Existing projection refreshes can repaint individual sections without
  // renderAll. Preserve the stale-analysis labels after those repaints too.
  function hook(){
    ['renderSpotlight','renderEdges','renderAvailability','renderHeader'].forEach(function(key){
      var fn=root[key];if(typeof fn!=='function'||fn.gpFeedHook)return;
      var wrapped=function(){var result=fn.apply(this,arguments);api.paint(root.state&&root.state.snapshot);return result;};
      wrapped.gpFeedHook=true;root[key]=wrapped;
    });
  }
  if(root.document){if(root.document.readyState==='loading')root.document.addEventListener('DOMContentLoaded',hook,{once:true});else hook();}
})(typeof window!=='undefined'?window:globalThis);
