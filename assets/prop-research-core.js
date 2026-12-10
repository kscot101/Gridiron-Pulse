/* Descriptive prop research from published records. No odds or forecasts. */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.GPPropResearch = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  var DAY = 86400000;
  var MAX_DEFENSE_AGE_MS = 48 * 60 * 60 * 1000;
  var ALIASES = {LA:'LAR', STL:'LAR', JAC:'JAX', OAK:'LV', SD:'LAC', WSH:'WAS'};
  var TEAMS = new Set('ARI ATL BAL BUF CAR CHI CIN CLE DAL DEN DET GB HOU IND JAX KC LAC LAR LV MIA MIN NE NO NYG NYJ PHI PIT SEA SF TB TEN WAS'.split(' '));
  var WORKLOAD_LABELS = {attempts:'Pass attempts', carries:'Carries', targets:'Targets'};
  var metrics = {
    passingYards: {label:'Passing yards', unit:'yards', positions:['QB'], workload:'attempts'},
    passingTouchdowns: {label:'Passing touchdowns', unit:'TD', positions:['QB'], workload:'attempts'},
    completions: {label:'Pass completions', unit:'completions', positions:['QB'], workload:'attempts'},
    attempts: {label:'Pass attempts', unit:'attempts', positions:['QB'], workload:'attempts'},
    interceptions: {label:'Interceptions thrown', unit:'interceptions', positions:['QB'], workload:'attempts'},
    rushingYards: {label:'Rushing yards', unit:'yards', positions:['QB','RB','WR','TE'], workload:'carries'},
    carries: {label:'Carries', unit:'carries', positions:['QB','RB','WR','TE'], workload:'carries'},
    rushingTouchdowns: {label:'Rushing touchdowns', unit:'TD', positions:['QB','RB','WR','TE'], workload:'carries'},
    receivingYards: {label:'Receiving yards', unit:'yards', positions:['RB','WR','TE'], workload:'targets'},
    receptions: {label:'Receptions', unit:'receptions', positions:['RB','WR','TE'], workload:'targets'},
    targets: {label:'Targets', unit:'targets', positions:['RB','WR','TE'], workload:'targets'},
    receivingTouchdowns: {label:'Receiving touchdowns', unit:'TD', positions:['RB','WR','TE'], workload:'targets'}
  };
  Object.keys(metrics).forEach(function (key) {
    Object.freeze(metrics[key].positions);
    Object.freeze(metrics[key]);
  });
  Object.freeze(metrics);

  function own(object, key) { return object != null && Object.prototype.hasOwnProperty.call(object, key); }
  function array(value) { return Array.isArray(value) ? value : []; }
  function number(value) { return typeof value === 'number' && Number.isFinite(value) ? value : null; }
  function team(value) {
    var code = typeof value === 'string' ? value.trim().toUpperCase() : '';
    return ALIASES[code] || code;
  }
  function position(value) {
    var code = typeof value === 'string' ? value.trim().toUpperCase() : '';
    return ['FB','HB','TB'].indexOf(code) !== -1 ? 'RB' : code;
  }
  function seasonNumber(value) {
    return Number.isInteger(value) && value >= 1920 && value <= 2100 ? value : null;
  }
  function clock(value) {
    if (value === undefined) return Date.now();
    if (typeof value === 'number') return Number.isFinite(value) && Math.abs(value) <= 8640000000000000 ? value : null;
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.getTime() : null;
    return timestamp(value);
  }
  function calendarDate(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
    var time = Date.parse(value + 'T00:00:00Z');
    return Number.isFinite(time) && new Date(time).toISOString().slice(0,10) === value ? time : null;
  }
  function inSeason(time, season) {
    // Broad NFL season bounds include January games without treating a
    // different year's published record as evidence for this season.
    return time >= Date.UTC(season,7,1) && time < Date.UTC(season+1,2,1);
  }
  function timestamp(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return null;
    if (calendarDate(value.slice(0,10)) === null) return null;
    var time = Date.parse(value);
    return Number.isFinite(time) ? time : null;
  }
  function parseLine(value) {
    if (typeof value === 'string') {
      value = value.trim();
      // Validate the decimal text before Number can round a near-half input.
      if (!/^(?:\d+(?:\.(?:0*|50*))?|\.(?:0+|50*))$/.test(value)) return null;
      value = Number(value);
    }
    return number(value) !== null && value >= 0 && value <= 1000 && Number.isInteger(value * 2) ? value : null;
  }
  function getMetrics(value) {
    var selected = position(value);
    return Object.keys(metrics).filter(function (key) {
      return metrics[key].positions.indexOf(selected) !== -1;
    }).map(function (key) { return Object.assign({key:key}, metrics[key]); });
  }
  function mean(values) {
    return values.length ? values.reduce(function (sum, value) { return sum + value; }, 0) / values.length : null;
  }
  function median(values) {
    if (!values.length) return null;
    var ordered = values.slice().sort(function (a,b) { return a-b; });
    var middle = Math.floor(ordered.length / 2);
    return ordered.length % 2 ? ordered[middle] : (ordered[middle-1] + ordered[middle]) / 2;
  }
  function gameId(value) {
    if (typeof value !== 'string') return null;
    var parts = /^(\d{4})_(\d{2})_([A-Z]{2,3})_([A-Z]{2,3})$/.exec(value);
    if (!parts) return null;
    var year = Number(parts[1]), week = Number(parts[2]), away = team(parts[3]), home = team(parts[4]);
    if (!seasonNumber(year) || week < 1 || week > 18 || !TEAMS.has(away) || !TEAMS.has(home) || away === home) return null;
    return {key:parts[1]+'_'+parts[2]+'_'+away+'_'+home, season:year, week:week, away:away, home:home};
  }
  function recordedGame(row, selectedTeam, selectedSeason, now) {
    if (!row || typeof row !== 'object' || row.season !== selectedSeason || row.seasonType !== 'REG' || team(row.team) !== selectedTeam) return null;
    var id = gameId(row.gameId), day = calendarDate(row.date);
    // Day-only logs cannot prove that a same-day game has finished; the source
    // builder also waits until a later UTC date before publishing a final row.
    if (!id || id.season !== selectedSeason || row.week !== id.week || day === null ||
      !inSeason(day, selectedSeason) || day >= Math.floor(now / DAY) * DAY) return null;
    if (row.completed === false || ['W','L','T'].indexOf(row.result) === -1) return null;
    var state = row.status && (row.status.state || row.status.type && row.status.type.state);
    if (state && state !== 'post') return null;
    var opponent = team(row.opponent), home = id.home === selectedTeam;
    if ((id.away !== selectedTeam && !home) || opponent !== (home ? id.away : id.home)) return null;
    if (row.homeAway && row.homeAway !== (home ? 'home' : 'away')) return null;
    return {id:id.key, row:row};
  }
  function emptyAnalysis(options, error) {
    return {
      ok:!error, error:error || null, metric:options.metric || null, line:parseLine(options.line),
      rows:[], counts:{over:0, under:0, push:0, missing:0}, n:0, recordedN:0,
      requestedWindow:options.window === undefined ? 5 : options.window,
      availableRecordedN:0, mean:null, median:null, latestGameDate:null, workload:null
    };
  }
  function analyze(player, options) {
    options = options || {};
    var metric = own(metrics, options.metric) ? metrics[options.metric] : null;
    var selectedPosition = position(player && player.position);
    if (!metric || selectedPosition && metric.positions.indexOf(selectedPosition) === -1) return emptyAnalysis(options, 'invalid_metric');
    var line = parseLine(options.line), count = options.window === undefined ? 5 : options.window;
    var selectedSeason = seasonNumber(options.season), selectedTeam = team(options.team), now = clock(options.now);
    if (line === null) return emptyAnalysis(options, 'invalid_line');
    if (count !== 5 && count !== 10) return emptyAnalysis(options, 'invalid_window');
    if (selectedSeason === null) return emptyAnalysis(options, 'invalid_season');
    if (!TEAMS.has(selectedTeam)) return emptyAnalysis(options, 'invalid_team');
    if (now === null) return emptyAnalysis(options, 'invalid_now');
    var result = emptyAnalysis(options), unique = new Map();
    array(player && player.games).forEach(function (row) {
      var valid = recordedGame(row, selectedTeam, selectedSeason, now);
      if (!valid) return;
      var stats = row.stats || {};
      var fingerprint = JSON.stringify([row.date, row.result, row.score || null,
        number(stats[options.metric]), number(stats[metric.workload])]);
      var existing = unique.get(valid.id);
      if (!existing) unique.set(valid.id, {row:row, fingerprint:fingerprint, conflict:false});
      else if (existing.fingerprint !== fingerprint) existing.conflict = true;
    });
    // Conflicting copies of the same canonical game are withheld together.
    var recorded = Array.from(unique.values()).filter(function (entry) { return !entry.conflict; })
      .map(function (entry) { return entry.row; })
      .sort(function (a,b) { return b.date.localeCompare(a.date) || b.gameId.localeCompare(a.gameId); });
    result.availableRecordedN = recorded.length;
    result.rows = recorded.slice(0, count).map(function (row) {
      var value = number((row.stats || {})[options.metric]);
      var comparison = value === null ? 'missing' : value > line ? 'over' : value < line ? 'under' : 'push';
      result.counts[comparison]++;
      return Object.assign({}, row, {stats:Object.assign({}, row.stats || {}), value:value, comparison:comparison});
    });
    var values = result.rows.filter(function (row) { return row.value !== null; }).map(function (row) { return row.value; });
    result.n = values.length;
    result.recordedN = result.rows.length;
    result.mean = mean(values);
    result.median = median(values);
    result.latestGameDate = result.rows.length ? result.rows[0].date : null;
    // This separate workload comparison always needs six recorded games,
    // including when the selected results window is five games.
    var workload = recorded.slice(0,6).map(function (row) { return number((row.stats || {})[metric.workload]); });
    if (workload.length === 6 && workload.every(function (value) { return value !== null && value >= 0; })) {
      var recent = mean(workload.slice(0,3)), prior = mean(workload.slice(3,6));
      result.workload = {key:metric.workload, label:WORKLOAD_LABELS[metric.workload], recentMean:recent,
        priorMean:prior, recentN:3, priorN:3, delta:recent-prior};
    }
    return result;
  }

  function defenseTeam(data, code) {
    var entries = data && data.teams || {};
    var keys = Object.keys(entries).filter(function (key) { return team(key) === code; });
    return keys.length === 1 ? entries[keys[0]] : null;
  }
  function scheduleEntry(row, code, season) {
    var id = gameId(row && row.id), time = timestamp(row && row.date);
    if (!id || id.season !== season || time === null || !inSeason(time, season) ||
      typeof row.home !== 'boolean' || typeof row.completed !== 'boolean') return null;
    var opponent = team(row.opponent), home = id.home === code;
    if ((id.away !== code && !home) || row.home !== home || opponent !== (home ? id.away : id.home)) return null;
    return {id:id.key, row:row, time:time, opponent:opponent};
  }
  function scheduleFingerprint(entry) {
    return JSON.stringify([entry.time, entry.opponent, entry.row.home, entry.row.completed, String(entry.row.espnId || '')]);
  }
  function verifiedSchedule(data, code, season) {
    var selected = defenseTeam(data, code), unique = new Map();
    array(selected && selected.schedule).forEach(function (row) {
      var entry = scheduleEntry(row, code, season);
      if (!entry) return;
      var previous = unique.get(entry.id), fingerprint = scheduleFingerprint(entry);
      if (!previous) unique.set(entry.id, {entry:entry, fingerprint:fingerprint, conflict:false});
      else if (previous.fingerprint !== fingerprint) previous.conflict = true;
    });
    return Array.from(unique.values()).filter(function (value) {
      if (value.conflict) return false;
      var entry = value.entry, other = defenseTeam(data, entry.opponent);
      var counterparts = array(other && other.schedule).filter(function (row) {
        var id = gameId(row && row.id);
        return id && id.key === entry.id;
      });
      if (!counterparts.length) return false;
      return counterparts.every(function (row) {
        var mirror = scheduleEntry(row, entry.opponent, season);
        return mirror && mirror.opponent === code && mirror.time === entry.time &&
          mirror.row.home !== entry.row.home && mirror.row.completed === entry.row.completed &&
          (!mirror.row.espnId || !entry.row.espnId || String(mirror.row.espnId) === String(entry.row.espnId));
      });
    }).map(function (value) { return value.entry; });
  }
  function evidence(value, limit) {
    if (!value || number(value.value) === null || !Number.isInteger(value.n) || value.n < 1 ||
      !Number.isInteger(value.expected) || value.expected < value.n || limit && value.expected > limit) return null;
    return {value:value.value, n:value.n, expected:value.expected};
  }
  function matchup(data, options) {
    options = options || {};
    var result = {status:'unavailable', reason:null, game:null, opponent:null, opponentName:null,
      home:null, date:null, key:null, last5:null, season:null,
      generatedAt:data && data.generatedAt || null, through:data && data.through || null, group:true};
    var selectedTeam = team(options.team), selectedSeason = seasonNumber(options.season), now = clock(options.now);
    function unavailable(reason) { result.reason = reason; return result; }
    if (now === null) return unavailable('invalid_now');
    if (!TEAMS.has(selectedTeam)) return unavailable('invalid_team');
    if (selectedSeason === null) return unavailable('invalid_season');
    if (!data || data.ok !== true || data.schemaVersion !== 1 || !data.teams) return unavailable('missing_defense_data');
    if (data.season !== selectedSeason) return unavailable('season_mismatch');
    if (data.seasonType !== 'REG') return unavailable('season_type_mismatch');
    var generated = timestamp(data.generatedAt), through = calendarDate(data.through);
    if (generated === null || through === null) return unavailable('missing_source_dates');
    if (generated > now + 300000 || through > Math.floor(now / DAY) * DAY) return unavailable('future_source_dates');
    if (!inSeason(through, selectedSeason) || through > Math.floor(generated / DAY) * DAY) return unavailable('inconsistent_source_dates');
    if (now - generated > MAX_DEFENSE_AGE_MS) { result.status = 'stale'; return unavailable('stale_defense_data'); }
    if (!defenseTeam(data, selectedTeam)) return unavailable('missing_team');
    var upcoming = verifiedSchedule(data, selectedTeam, selectedSeason)
      .filter(function (entry) { return entry.row.completed === false && entry.time > now; })
      .sort(function (a,b) { return a.time-b.time; })[0];
    if (!upcoming) return unavailable('no_verified_upcoming_game');
    result.game = {id:upcoming.row.id, espnId:upcoming.row.espnId || null, opponent:upcoming.opponent,
      home:upcoming.row.home, date:upcoming.row.date, completed:false};
    result.opponent = upcoming.opponent;
    result.opponentName = (defenseTeam(data, upcoming.opponent) || {}).name || upcoming.opponent;
    result.home = upcoming.row.home;
    result.date = upcoming.row.date;
    var suffix = {passingYards:'passingYards', passingTouchdowns:'passingTD', rushingYards:'rushingYards',
      rushingTouchdowns:'rushingTD', receivingYards:'receivingYards', receptions:'receptions', receivingTouchdowns:'receivingTD'};
    var selectedPosition = position(options.position), metric = own(metrics, options.metric) ? metrics[options.metric] : null;
    if (!metric || metric.positions.indexOf(selectedPosition) === -1 || !own(suffix, options.metric)) {
      result.status = 'unsupported'; return unavailable('unsupported_position_metric');
    }
    result.key = selectedPosition + '_' + suffix[options.metric];
    var opponent = defenseTeam(data, upcoming.opponent), averages = opponent && opponent.averages || {};
    result.last5 = evidence(averages.last5 && averages.last5[result.key], 5);
    result.season = evidence(averages.season && averages.season[result.key]);
    if (!result.last5 && !result.season) return unavailable('missing_position_evidence');
    result.status = 'available';
    return result;
  }

  return {metrics:metrics, getMetrics:getMetrics, parseLine:parseLine, analyze:analyze,
    matchup:matchup, MAX_DEFENSE_AGE_MS:MAX_DEFENSE_AGE_MS};
});
