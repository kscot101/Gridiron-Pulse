'use strict';
// Independent source-conflict regressions. No browser or network is used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const Feed = require('../assets/homepage-feed.js');
require('../assets/homepage-score-source.js');
const Picks = require('../assets/saved-picks.js');

const NOW = Date.parse('2026-12-04T15:00:00Z');
const HOUR = 3600000;
const iso = (value) => new Date(value).toISOString();
const clone = (value) => JSON.parse(JSON.stringify(value));

function event({ state = 'pre', kickoff = NOW + 2 * 24 * HOUR, id = 'game', awayScore = 0, homeScore = 0 } = {}) {
  return {
    id, date: iso(kickoff), name: 'Away at Home', shortName: 'AAA @ BBB',
    season: { year: 2026, type: 2 }, week: { number: 13 },
    status: { type: { state, completed: state === 'post' } },
    competitions: [{ competitors: [
      { homeAway: 'away', team: { id: '1', abbreviation: 'AAA' }, score: String(awayScore) },
      { homeAway: 'home', team: { id: '2', abbreviation: 'BBB' }, score: String(homeScore) },
    ] }],
  };
}

function mirror({ age = 60000, events = [event()] } = {}) {
  return {
    ok: true, fetchedAt: iso(NOW - age),
    scoreboard: { season: { year: 2026, type: 2 }, week: { number: 13 }, events },
  };
}

function snapshot({ age = 30000, state = 'pre', kickoff = NOW + 2 * 24 * HOUR } = {}) {
  return {
    generatedAt: iso(NOW - age), sourceGeneratedAt: iso(NOW - age),
    season: { year: 2026, type: 2, week: 13 },
    games: [{
      id: 'game', date: iso(kickoff),
      status: { state, completed: state === 'post' },
      teams: { away: { id: '1', abbreviation: 'AAA', score: 21 }, home: { id: '2', abbreviation: 'BBB', score: 14 } },
    }],
    playerEdge: [{ gameId: 'game', picks: [{ name: 'Player', team: 'AAA' }] }],
    availability: { items: [{ name: 'Player', status: 'Questionable' }] },
    summary: { availabilityConcernCount: 1 },
  };
}

function forecast(kickoff = NOW + 2 * 24 * HOUR) {
  return {
    trialOnly: true,
    forecasts: [{
      id: 'game|123|v2.1-tracked-1', gameId: 'game', athleteId: '123',
      playerName: 'Player', position: 'QB', model: 'v2.1-tracked-1',
      team: 'AAA', opponent: 'BBB', season: 2026, week: 13,
      kickoff: iso(kickoff), recordedAt: iso(NOW - HOUR), sourceGeneratedAt: iso(NOW - 1.5 * HOUR),
      forecastHash: 'a'.repeat(64), predictions: { passing_yards: 200 },
    }],
  };
}

test('future live and final analysis cannot become current data', () => {
  for (const state of ['in', 'post']) {
    const candidate = snapshot({ state });
    assert.equal(Feed.current(candidate, null, NOW), false, `no-board ${state} snapshot must be rejected`);
    const result = Feed.composeSources([candidate], mirror(), null, NOW);
    assert.equal(result.feedStatus.analysisCurrent, false);
    assert.equal(result.games[0].status.state, 'pre');
  }
});

test('analysis validation rejects duplicate IDs even without a scoreboard', () => {
  const candidate = snapshot();
  candidate.games.push(clone(candidate.games[0]));
  assert.equal(Feed.current(candidate, null, NOW), false);
});

test('analysis validation rejects missing or same-team identities without a scoreboard', () => {
  const missing = snapshot();
  missing.games[0].teams = {};
  assert.equal(Feed.current(missing, null, NOW), false);
  const same = snapshot();
  same.games[0].teams.home = clone(same.games[0].teams.away);
  assert.equal(Feed.current(same, null, NOW), false);
});

test('malformed fresh scoreboards are not advertised as current or live', () => {
  const broken = event();
  broken.competitions[0].competitors = [];
  const result = Feed.composeSources([], mirror({ events: [broken] }), null, NOW);
  assert.equal(result.feedStatus.available, false);
  assert.equal(result.feedStatus.liveScoresCurrent, false);
  assert.equal(result.games.length, 0);
});

test('duplicate fresh scoreboard IDs do not produce duplicate current games', () => {
  const item = event();
  const result = Feed.composeSources([], mirror({ events: [item, clone(item)] }), null, NOW);
  assert.equal(result.feedStatus.available, false);
  assert.equal(result.games.length, 0);
});

test('a known final is never regressed to in-progress by source precedence', () => {
  const kickoff = NOW - 3 * HOUR;
  const final = snapshot({ age: 2 * 60000, state: 'post', kickoff });
  const laterLive = mirror({ age: 60000, events: [event({ state: 'in', kickoff, awayScore: 14, homeScore: 14 })] });
  const result = Feed.composeSources([final], laterLive, null, NOW);
  // Retain the known final or withhold the conflicting game; never reopen it.
  assert.notEqual(result.games[0] && result.games[0].status.state, 'in');
});

test('a known scoreboard final rejects a later pregame analysis snapshot', () => {
  const kickoff = NOW - 3 * HOUR;
  const pregame = snapshot({ age: 30000, kickoff });
  const final = mirror({ events: [event({ state: 'post', kickoff, awayScore: 21, homeScore: 14 })] });
  const result = Feed.composeSources([pregame], final, null, NOW);
  assert.equal(result.games[0].status.state, 'post');
  assert.equal(result.games[0].teams.away.score, 21);
  assert.equal(result.feedStatus.analysisCurrent, false);
  assert.equal(result.feedStatus.gamesCheckedAt, final.fetchedAt);
});

test('a newer compatible analysis supplies scores without rewriting its timestamp', () => {
  const kickoff = NOW - HOUR;
  const analysis = snapshot({ age: 30000, state: 'in', kickoff });
  const prior = mirror({ age: 10 * 60000, events: [event({ state: 'pre', kickoff })] });
  const result = Feed.composeSources([analysis], prior, null, NOW);
  assert.equal(result.games[0].status.state, 'in');
  assert.equal(result.feedStatus.analysisCurrent, true);
  assert.equal(result.feedStatus.gamesCheckedAt, analysis.generatedAt);
  assert.equal(result.generatedAt, analysis.generatedAt);
});

test('saved schedule fallback contains only future fixtures and no live claims or scores', () => {
  const old = mirror({ age: 3 * HOUR, events: [
    event(),
    event({ id: 'started', state: 'in', kickoff: NOW - 4 * HOUR, awayScore: 14 }),
    event({ id: 'finished', state: 'post', kickoff: NOW - 10 * HOUR, awayScore: 21 }),
  ] });
  const result = Feed.composeSources([snapshot({ age: 4 * HOUR })], old, null, NOW);
  assert.deepEqual(result.games.map((g) => g.id), ['game']);
  assert.equal(result.games[0].teams.away.score, null);
  assert.equal(result.games[0].teams.home.score, null);
  assert.equal(result.feedStatus.savedSchedule, true);
  assert.equal(result.feedStatus.scheduleCurrent, false);
  assert.equal(result.feedStatus.liveScoresCurrent, false);
  assert.equal(result.feedStatus.analysisCurrent, false);
  assert.equal(result.feedStatus.gamesCheckedAt, old.fetchedAt);
  assert.equal(result.generatedAt, old.fetchedAt);
  assert.equal(result.playerEdge.length, 0);
  assert.equal(result.availability.items.length, 0);
  assert.equal(result.recentGames.length, 0);
});

test('saved schedules older than 72 hours and future timestamps are rejected', () => {
  for (const age of [72 * HOUR + 1, -6 * 60000]) {
    const result = Feed.composeSources([], mirror({ age }), null, NOW);
    assert.equal(result.feedStatus.available, false);
    assert.equal(result.games.length, 0);
  }
});

test('saved picks expire exactly at kickoff', () => {
  const kickoff = NOW + 2 * 24 * HOUR;
  const data = forecast(kickoff);
  const schedule = mirror();
  schedule.fetchedAt = iso(kickoff - 60000);
  assert.equal(Picks.select(data, schedule, kickoff - 1, 'v2.1-tracked-1').length, 1);
  assert.equal(Picks.select(data, schedule, kickoff, 'v2.1-tracked-1').length, 0);
});

test('newly fetched wrappers do not refresh stale analysis sources', () => {
  const candidate = snapshot();
  candidate.sourceGeneratedAt = iso(NOW - 4 * HOUR);
  const result = Feed.composeSources([candidate], mirror(), null, NOW);
  assert.equal(result.feedStatus.analysisCurrent, false);
  assert.equal(result.playerEdge.length, 0);
});

test('unavailable feed renders an unknown game count rather than zero', () => {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const start = html.indexOf('function renderHeader()');
  const end = html.indexOf('function renderScores()', start);
  assert.ok(start >= 0 && end > start);
  const nodes = new Map();
  const get = (id) => {
    if (!nodes.has(id)) nodes.set(id, { textContent: '' });
    return nodes.get(id);
  };
  vm.runInNewContext(html.slice(start, end) + '\nrenderHeader();', {
    state: { snapshot: Feed.composeSources([], null, null, NOW) },
    document: { getElementById: get },
    text: (value, fallback = '') => value == null ? fallback : String(value),
    number: (value, fallback = 0) => value != null && Number.isFinite(Number(value)) ? Number(value) : fallback,
    shortTime: () => '—',
  });
  assert.notEqual(String(get('meta-games').textContent), '0');
  assert.match(String(get('meta-games').textContent), /—|unavailable|unknown/i);
});


test('missing input timestamp stays unknown; present timestamp stays tied to selected analysis', () => {
  const recent = snapshot();
  const known = snapshot({age: 60000});
  delete recent.sourceGeneratedAt;
  let result = Feed.composeSources([recent, known], mirror(), null, NOW);
  assert.equal(result.feedStatus.analysisCurrent, true);
  assert.equal(result.feedStatus.analysisGeneratedAt, recent.generatedAt);
  assert.equal(result.feedStatus.analysisSourceGeneratedAt, null);
  result = Feed.composeSources([known], mirror(), null, NOW);
  assert.equal(result.feedStatus.analysisSourceGeneratedAt, known.sourceGeneratedAt);
  known.sourceGeneratedAt = iso(NOW - 4 * HOUR);
  result = Feed.composeSources([known], mirror(), null, NOW);
  assert.equal(result.feedStatus.analysisCurrent, false);
  assert.equal(result.feedStatus.analysisSourceGeneratedAt, known.sourceGeneratedAt);
});
