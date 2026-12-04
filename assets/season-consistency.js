/* Keep reported results separate from season forecasts. Invalid inputs never
   become replacement predictions: both cards and profiles use this decision. */
(function(root) {
  'use strict';
  var MAX_AGE = 24 * 60 * 60 * 1000;
  function list(value) { return Array.isArray(value) ? value : []; }
  function number(value) {
    if (value == null || typeof value === 'boolean' || !['string', 'number'].includes(typeof value) || String(value).trim() === '') return null;
    var parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  function bounded(value, low, high) { var n = number(value); return n != null && n >= low && n <= high ? n : null; }
  function valueLabel(value, digits, low, high) {
    var n = low == null ? number(value) : bounded(value, low, high);
    return n == null ? '—' : digits == null ? String(n) : n.toFixed(digits);
  }
  function percentLabel(value) { var n = bounded(value, 0, 100); return n == null ? '—' : n.toFixed(n % 1 ? 1 : 0) + '%'; }
  function sameTeam(a, b) {
    function code(team) {
      var raw = team && (team.canonicalAbbreviation || team.abbreviation || team.team);
      if (typeof raw !== 'string') return '';
      raw = raw.trim().toUpperCase();
      return /^[A-Z]{2,3}$/.test(raw) ? ({WSH:'WAS',LA:'LAR',STL:'LAR',OAK:'LV',SD:'LAC',JAC:'JAX'})[raw] || raw : '';
    }
    var aa = code(a), bb = code(b), idA = a && (a.teamId || a.id), idB = b && (b.teamId || b.id);
    if (idA != null && idB != null && String(idA) !== String(idB)) return false;
    if (aa && bb) return aa === bb;
    return idA != null && idB != null;
  }
  function record(value) {
    var match = typeof value === 'string' && value.trim().match(/^(\d+)\s*[-–]\s*(\d+)(?:\s*[-–]\s*(\d+))?$/);
    if (!match) return null;
    var wins = Number(match[1]), losses = Number(match[2]), ties = Number(match[3] || 0), games = wins + losses + ties;
    if (games > 17) return null;
    return { wins: wins, losses: losses, ties: ties, games: games, label: wins + '-' + losses + (ties ? '-' + ties : '') };
  }
  function sameRecord(a, b) { return !!a && !!b && a.wins === b.wins && a.losses === b.losses && a.ties === b.ties; }
  function extendsRecord(a, b) { return a.games > b.games && a.wins >= b.wins && a.losses >= b.losses && a.ties >= b.ties; }
  function timestamp(value) { return typeof value === 'string' && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? Date.parse(value) : NaN; }
  function fresh(source, now) {
    var at = timestamp(source && source.generatedAt);
    return Number.isFinite(at) && now - at <= MAX_AGE && at - now <= 300000;
  }
  function year(source) { return number(source && (source.seasonYear || (source.season && source.season.year) || source.season)); }
  function dateLabel(value) {
    var at = timestamp(value);
    return Number.isFinite(at) ? new Date(at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'date unavailable';
  }
  function gameDate(game) { return timestamp(game && (game.date || game.kickoff || game.startDate)); }
  function completed(game) { var status = game && game.status || {}; return status.completed === true || status.state === 'post' || (status.type || {}).completed === true || (status.type || {}).state === 'post'; }
  function priorGame(game, source, now) {
    var at = gameDate(game), week = number(game && game.week), currentWeek = number(source && source.seasonWeek);
    return completed(game) || (Number.isFinite(at) && at <= now) || (week != null && currentWeek != null && week < currentWeek);
  }
  function nextGame(team, source, now) {
    var next = list(team && team.nextGames).filter(function(game) {
      return !priorGame(game, source, now) && Number.isFinite(gameDate(game)) && gameDate(game) > now;
    }).sort(function(a, b) { return gameDate(a) - gameDate(b); })[0];
    if (!next) return null;
    var week = bounded(next.week, 1, 18);
    return Object.assign({}, next, { week: Number.isInteger(week) ? week : null, winProbability: bounded(next.winProbability, 0, 100) });
  }
  function validate(candidate, current) {
    if (!current) return 'The current record is unavailable or inconsistent.';
    var projected = record(candidate && candidate.projectedRecord);
    if (!projected || projected.games !== 17 || projected.wins < current.wins || projected.losses < current.losses || projected.ties < current.ties) return 'The forecast conflicts with games already completed.';
    var range = candidate.projectedWins || {}, low = number(range.low), mean = number(range.mean), high = number(range.high), maxWins = 17 - current.losses - current.ties;
    if (low == null || mean == null || high == null || low < current.wins || low > mean || mean > high || high > maxWins) return 'The projected win range conflicts with the current record.';
    var playoff = number(candidate.playoffPct), division = number(candidate.divisionPct);
    if (playoff == null || division == null || playoff < 0 || playoff > 100 || division < 0 || division > playoff) return 'The postseason probabilities are inconsistent.';
    return '';
  }
  function view(team, history, source, historySource, now) {
    now = now == null ? Date.now() : now;
    team = team || {}; source = source || {};
    if (history && !sameTeam(team, history)) history = null;
    var sourceYear = year(source), historyYear = year(historySource), expectedYear = new Date(now).getUTCFullYear() - (new Date(now).getUTCMonth() < 2 ? 1 : 0);
    var baseCurrent = sourceYear === expectedYear ? record(team.currentRecord) : null;
    // An expired or future-dated comparison feed cannot overrule a fresh base
    // record. It is not silently merged merely because its season matches.
    var historyCurrent = historyYear === expectedYear && fresh(historySource, now) ? record(history && history.currentRecord) : null;
    if (historyCurrent && history.games != null && number(history.games) !== historyCurrent.games) historyCurrent = null;
    var current = baseCurrent, currentAt = source.generatedAt, recordsAgree = !historyCurrent || !baseCurrent || sameRecord(baseCurrent, historyCurrent), conflict = false;
    if (historyCurrent && (!current || extendsRecord(historyCurrent, current))) { current = historyCurrent; currentAt = historySource.generatedAt; }
    else if (historyCurrent && current && !sameRecord(current, historyCurrent) && !extendsRecord(current, historyCurrent)) { current = null; conflict = true; }
    var historical = history && history.historical || {};
    var sample = number(historical.count);
    var historyContext = !!(historical.active && Number.isInteger(sample) && sample > 0 && bounded(historical.meanWins, 0, 17) != null && historyYear === expectedYear && fresh(historySource, now) && historyCurrent && sameRecord(historyCurrent, current));
    var output = {
      available: false, currentRecord: current ? current.label : null, currentRecordAsOf: currentAt || null,
      completedGames: current ? current.games : null, remainingGames: current ? 17 - current.games : null,
      historyContextActive: historyContext, historicalAdjusted: false, reason: '', sourceGeneratedAt: null,
      projection: null, projectedRecord: null, playoffPct: null, divisionPct: null,
      confidence: null, confidenceLabel: null, rank: null, scheduleRank: null, next: null
    };
    if (conflict) output.reason = 'The source records disagree. A refreshed forecast is needed.';
    else if (!current) output.reason = 'The current season record could not be verified.';
    else if (sourceYear !== expectedYear) output.reason = 'The season forecast is from a different season.';
    else if (!fresh(source, now)) output.reason = 'The season forecast is awaiting a fresh update.';
    else if (source.available === false) output.reason = 'The source has marked the season forecast unavailable.';
    else if (!sameRecord(baseCurrent, current)) output.reason = 'The forecast has not caught up with the reported current record.';
    else if ((team.gamesPlayed != null && number(team.gamesPlayed) !== current.games) || (team.remainingGames != null && number(team.remainingGames) !== 17 - current.games)) output.reason = 'The completed and remaining game counts do not match the current record.';
    else if (list(team.nextGames).some(function(game) { return priorGame(game, source, now); })) output.reason = 'The forecast still includes a past game in its upcoming schedule.';
    else output.reason = validate(team, current);
    if (output.reason) return output;
    var selected = team;
    if (historyContext && recordsAgree && historyYear === sourceYear && !validate(history.adjusted, current)) {
      selected = history.adjusted; output.historicalAdjusted = true;
    }
    output.available = true;
    output.projection = selected.projectedWins;
    output.projectedRecord = record(selected.projectedRecord).label;
    output.playoffPct = number(selected.playoffPct);
    output.divisionPct = number(selected.divisionPct);
    output.confidence = bounded(selected.confidence, 0, 100);
    output.confidenceLabel = output.confidence != null ? selected.confidenceLabel || (output.historicalAdjusted ? 'Historical model' : 'Model') : null;
    output.rank = number(output.historicalAdjusted ? history.adjustedRank : team.rank);
    if (output.rank == null || !Number.isInteger(output.rank) || output.rank < 1 || output.rank > 32) output.rank = null;
    output.scheduleRank = bounded(team.scheduleRank, 1, 32);
    if (!Number.isInteger(output.scheduleRank)) output.scheduleRank = null;
    output.sourceGeneratedAt = output.historicalAdjusted ? historySource.generatedAt : source.generatedAt;
    output.next = nextGame(team, source, now);
    return output;
  }
  var api = { view: view, record: record, validate: validate, fresh: fresh, dateLabel: dateLabel, nextGame: nextGame, valueLabel: valueLabel, percentLabel: percentLabel, MAX_AGE: MAX_AGE };
  root.GPSeasonConsistency = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
