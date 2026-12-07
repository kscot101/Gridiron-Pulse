'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const A = require('./improvement_audit.cjs');
const NOW = Date.parse('2026-12-07T12:00:00Z');
const iso = delta => new Date(NOW + delta).toISOString();
const TEAM = {teamId: '2', abbreviation: 'BUF', currentRecord: '10-1', gamesPlayed: 11, remainingGames: 6, projectedRecord: '14-3', projectedWins: {low: 12, mean: 14, high: 16}, playoffPct: 90, divisionPct: 70, nextGames: []};
const season = () => ({generatedAt: iso(-60000), sourceGeneratedAt: iso(-120000), seasonYear: 2026, teams: [structuredClone(TEAM)]});
const spec = id => A.ENDPOINTS.find(item => item.id === id);
const assessed = (id, payload) => A.assessEndpoint({...spec(id), status: 'ok', payload}, NOW);

test('offline and unreachable checks cannot produce an all-pass summary', () => {
  for (const status of ['unverified', 'unreachable', 'missing', 'http_error', 'too_large']) {
    const result = A.assessEndpoint({...spec('season'), status}, NOW);
    assert.equal(A.summarize(result.checks).status, 'warning');
  }
  assert.equal(A.summarize([]).status, 'warning');
  assert.equal(A.summarize([{status: 'pass'}, {status: 'fail'}]).status, 'fail');
});
test('timestamps distinguish missing, invalid, stale and future values', () => {
  assert.equal(A.stamp(null, NOW, 86400000).status, 'missing');
  assert.equal(A.stamp('2026-12-07T12:00:00', NOW, 86400000).status, 'invalid');
  assert.equal(A.stamp(iso(-86400001), NOW, 86400000).status, 'stale');
  assert.equal(A.stamp(iso(300001), NOW, 86400000).status, 'future');
  assert.equal(A.stamp(iso(-60000), NOW, 86400000).status, 'fresh');
});
test('named and generic wrappers preserve explicit unavailable states', () => {
  const data = season();
  assert.equal(A.unwrap({ok: true, seasonOutlook: data}, 'season').data, data);
  assert.equal(A.unwrap({data: {snapshot: data}}, 'season').data, data);
  assert.equal(A.unwrap({ok: false, seasonOutlook: data}, 'season').unavailable, true);
  assert.throws(() => A.unwrap({ok: true, seasonOutlook: null}, 'season'));
  assert.throws(() => A.unwrap([], 'season'));
});
test('transport, HTTP, malformed JSON and oversized responses remain distinct', async () => {
  const options = {now: NOW};
  assert.equal((await A.fetchEndpoint(spec('season'), {...options, fetchImpl: async () => { throw new Error('connection refused'); }})).status, 'unreachable');
  assert.equal((await A.fetchEndpoint(spec('season'), {...options, fetchImpl: async () => new Response('', {status: 404})})).status, 'missing');
  assert.equal((await A.fetchEndpoint(spec('season'), {...options, fetchImpl: async () => new Response('', {status: 503})})).status, 'http_error');
  assert.equal((await A.fetchEndpoint(spec('season'), {...options, fetchImpl: async () => new Response(null, {status: 204})})).status, 'invalid');
  const invalid = await A.fetchEndpoint(spec('season'), {...options, fetchImpl: async () => new Response('not JSON')});
  assert.equal(invalid.status, 'invalid');
  assert.equal(A.summarize(A.assessEndpoint(invalid, NOW).checks).status, 'fail');
  assert.equal((await A.fetchEndpoint(spec('season'), {...options, maxBytes: 2, fetchImpl: async () => new Response('large')})).status, 'too_large');
  await assert.rejects(A.fetchEndpoint({...spec('season'), url: 'https://example.invalid/run-now'}), /not approved/);
});
test('fetches use GET without redirects or authentication and validate JSON wrappers', async () => {
  const result = await A.fetchEndpoint(spec('season'), {now: NOW, fetchImpl: async (url, options) => {
    assert.equal(url, spec('season').url); assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error'); assert.equal(options.credentials, 'omit');
    assert.equal(options.headers.Authorization, undefined);
    return new Response(JSON.stringify({ok: true, seasonOutlook: season()}));
  }});
  assert.equal(result.status, 'ok');
  assert.equal(A.assessEndpoint(result, NOW).data.seasonYear, 2026);
});
test('model freshness never replaces an old or missing source timestamp', () => {
  const payload = season(); payload.sourceGeneratedAt = iso(-2 * 86400000);
  const result = assessed('season', {seasonOutlook: payload});
  assert.equal(result.fact.timestamps.generatedAt.status, 'fresh');
  assert.equal(result.fact.timestamps.sourceGeneratedAt.status, 'stale');
  assert.equal(result.checks.find(item => item.id === 'season:sourceGeneratedAt').status, 'warning');
  payload.generatedAt = iso(600000);
  assert.equal(assessed('season', payload).checks.find(item => item.id === 'season:generatedAt').status, 'fail');
});
test('missing or duplicate teams cannot pass the 32-team identity check', () => {
  for (const teams of [undefined, [], Array.from({length: 32}, () => structuredClone(TEAM))]) {
    const result = assessed('season', {...season(), teams});
    assert.equal(result.checks.find(item => item.id === 'season:teams').status, 'fail');
  }
});
test('actual shared guard accepts valid math and fails impossible outcomes', () => {
  assert.equal(A.evaluateTeams(season(), null, NOW).teams[0].status, 'pass');
  const payload = season(); payload.teams[0].projectedRecord = '22-0';
  const result = A.evaluateTeams(payload, null, NOW);
  assert.equal(result.teams[0].status, 'fail'); assert.equal(result.teams[0].available, false);
  const counts = season(); counts.teams[0].remainingGames = 8;
  assert.equal(A.evaluateTeams(counts, null, NOW).teams[0].status, 'fail');
});
test('withheld, stale and invalid historical forecasts have different evidence', () => {
  const history = {...season(), teams: [{...structuredClone(TEAM), games: 11, forecastAvailable: false, adjusted: null}]};
  let result = A.evaluateTeams(season(), history, NOW);
  assert.equal(result.teams[0].status, 'warning'); assert.equal(result.teams[0].withheld, true);
  const old = season(); old.generatedAt = iso(-2 * 86400000);
  result = A.evaluateTeams(old, null, NOW);
  assert.equal(result.teams[0].status, 'warning'); assert.match(result.teams[0].reason, /fresh update/);
  history.teams[0].forecastAvailable = true;
  history.teams[0].adjusted = {...TEAM, playoffPct: 30, divisionPct: 80};
  assert.equal(A.evaluateTeams(season(), history, NOW).teams[0].status, 'fail');
  history.teams[0].forecastAvailable = false;
  assert.match(A.evaluateTeams(season(), history, NOW).teams[0].reason, /withheld but also supplies/);
});
test('reports escape source-controlled markup and state verification limits', () => {
  const text = A.reportMarkdown({generatedAt: iso(0), sourceCommit: 'abc', mode: 'offline', summary: {status: 'warning'}, checks: [{id: '<script>', status: 'warning', detail: '| fake pass\n<img src=x>'}], network: [{url: spec('season').url, status: 'unverified'}]});
  assert.ok(!text.includes('<script>')); assert.ok(!text.includes('<img'));
  assert.match(text, /Offline mode leaves every remote source unverified/);
  assert.match(text, /do not establish that the entire website is down/);
});


test('worker and published mirror freshness are assessed separately', () => {
  const good = {generatedAt: iso(-60000), season: {year: 2026}, games: []};
  assert.equal(assessed('homepage-feed', {snapshot: good}).fact.timestamps.generatedAt.status, 'fresh');
  const old = {...good, generatedAt: iso(-4 * 3600000)};
  const result = assessed('homepage-mirror', {snapshot: old});
  assert.equal(result.fact.timestamps.generatedAt.status, 'stale');
  assert.equal(result.fact.timestamps.sourceGeneratedAt.status, 'missing');
  assert.equal(assessed('homepage-scoreboard', {ok: true, fetchedAt: iso(-60000), scoreboard: {events: [{}]}}).checks[0].status, 'pass');
  assert.equal(assessed('homepage-refresh-status', {ok: true, checkedAt: iso(-4 * 3600000), workflowRun: '123'}).checks[0].status, 'warning');
});

test('failed refresh reports retain execution timing without claiming a successful refresh', () => {
  const result = assessed('homepage-refresh-status', {ok: false, checkedAt: iso(-4 * 3600000), workflowRun: '456', historyWarmupComplete: false, sourceTimestampStatus: 'missing'});
  assert.equal(result.fact.timestamps.checkedAt.status, 'stale');
  assert.equal(result.fact.workflowRun, '456');
  assert.equal(result.fact.reportedOk, false);
  assert.equal(result.fact.historyWarmupComplete, false);
  assert.equal(result.fact.sourceTimestampStatus, 'missing');
  assert.equal(result.checks.find(item => item.id.endsWith(':ok')).status, 'warning');
  assert.equal(A.summarize(result.checks).status, 'warning');
  const malformed = assessed('homepage-refresh-status', {ok: false, checkedAt: 'not-a-date', workflowRun: 'bad'});
  assert.equal(malformed.fact.workflowRun, null);
  assert.equal(A.summarize(malformed.checks).status, 'fail');
  const unavailable = assessed('homepage-refresh-status', {ok: true, available: false, checkedAt: iso(-60000)});
  assert.equal(unavailable.checks.find(item => item.id.endsWith(':ok')).status, 'warning');
});
