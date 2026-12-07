#!/usr/bin/env node
'use strict';
// Collect evidence only. Production files and forecast history are never written.
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const C = require('../assets/season-consistency.js');
const ROOT = path.resolve(__dirname, '..');
const SITE = 'https://kscot101.github.io/Gridiron-Pulse/';
const ENDPOINTS = Object.freeze([
  ['homepage', SITE, 'page'],
  ['players-page', SITE + 'projections-2026.html', 'page'],
  ['homepage-feed', 'https://grid-pulse-agent.kadescott97.workers.dev/latest', 'homepage'],
  ['homepage-health', 'https://grid-pulse-agent.kadescott97.workers.dev/health', 'health'],
  ['homepage-mirror', SITE + 'data/homepage-snapshot.json', 'homepage'],
  ['homepage-scoreboard', SITE + 'data/homepage-scoreboard.json', 'scoreboard'],
  ['homepage-refresh-status', SITE + 'data/homepage-feed-status.json', 'refresh-status'],
  ['season-health', 'https://gridiron-pulse-season.kadescott97.workers.dev/health', 'health'],
  ['season', 'https://gridiron-pulse-season.kadescott97.workers.dev/season-outlook', 'season'],
  ['history-health', 'https://gridiron-pulse-history.kadescott97.workers.dev/health', 'health'],
  ['history', 'https://gridiron-pulse-history.kadescott97.workers.dev/historical-outlook', 'history'],
].map(([id, url, kind]) => Object.freeze({id, url, kind})));
const TESTS = [
  ['node', 'scripts/test_homepage_feed.js'], ['node', 'scripts/test_feed_consistency_review.js'],
  ['node', 'scripts/test_projection_safety.js'], ['node', 'scripts/test_season_consistency.js'],
  ['node', 'scripts/test_pick_copy.js'], ['node', 'scripts/test_native_projection_consistency.js'],
  ['python', 'scripts/test_homepage_refresh.py'], ['python', 'scripts/test_homepage_publish.py'],
];
const NFL = new Set('ARI ATL BAL BUF CAR CHI CIN CLE DAL DEN DET GB HOU IND JAX KC LAC LAR LV MIA MIN NE NO NYG NYJ PHI PIT SEA SF TB TEN WAS'.split(' '));
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const short = (value, limit = 2000) => String(value ?? '').replace(/\u001b\[[0-9;]*m/g, '').slice(0, limit);
const check = (id, status, detail, extra = {}) => ({id, status, detail, ...extra});
function teamKey(team) {
  const raw = short(team && (team.canonicalAbbreviation || team.abbreviation || team.team), 20).trim().toUpperCase();
  return ({WSH: 'WAS', LA: 'LAR', STL: 'LAR', OAK: 'LV', SD: 'LAC', JAC: 'JAX'})[raw] || raw;
}
function stamp(value, now, maxAge) {
  if (value == null || value === '') return {value: null, ageSeconds: null, status: 'missing'};
  const at = typeof value === 'string' && /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? Date.parse(value) : NaN;
  if (!Number.isFinite(at)) return {value: short(value, 80), ageSeconds: null, status: 'invalid'};
  const age = now - at;
  return {value, ageSeconds: Math.round(age / 1000), status: age < -300000 ? 'future' : age > maxAge ? 'stale' : 'fresh'};
}
function unwrap(payload, kind) {
  let data = payload;
  for (let depth = 0; depth < 4; depth++) {
    if (!object(data)) throw new Error('Expected a JSON object.');
    if (data.ok === false || data.available === false) return {data, unavailable: true};
    const keys = [{season: 'seasonOutlook', history: 'historicalOutlook', homepage: 'snapshot'}[kind], 'snapshot', 'data'].filter(Boolean);
    const key = keys.find(name => Object.hasOwn(data, name));
    if (!key || kind === 'health') return {data, unavailable: false};
    data = data[key];
  }
  throw new Error('Too many response wrappers.');
}
async function fetchEndpoint(spec, {fetchImpl = fetch, now = Date.now(), maxBytes = 4 * 1024 * 1024, timeoutMs = 12000} = {}) {
  if (!ENDPOINTS.some(item => item.id === spec.id && item.url === spec.url && item.kind === spec.kind)) throw new Error('Endpoint is not approved.');
  const fact = {...spec, fetchedAt: new Date(now).toISOString()};
  try {
    const response = await fetchImpl(spec.url, {method: 'GET', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(timeoutMs), headers: {Accept: spec.kind === 'page' ? 'text/html' : 'application/json', 'User-Agent': 'GridironPulse-ImprovementAudit/1'}});
    fact.httpStatus = response.status;
    if (!response.ok) {
      if (response.body) await response.body.cancel();
      return {...fact, status: response.status === 404 ? 'missing' : 'http_error', error: `HTTP ${response.status}; this source was not verified.`};
    }
    if (!response.body) return {...fact, status: 'invalid', error: 'Successful response had no body.'};
    const reader = response.body.getReader(), chunks = [];
    let bytes = 0;
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) { await reader.cancel(); return {...fact, status: 'too_large', bytes, error: 'Response exceeded the audit size limit; verification incomplete.'}; }
      chunks.push(Buffer.from(value));
    }
    const body = Buffer.concat(chunks).toString('utf8');
    fact.bytes = bytes;
    if (spec.kind === 'page') return {...fact, status: 'ok', body};
    try { return {...fact, status: 'ok', payload: JSON.parse(body)}; }
    catch { return {...fact, status: 'invalid', error: 'Successful response did not contain valid JSON.'}; }
  } catch (error) {
    return {...fact, status: 'unreachable', error: short(error.message, 180) + '; this request could not verify the source.'};
  }
}
function assessEndpoint(result, now) {
  const {payload, body, ...fact} = result;
  if (result.status !== 'ok') return {fact, checks: [check(result.id, result.status === 'invalid' ? 'fail' : result.status === 'unverified' ? 'unverified' : 'warning', result.error || 'Remote verification was not requested.')]};
  if (result.kind === 'page') {
    const valid = /<html\b/i.test(body || '') && /<title\b[^>]*>[^<]+<\/title>/i.test(body || '');
    return {fact, checks: [check(result.id, valid ? 'pass' : 'fail', valid ? 'HTML and page title received; browser usability was not tested.' : 'Successful page response lacks expected HTML/title markup.')]};
  }
  let data, unavailable;
  try { ({data, unavailable} = unwrap(payload, result.kind)); }
  catch (error) { return {fact, checks: [check(result.id, 'fail', error.message)]}; }
  fact.version = typeof data.version === 'string' ? short(data.version, 80) : null;
  // A failed refresh is still a useful dated execution report. Keep its check
  // time and run identity instead of treating it as an absent forecast payload.
  if (unavailable && result.kind !== 'refresh-status') return {fact, checks: [check(result.id, 'warning', 'The source explicitly reports unavailable data.')], data: null};
  if (result.kind === 'health') {
    const status = data.ok !== true ? 'fail' : data.bindings?.kv === false ? 'warning' : 'pass';
    return {fact, checks: [check(result.id, status, status === 'pass' ? 'Worker health response reports ok; forecast validity is checked separately.' : 'Worker health did not confirm required readiness/storage.')]};
  }
  if (result.kind === 'scoreboard' || result.kind === 'refresh-status') {
    const key = result.kind === 'scoreboard' ? 'fetchedAt' : 'checkedAt';
    const timestamp = stamp(data[key], now, 90 * 60000);
    fact.timestamps = {[key]: timestamp};
    const status = timestamp.status === 'fresh' ? 'pass' : timestamp.status === 'stale' ? 'warning' : 'fail';
    const checks = [check(result.id + ':' + key, status, key + ': ' + timestamp.status + (timestamp.ageSeconds == null ? '' : ' (' + timestamp.ageSeconds + ' seconds old).'))];
    if (result.kind === 'scoreboard') {
      const events = data.scoreboard?.events;
      checks.push(check(result.id + ':events', Array.isArray(events) && events.length ? 'pass' : 'fail', Array.isArray(events) && events.length ? events.length + ' published game rows; individual score accuracy is not tested here.' : 'Published game rows missing.'));
    } else {
      fact.workflowRun = /^\d+$/.test(String(data.workflowRun || '')) ? String(data.workflowRun) : null;
      fact.reportedOk = typeof data.ok === 'boolean' ? data.ok : null;
      fact.historyWarmupComplete = typeof data.historyWarmupComplete === 'boolean' ? data.historyWarmupComplete : null;
      fact.sourceTimestampStatus = data.sourceTimestampStatus === 'reported' ? 'reported' : data.sourceTimestampStatus === 'missing' ? 'missing' : null;
      const confirmed = data.ok === true && !unavailable;
      checks.push(check(result.id + ':ok', confirmed ? 'pass' : 'warning', confirmed ? 'Published status reports a validated refresh; see mirror age separately.' : 'Published refresh status did not confirm success; see the reported check time and published mirror separately.'));
    }
    return {fact, checks, data};
  }
  const checks = [], maxAge = result.kind === 'homepage' ? 90 * 60000 : C.MAX_AGE;
  fact.timestamps = {generatedAt: stamp(data.generatedAt, now, maxAge), sourceGeneratedAt: stamp(data.sourceGeneratedAt, now, maxAge)};
  for (const [name, value] of Object.entries(fact.timestamps)) {
    const status = value.status === 'fresh' ? 'pass' : ['future', 'invalid'].includes(value.status) || name === 'generatedAt' && value.status === 'missing' ? 'fail' : 'warning';
    checks.push(check(`${result.id}:${name}`, status, `${name}: ${value.status}${value.ageSeconds == null ? '' : ` (${value.ageSeconds} seconds old)`}.`));
  }
  const seasonYear = data.seasonYear ?? (object(data.season) ? data.season.year : data.season);
  const date = new Date(now), expected = date.getUTCFullYear() - (date.getUTCMonth() < 2 ? 1 : 0);
  fact.seasonYear = seasonYear;
  checks.push(check(`${result.id}:season`, Number(seasonYear) === expected ? 'pass' : 'fail', `Expected season ${expected}; source season ${short(seasonYear, 20)}.`));
  if (result.kind === 'homepage') {
    checks.push(check(`${result.id}:games`, Array.isArray(data.games) ? 'pass' : 'fail', Array.isArray(data.games) ? `${data.games.length} game rows received; individual game forecasts are outside this starter audit.` : 'Game rows are missing.'));
  } else {
    const rows = Array.isArray(data.teams) ? data.teams : [], keys = rows.map(teamKey), ids = rows.map(row => row?.teamId ?? row?.id).filter(id => id != null && id !== '').map(String);
    const valid = rows.length === 32 && new Set(keys).size === 32 && keys.every(key => NFL.has(key)) && new Set(ids).size === ids.length;
    fact.teamCount = rows.length;
    checks.push(check(`${result.id}:teams`, valid ? 'pass' : 'fail', valid ? '32 distinct NFL teams received.' : `Expected 32 distinct NFL teams with no conflicting identities; received ${rows.length} rows.`));
  }
  return {fact, checks, data};
}
function evaluateTeams(season, history, now) {
  if (!object(season) || !Array.isArray(season.teams)) return {checks: [check('team-consistency', 'unverified', 'Season team forecasts were unavailable for consistency checks.')], teams: []};
  const rows = Array.isArray(history?.teams) ? history.teams : [], byTeam = new Map(rows.filter(object).map(row => [teamKey(row), row]));
  const teams = [], checks = [];
  for (const team of season.teams) {
    if (!object(team)) { checks.push(check('team:invalid-row', 'fail', 'Season contains a non-object team row.')); continue; }
    const key = teamKey(team), comparison = byTeam.get(key), current = C.record(team.currentRecord);
    const baseWithheld = team.available === false || team.forecastAvailable === false, historicalWithheld = comparison?.forecastAvailable === false;
    let invalid = baseWithheld ? '' : C.validate(team, current);
    if (!baseWithheld && current && ((team.gamesPlayed != null && Number(team.gamesPlayed) !== current.games) || (team.remainingGames != null && Number(team.remainingGames) !== 17 - current.games))) invalid ||= 'Completed/remaining game counts contradict the current record.';
    if (comparison?.adjusted != null) invalid ||= historicalWithheld ? 'Historical source marks its forecast withheld but also supplies an adjustment.' : C.validate(comparison.adjusted, C.record(comparison.currentRecord));
    let view;
    try { view = C.view(team, comparison, season, history, now); }
    catch { invalid ||= 'The shared forecast guard could not evaluate this row.'; view = {available: false, reason: invalid}; }
    const withheld = historicalWithheld || baseWithheld || !view.available;
    const status = invalid ? 'fail' : withheld ? 'warning' : 'pass';
    const reason = invalid || (baseWithheld ? 'Season source explicitly withheld this forecast.' : !view.available ? view.reason : historicalWithheld ? 'Historical source withheld its adjustment; the base forecast passed the shared guard.' : 'Shared forecast consistency guard accepted this team.');
    teams.push({team: key, status, available: !!view.available && !baseWithheld, historicalAdjusted: !!view.historicalAdjusted, historicalWithheld, withheld, reason});
    checks.push(check(`team:${key}`, status, reason));
  }
  return {checks, teams};
}
function summarize(checks) {
  const counts = {pass: 0, warning: 0, fail: 0, unverified: 0};
  for (const entry of checks) counts[Object.hasOwn(counts, entry.status) ? entry.status : 'unverified']++;
  return {status: counts.fail ? 'fail' : counts.warning || counts.unverified || !checks.length ? 'warning' : 'pass', counts};
}
function runTests() {
  return TESTS.map(([runtime, file]) => {
    const started = Date.now(), result = spawnSync(runtime === 'node' ? process.execPath : runtime, [file], {cwd: ROOT, encoding: 'utf8', timeout: 30000, maxBuffer: 256 * 1024, env: {...process.env, PYTHONDONTWRITEBYTECODE: '1'}});
    return check(file, result.status === 0 && !result.error ? 'pass' : 'fail', result.error ? short(result.error.message) : `Exit ${result.status}${result.signal ? ` (${result.signal})` : ''}.`, {command: `${runtime} ${file}`, durationMs: Date.now() - started, output: short((result.stdout || '') + (result.stderr || ''))});
  });
}
const md = value => short(value, 400).replace(/[\r\n]+/g, ' ').replace(/[&<>|\[\]`*_\\]/g, char => `&#${char.charCodeAt(0)};`);
function reportMarkdown(report) {
  const lines = ['# Gridiron Pulse improvement audit', '', `**Result: ${report.summary.status.toUpperCase()}** — ${report.generatedAt}`, '', `Source commit: ${report.sourceCommit || 'unverified'}. Mode: ${report.mode}.`, '', 'Scope: existing offline regressions, public response evidence, and the shared team forecast guard. Browser usability, analytical accuracy, and new-feature research need separate work.', '', '| Check | Result | Evidence |', '| --- | --- | --- |'];
  for (const entry of report.checks) lines.push(`| ${md(entry.id)} | ${md(entry.status)} | ${md(entry.detail)} |`);
  lines.push('', '## Public requests', '', '| Source | Result | HTTP |', '| --- | --- | --- |');
  for (const fact of report.network) lines.push(`| ${md(fact.url)} | ${md(fact.status)} | ${fact.httpStatus || 'Unverified'} |`);
  lines.push('', 'Unreachable sources describe what this run could not verify; they do not establish that the entire website is down. Model and underlying-source timestamps are reported separately. Offline mode leaves every remote source unverified.', '', '## Suggested follow-ups', '');
  const priorities = [...report.checks].sort((a, b) => (a.status === 'fail' ? 0 : 1) - (b.status === 'fail' ? 0 : 1)).filter(item => item.status !== 'pass').slice(0, 3);
  lines.push(...(priorities.length ? priorities.map(item => `- Review ${md(item.id)}: ${md(item.detail)}`) : ['- No failure was found within this limited audit. Use a separate reviewed task for the next feature or usability change.']));
  return lines.join('\n') + '\n';
}
async function audit({offline = false, fetchImpl = fetch} = {}) {
  const now = Date.now(), checks = runTests(), results = new Array(ENDPOINTS.length);
  if (offline) for (const [i, spec] of ENDPOINTS.entries()) results[i] = {...spec, status: 'unverified', error: 'Offline mode: remote source was not fetched or verified.'};
  else {
    let index = 0;
    await Promise.all(Array.from({length: 3}, async () => { while (index < ENDPOINTS.length) { const i = index++; results[i] = await fetchEndpoint(ENDPOINTS[i], {fetchImpl}); } }));
  }
  const assessed = results.map(result => assessEndpoint(result, now));
  checks.push(...assessed.flatMap(result => result.checks));
  const teams = evaluateTeams(assessed.find(item => item.fact.id === 'season')?.data, assessed.find(item => item.fact.id === 'history')?.data, now);
  checks.push(...teams.checks);
  const revision = spawnSync('git', ['rev-parse', 'HEAD'], {cwd: ROOT, encoding: 'utf8', timeout: 5000});
  return {schemaVersion: 1, generatedAt: new Date(now).toISOString(), sourceCommit: revision.status === 0 ? revision.stdout.trim() : null, mode: offline ? 'offline' : 'online', summary: summarize(checks), checks, network: assessed.map(item => ({...item.fact, validationStatus: summarize(item.checks).status})), teamConsistency: teams.teams};
}
function appendSummary(markdown) {
  const target = process.env.GITHUB_STEP_SUMMARY, temp = process.env.RUNNER_TEMP;
  if (!target) return;
  if (process.env.GITHUB_ACTIONS !== 'true' || !temp || !path.isAbsolute(target)) throw new Error('Summary path requires a GitHub runner temporary directory.');
  const file = path.resolve(target), root = fs.realpathSync(temp);
  if (!fs.realpathSync(path.dirname(file)).startsWith(root + path.sep) && fs.realpathSync(path.dirname(file)) !== root) throw new Error('Summary path is outside the runner temporary directory.');
  if (!fs.lstatSync(file).isFile() || fs.lstatSync(file).isSymbolicLink()) throw new Error('Summary path must be an existing regular file.');
  const fd = fs.openSync(file, fs.constants.O_APPEND | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW);
  try { fs.writeFileSync(fd, markdown); } finally { fs.closeSync(fd); }
}
async function main(args) {
  let offline = false, output = 'improvement-report';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--offline') offline = true;
    else if (args[i] === '--output-dir' && args[i + 1] && !args[i + 1].startsWith('--')) output = args[++i];
    else throw new Error('Usage: node scripts/improvement_audit.cjs [--offline] [--output-dir DIRECTORY]');
  }
  const report = await audit({offline}), markdown = reportMarkdown(report), directory = path.resolve(output);
  fs.mkdirSync(directory, {recursive: true});
  for (const [name, content] of [['audit-report.json', JSON.stringify(report, null, 2) + '\n'], ['audit-report.md', markdown]]) {
    const fd = fs.openSync(path.join(directory, name), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, 0o644);
    try { fs.writeFileSync(fd, content); } finally { fs.closeSync(fd); }
  }
  appendSummary(markdown);
  console.log(JSON.stringify({status: report.summary.status, counts: report.summary.counts, mode: report.mode, outputDirectory: directory}));
  process.exitCode = report.summary.status === 'fail' ? 1 : 0;
}
module.exports = {ENDPOINTS, stamp, unwrap, fetchEndpoint, assessEndpoint, evaluateTeams, summarize, reportMarkdown, audit};
if (require.main === module) main(process.argv.slice(2)).catch(error => { console.error('Improvement audit failed:', short(error.message)); process.exitCode = 1; });
