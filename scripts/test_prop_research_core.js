'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const core = require('../assets/prop-research-core.js');
const NOW = Date.parse('2026-12-10T16:00:00Z');
const copy = value => JSON.parse(JSON.stringify(value));
let checks = 0;
function check(name, run) { run(); checks++; }
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function player(values = [105,75,110,33,117,129,76,52,48,74]) {
  const games = [
    ['2026_13_WAS_TEN','2026-12-06','WAS','home'],
    ['2026_12_TEN_JAX','2026-11-29','JAX','away'],
    ['2026_11_TEN_DAL','2026-11-22','DAL','away'],
    ['2026_10_JAX_TEN','2026-11-15','JAX','home'],
    ['2026_08_TEN_CIN','2026-11-01','CIN','away'],
    ['2026_07_CLE_TEN','2026-10-25','CLE','home'],
    ['2026_06_TEN_IND','2026-10-18','IND','away'],
    ['2026_05_HOU_TEN','2026-10-11','HOU','home'],
    ['2026_04_TEN_BAL','2026-10-04','BAL','away'],
    ['2026_03_TEN_NYG','2026-09-27','NYG','away']
  ];
  return {id:'00-0035261', name:'Tony Pollard', team:'TEN', position:'RB', games:values.map((value,i) => ({
    gameId:games[i][0], date:games[i][1], season:2026, week:Number(games[i][0].split('_')[1]),
    seasonType:'REG', team:'TEN', opponent:games[i][2], homeAway:games[i][3], result:'W', score:'24-17',
    stats:{rushingYards:value, carries:[26,25,27,12,18,25,16,13,11,18][i]}
  }))};
}
function analyze(subject = player(), options = {}) {
  return core.analyze(subject, {metric:'rushingYards', line:75, window:5, season:2026, team:'TEN', now:NOW, ...options});
}
function defense() {
  const game = {id:'2026_14_TEN_DET', espnId:'401873117', date:'2026-12-13T18:00:00+00:00', completed:false};
  return {ok:true, schemaVersion:1, season:2026, seasonType:'REG', generatedAt:'2026-12-10T00:57:41.004998+00:00', through:'2026-12-07', teams:{
    TEN:{name:'Tennessee Titans', schedule:[{...game, opponent:'DET', home:false}]},
    DET:{name:'Detroit Lions', schedule:[{...game, opponent:'TEN', home:true}], averages:{
      last5:{RB_rushingYards:{value:63.4,n:5,expected:5}},
      season:{RB_rushingYards:{value:70.0833,n:12,expected:12}}
    }}
  }};
}
function matchup(data = defense(), options = {}) {
  return core.matchup(data, {team:'TEN', position:'RB', metric:'rushingYards', season:2026, now:NOW, ...options});
}

check('Position menus are specific and fullbacks normalize to RB', () => {
  assert.ok(core.getMetrics('QB').some(metric => metric.key === 'passingYards'));
  assert.ok(!core.getMetrics('RB').some(metric => metric.key === 'passingYards'));
  assert.deepEqual(core.getMetrics('FB'), core.getMetrics('RB'));
  assert.deepEqual(core.getMetrics('unknown'), []);
});
check('Only exact integer/half lines in the allowed range are accepted', () => {
  for (const [raw, expected] of [[0,0],['0',0],[0.5,0.5],['.5',0.5],['75.50',75.5],[' 75.5 ',75.5],[1000,1000]]) {
    assert.equal(core.parseLine(raw), expected);
  }
  for (const raw of [null,undefined,true,false,'',' ',NaN,Infinity,-1,1000.5,75.25,'75.25',
    '75.500000000000001','0.49999999999999999999','1e2','75 yards',{},[],[75]]) {
    assert.equal(core.parseLine(raw), null, String(raw));
  }
});
check('Known Pollard sample has a separate push and correct mean/median', () => {
  const result = analyze();
  assert.equal(result.ok, true);
  assert.deepEqual(result.rows.map(row => row.value), [105,75,110,33,117]);
  assert.deepEqual(result.counts, {over:3,under:1,push:1,missing:0});
  assert.equal(result.mean, 88);
  assert.equal(result.median, 105);
  assert.equal(result.n, 5);
  assert.equal(result.recordedN, 5);
  assert.equal(result.availableRecordedN, 10);
  assert.equal(result.latestGameDate, '2026-12-06');
  const ten = analyze(player(), {window:10});
  assert.deepEqual(ten.counts, {over:5,under:4,push:1,missing:0});
  assert.equal(ten.mean, 81.9);
  assert.equal(ten.median, 75.5);
});
check('Negative yards and recorded zero survive; null is not zero', () => {
  const result = analyze(player([0,-3,2,null,1]), {line:0});
  assert.deepEqual(result.rows.map(row => row.comparison), ['push','under','over','missing','over']);
  assert.deepEqual(result.counts, {over:2,under:1,push:1,missing:1});
  assert.equal(result.n, 4);
  assert.equal(result.mean, 0);
  assert.equal(result.median, 0.5);
});
check('Published window is selected before unavailable metrics are removed', () => {
  const result = analyze(player([null,10,11,12,13,999]), {line:10});
  assert.equal(result.recordedN, 5);
  assert.equal(result.availableRecordedN, 6);
  assert.equal(result.n, 4);
  assert.equal(result.counts.missing, 1);
  assert.equal(result.mean, 11.5);
  assert.ok(!result.rows.some(row => row.value === 999));
});
check('Non-numeric observations and empty history have no invented denominator', () => {
  const result = analyze(player([false,'0',NaN,undefined,null]));
  assert.equal(result.n, 0);
  assert.equal(result.counts.missing, 5);
  assert.equal(result.mean, null);
  assert.equal(result.median, null);
  const empty = analyze({position:'RB',games:[]});
  assert.equal(empty.recordedN, 0);
  assert.equal(empty.latestGameDate, null);
  assert.equal(empty.workload, null);
});
check('Duplicate canonical games count once; conflicting values are withheld', () => {
  const subject = player();
  subject.games.push(copy(subject.games[0]));
  assert.equal(analyze(subject).availableRecordedN, 10);
  subject.games[10].stats.rushingYards = 999;
  const result = analyze(subject);
  assert.equal(result.availableRecordedN, 9);
  assert.equal(result.rows[0].date, '2026-11-29');
  assert.ok(!result.rows.some(row => row.value === 105 || row.value === 999));
  const differentDate = player();
  differentDate.games.push({...copy(differentDate.games[0]), date:'2026-12-05'});
  assert.equal(analyze(differentDate).availableRecordedN, 9);
});
check('Team aliases normalize both game identity and requested team', () => {
  const row = {gameId:'2026_13_KC_LA',date:'2026-12-03',season:2026,week:13,seasonType:'REG',
    team:'LAR',opponent:'KC',homeAway:'home',result:'W',stats:{rushingYards:0,carries:1}};
  const subject = {position:'RB',games:[row,{...row,gameId:'2026_13_KC_LAR',team:'LA'}]};
  const result = analyze(subject,{team:'LA'});
  assert.equal(result.n, 1);
  assert.equal(result.rows[0].value, 0);
});
check('Other teams, seasons, playoffs and invalid game metadata are excluded', () => {
  const modifications = [
    row => {row.team='DAL';},
    row => {row.season=2025;},
    row => {row.seasonType='POST';},
    row => {row.opponent='KC';},
    row => {row.week=12;},
    row => {row.gameId='401000001';},
    row => {row.homeAway='away';},
    row => {row.result='scheduled';},
    row => {row.completed=false;},
    row => {row.status={state:'in'};}
  ];
  for (const modify of modifications) {
    const subject = player([105]); modify(subject.games[0]);
    assert.equal(analyze(subject).recordedN, 0);
  }
});
check('Malformed, current-day and future day-only dates are not completed history', () => {
  for (const date of ['not-a-date','2026-02-30','2025-12-06','2026-12-10','2026-12-11','2026-12-06T18:00:00']) {
    const subject = player([105]); subject.games[0].date = date;
    assert.equal(analyze(subject).recordedN, 0, date);
  }
});
check('Workload uses exactly latest three versus prior three recorded games', () => {
  const result = analyze();
  assert.equal(result.workload.key, 'carries');
  assert.equal(result.workload.recentMean, 26);
  assert.equal(result.workload.priorMean, 55/3);
  assert.equal(result.workload.delta, 26-55/3);
  assert.equal(result.workload.recentN, 3);
  assert.equal(result.workload.priorN, 3);
  assert.equal(analyze(player([1,2,3,4,5])).workload, null);
  const missing = player(); missing.games[4].stats.carries = null;
  assert.equal(analyze(missing).workload, null);
  const unknown = player(); delete unknown.games[5].stats.carries;
  assert.equal(analyze(unknown).workload, null);
});
check('Bad analysis inputs return controlled errors', () => {
  for (const [options, error] of [
    [{metric:'notAStat'},'invalid_metric'],[{metric:'__proto__'},'invalid_metric'],
    [{metric:'passingYards'},'invalid_metric'],[{line:''},'invalid_line'],
    [{window:7},'invalid_window'],[{window:'5'},'invalid_window'],
    [{season:2026.5},'invalid_season'],[{team:'BAD'},'invalid_team'],
    [{now:'2026-12-10T16:00:00'},'invalid_now']
  ]) {
    const result = analyze(player(), options);
    assert.equal(result.ok, false);
    assert.equal(result.error, error);
    assert.equal(result.n, 0);
  }
});
check('Analysis leaves frozen source records intact and clones output stats', () => {
  const subject = freeze(player()), before = JSON.stringify(subject);
  const result = analyze(subject);
  result.rows[0].stats.rushingYards = 999;
  assert.equal(JSON.stringify(subject), before);
  assert.equal(subject.games[0].stats.rushingYards, 105);
});
check('Verified next-game context exposes position group totals separately', () => {
  const data = freeze(defense()), before = JSON.stringify(data), result = matchup(data);
  assert.equal(result.status, 'available');
  assert.equal(result.reason, null);
  assert.equal(result.opponent, 'DET');
  assert.equal(result.opponentName, 'Detroit Lions');
  assert.equal(result.home, false);
  assert.equal(result.date, '2026-12-13T18:00:00+00:00');
  assert.equal(result.key, 'RB_rushingYards');
  assert.equal(result.group, true);
  assert.deepEqual(result.last5, {value:63.4,n:5,expected:5});
  assert.deepEqual(result.season, {value:70.0833,n:12,expected:12});
  assert.equal(JSON.stringify(data), before);
});
check('Past incomplete games are skipped in favor of a verified future game', () => {
  const data = defense();
  for (const code of ['TEN','DET']) {
    const old = {...data.teams[code].schedule[0],id:'2026_13_TEN_DET',espnId:'401873111',date:'2026-12-09T18:00:00Z'};
    data.teams[code].schedule.unshift(old);
  }
  assert.equal(matchup(data).game.id, '2026_14_TEN_DET');
  for (const code of ['TEN','DET']) data.teams[code].schedule.pop();
  assert.equal(matchup(data).game, null);
});
check('Completed games, nonreciprocal schedules and conflicting copies are withheld', () => {
  for (const modify of [
    data => {data.teams.DET.schedule=[];},
    data => {data.teams.DET.schedule[0].date='2026-12-14T18:00:00Z';},
    data => {data.teams.DET.schedule[0].home=false;},
    data => {data.teams.DET.schedule[0].completed=true;},
    data => {data.teams.DET.schedule[0].espnId='999';},
    data => {data.teams.TEN.schedule[0].completed=true;data.teams.DET.schedule[0].completed=true;},
    data => {data.teams.TEN.schedule.push({...data.teams.TEN.schedule[0],date:'2026-12-15T18:00:00Z'});},
    data => {data.teams.TEN.schedule[0].id='2025_14_TEN_DET';}
  ]) {
    const data = defense(); modify(data);
    assert.equal(matchup(data).status, 'unavailable');
    assert.equal(matchup(data).game, null);
  }
});
check('Unsupported position metrics do not borrow whole-team defense statistics', () => {
  const result = matchup(defense(), {metric:'carries'});
  assert.equal(result.status, 'unsupported');
  assert.equal(result.opponent, 'DET');
  assert.equal(result.key, null);
  assert.equal(result.last5, null);
  assert.equal(result.season, null);
});
check('Defense data freshness and season errors are visible and fail closed', () => {
  const stale = defense(); stale.generatedAt='2026-12-07T12:00:00Z';
  assert.equal(matchup(stale).status, 'stale');
  assert.equal(matchup(stale).last5, null);
  const future = defense(); future.generatedAt='2026-12-11T12:00:00Z';
  assert.equal(matchup(future).reason, 'future_source_dates');
  const futureThrough = defense(); futureThrough.through='2026-12-11';
  assert.equal(matchup(futureThrough).reason, 'future_source_dates');
  const noDate = defense(); delete noDate.generatedAt;
  assert.equal(matchup(noDate).reason, 'missing_source_dates');
  const wrongSeason = defense(); wrongSeason.season=2025;
  assert.equal(matchup(wrongSeason).reason, 'season_mismatch');
  const postseason = defense(); postseason.seasonType='POST';
  assert.equal(matchup(postseason).reason, 'season_type_mismatch');
  const wrongThrough = defense(); wrongThrough.through='2025-01-01';
  assert.equal(matchup(wrongThrough).reason, 'inconsistent_source_dates');
  const pastEnvelope = defense(); pastEnvelope.generatedAt='2026-12-06T23:00:00Z';
  assert.equal(matchup(pastEnvelope).reason, 'inconsistent_source_dates');
  assert.equal(core.matchup(null, {team:'TEN',season:2026,now:NOW}).reason, 'missing_defense_data');
});
check('Defense evidence preserves actual zero and discloses incomplete samples', () => {
  const data = defense();
  data.teams.DET.averages.last5.RB_rushingYards={value:0,n:3,expected:5};
  assert.deepEqual(matchup(data).last5, {value:0,n:3,expected:5});
  data.teams.DET.averages.last5.RB_rushingYards={value:null,n:0,expected:5};
  data.teams.DET.averages.season.RB_rushingYards={value:0,n:0,expected:12};
  assert.equal(matchup(data).last5, null);
  assert.equal(matchup(data).season, null);
  assert.equal(matchup(data).reason, 'missing_position_evidence');
});
check('Same implementation exports a browser API without a DOM dependency', () => {
  const context = {window:{}};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../assets/prop-research-core.js'),'utf8'), context);
  assert.equal(typeof context.window.GPPropResearch.analyze, 'function');
  assert.equal(context.window.GPPropResearch.parseLine('75.5'), 75.5);
});

console.log('PASS:', checks, 'prop research behavior checks');
