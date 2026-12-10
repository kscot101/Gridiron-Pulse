'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const R = require('./improvement_research.cjs');
const NOW = Date.parse('2026-12-10T14:00:00Z');
const COMMIT = 'a'.repeat(40);
const STAMP = '2026-12-10T12:00:00Z';
const source = id => R.SOURCES.find(item => item.id === id);
const asset = (name, extra = {}) => ({name, size: 12345, state: 'uploaded', updated_at: STAMP, ...extra});
function release(spec, extra = {}) {
  return {id: 123456, tag_name: spec.id, draft: false, prerelease: false, updated_at: STAMP,
    assets: R.expectedAssets(spec, 2026).map(name => asset(name)), ...extra};
}
const response = (payload, options = {}) => new Response(typeof payload === 'string' ? payload : JSON.stringify(payload),
  {headers: {'content-type': 'application/json'}, ...options});
const observe = (payload, options = {}) => R.observeSource(source('stats_player'), {now: NOW, fetchImpl: async () => response(payload), ...options});
const goodFetch = async url => response(release(R.SOURCES.find(item => item.metadataUrl === url)));

test('season comes from the trusted UTC clock and NGS files are explicitly all-season', () => {
  assert.equal(R.expectedSeason(NOW), 2026);
  assert.equal(R.expectedSeason(Date.parse('2027-02-28T23:59:59Z')), 2026);
  assert.equal(R.expectedSeason(Date.parse('2027-03-01T00:00:00Z')), 2027);
  assert.throws(() => R.expectedSeason(NaN), /clock/);
  assert.deepEqual(R.expectedAssets(source('stats_player'), 2026), ['stats_player_week_2026.csv']);
  assert.deepEqual(R.expectedAssets(source('pbp'), 2026), ['play_by_play_2026.csv']);
  assert.deepEqual(R.expectedAssets(source('nextgen_stats'), 2026), ['ngs_passing.csv.gz', 'ngs_receiving.csv.gz', 'ngs_rushing.csv.gz']);
  assert.equal(source('nextgen_stats').assetScope, 'all-seasons');
});

test('only fixed metadata URLs can be requested, without credentials, redirects, retries or asset downloads', async () => {
  const calls = [];
  const report = await R.research({now: NOW, env: {GITHUB_SHA: COMMIT, GITHUB_TOKEN: 'must-not-be-sent'}, fetchImpl: async (url, options) => {
    calls.push(url);
    assert.equal(options.method, 'GET');
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.equal(Object.keys(options.headers).some(key => /authorization|cookie/i.test(key)), false);
    assert.equal(options.headers['X-GitHub-Api-Version'], '2022-11-28');
    assert.ok(options.signal instanceof AbortSignal);
    return goodFetch(url);
  }});
  assert.deepEqual(calls.sort(), R.SOURCES.map(item => item.metadataUrl).sort());
  assert.deepEqual(report.counts, {observed: 3, unverified: 0});
  assert.equal(report.datasetsDownloaded, 0);
  assert.equal(report.sourceCommit, COMMIT);
  let called = false;
  await assert.rejects(R.observeSource({...source('pbp'), metadataUrl: 'https://example.invalid/run'}, {fetchImpl: async () => { called = true; }}), /not approved/);
  assert.equal(called, false);
  assert.ok(Object.isFrozen(R.SOURCES) && R.SOURCES.every(Object.isFrozen));
  await assert.rejects(R.observeSource(source('pbp'), {maxBytes: R.LIMITS.maxBytes + 1}), /bounds/);
});

test('current-season selection excludes arbitrary names, foreign URLs and source prose', async () => {
  const evil = 'REMOTE_INSTRUCTION_SENTINEL';
  const payload = release(source('stats_player'), {
    name: evil, body: evil, author: {login: evil}, html_url: 'https://example.invalid/' + evil,
    assets: [asset('stats_player_week_2025.csv'), asset('stats_player_week_2027.csv'), asset(evil + '.csv'),
      asset('stats_player_week_2026.csv', {browser_download_url: 'https://example.invalid/' + evil, label: evil})],
  });
  const result = await observe(payload);
  assert.equal(result.status, 'observed');
  assert.deepEqual(result.assets, [{name: 'stats_player_week_2026.csv', size: 12345, updatedAt: '2026-12-10T12:00:00.000Z'}]);
  assert.equal(JSON.stringify(result).includes(evil), false);
  assert.equal(JSON.stringify(result).includes('example.invalid'), false);
  const oldOnly = await observe(release(source('stats_player'), {assets: [asset('stats_player_week_2025.csv')]}));
  assert.equal(oldOnly.status, 'unverified');
  assert.equal(oldOnly.reason, 'expected_assets_missing');
});

test('release identity, array bounds, duplicates, sizes and timestamps are validated', async () => {
  const invalid = [
    [], release(source('pbp')), release(source('stats_player'), {id: true}),
    release(source('stats_player'), {draft: true}), release(source('stats_player'), {prerelease: true}),
    release(source('stats_player'), {assets: {}}),
    release(source('stats_player'), {assets: Array.from({length: R.LIMITS.maxAssets + 1}, () => null)}),
    release(source('stats_player'), {assets: [asset('stats_player_week_2026.csv'), asset('stats_player_week_2026.csv')]}),
    release(source('stats_player'), {assets: [asset('stats_player_week_2026.csv', {size: -1})]}),
    release(source('stats_player'), {assets: [asset('stats_player_week_2026.csv', {size: Number.MAX_SAFE_INTEGER + 1})]}),
    release(source('stats_player'), {assets: [asset('stats_player_week_2026.csv', {state: 'new'})]}),
    release(source('stats_player'), {assets: [asset('stats_player_week_2026.csv', {updated_at: '2026-02-30T12:00:00Z'})]}),
    release(source('stats_player'), {updated_at: '2026-12-11T12:00:00Z'}),
    release(source('stats_player'), {updated_at: '2026-12-10T12:00:00'}),
  ];
  for (const payload of invalid) {
    const result = await observe(payload);
    assert.equal(result.status, 'unverified');
    assert.equal(result.reason, 'invalid_metadata');
    assert.deepEqual(result.assets, []);
  }
});

test('optional release timestamp is not invented and partial NGS asset availability remains explicit', async () => {
  const spec = source('nextgen_stats'), payload = release(spec, {assets: [asset('ngs_passing.csv.gz')]});
  delete payload.updated_at;
  const result = await R.observeSource(spec, {now: NOW, fetchImpl: async () => response(payload)});
  assert.equal(result.status, 'observed');
  assert.equal(result.releaseUpdatedAt, null);
  assert.deepEqual(result.missingExpectedAssets, ['ngs_receiving.csv.gz', 'ngs_rushing.csv.gz']);
  assert.equal(result.assetScope, 'all-seasons');
});

test('NGS selects the published compressed aggregate assets, not archived or uncompressed lookalikes', async () => {
  const spec = source('nextgen_stats');
  const other = [asset('ngs_2016_passing.csv.gz'), asset('ngs_2026_passing.csv.gz'), asset('ngs_passing.csv'), asset('ngs_passing.parquet')];
  const missing = await R.observeSource(spec, {now: NOW, fetchImpl: async () => response(release(spec, {assets: other}))});
  assert.equal(missing.status, 'unverified');
  assert.equal(missing.reason, 'expected_assets_missing');
  const payload = release(spec); payload.assets.push(...other);
  const observed = await R.observeSource(spec, {now: NOW, fetchImpl: async () => response(payload)});
  assert.equal(observed.status, 'observed');
  assert.deepEqual(observed.assets.map(item => item.name), ['ngs_passing.csv.gz', 'ngs_receiving.csv.gz', 'ngs_rushing.csv.gz']);
  assert.equal(observed.assetScope, 'all-seasons');
});

test('HTTP and transport failures are nonfatal unverified results with no retry or leaked error text', async () => {
  for (const status of [301, 403, 404, 429, 503]) {
    let calls = 0;
    const result = await observe(null, {fetchImpl: async () => { calls++; return response({message: 'SECRET_SENTINEL'}, {status}); }});
    assert.equal(calls, 1);
    assert.equal(result.status, 'unverified');
    assert.equal(result.reason, 'http_error');
    assert.equal(result.httpStatus, status);
    assert.equal(JSON.stringify(result).includes('SECRET_SENTINEL'), false);
  }
  const result = await observe(null, {fetchImpl: async () => { throw new Error('SECRET_SENTINEL'); }});
  assert.equal(result.reason, 'request_failed');
  assert.equal(JSON.stringify(result).includes('SECRET_SENTINEL'), false);
  const redirected = await observe(null, {fetchImpl: async () => ({redirected: true, url: 'https://example.invalid', body: new ReadableStream()})});
  assert.equal(redirected.reason, 'redirect_rejected');
});

test('content type, JSON and byte limits are enforced before metadata is accepted', async () => {
  assert.equal((await observe('not JSON')).reason, 'invalid_json');
  assert.equal((await observe(null, {fetchImpl: async () => new Response('<html>not JSON</html>')})).reason, 'invalid_json');
  assert.equal((await observe(null, {fetchImpl: async () => new Response(null, {status: 204})})).reason, 'http_error');
  assert.equal((await observe(null, {fetchImpl: async () => new Response(null, {headers: {'content-type': 'application/json'}})})).reason, 'invalid_json');
  assert.equal((await observe(null, {fetchImpl: async () => response('x', {headers: {'content-type': 'application/json', 'content-length': '9999'}}), maxBytes: 100})).reason, 'too_large');
  assert.equal((await observe('x'.repeat(101), {maxBytes: 100})).reason, 'too_large');
  let cancelled = false;
  const stream = new ReadableStream({start(controller) { controller.enqueue(new Uint8Array(101)); }, cancel() { cancelled = true; }});
  const streamed = await observe(null, {fetchImpl: async () => new Response(stream, {headers: {'content-type': 'application/json'}}), maxBytes: 100});
  assert.equal(streamed.reason, 'too_large');
  assert.equal(cancelled, true);
  const invalidUtf8 = await observe(null, {fetchImpl: async () => new Response(Uint8Array.from([0xff]), {headers: {'content-type': 'application/json'}})});
  assert.equal(invalidUtf8.reason, 'invalid_json');
});

test('the deadline bounds a hanging fetch and a hanging response body', async () => {
  let requestSignal, bodyCancelled = false;
  const hangingFetch = await observe(null, {timeoutMs: 20, fetchImpl: (url, options) => { requestSignal = options.signal; return new Promise(() => {}); }});
  assert.equal(hangingFetch.reason, 'timeout');
  assert.equal(requestSignal.aborted, true);
  const stream = new ReadableStream({cancel() { bodyCancelled = true; }});
  const hangingBody = await observe(null, {timeoutMs: 20, fetchImpl: async () => new Response(stream, {headers: {'content-type': 'application/json'}})});
  assert.equal(hangingBody.reason, 'timeout');
  assert.equal(bodyCancelled, true);
});

test('observations never assert a change, even when metadata digests differ', async () => {
  const first = await R.research({now: NOW, env: {GITHUB_SHA: COMMIT}, fetchImpl: goodFetch});
  const second = await R.research({now: NOW, env: {GITHUB_SHA: COMMIT}, fetchImpl: async url => {
    const spec = R.SOURCES.find(item => item.metadataUrl === url), payload = release(spec);
    payload.assets.reverse(); payload.body = 'DO_NOT_SEND_SOURCE_PROSE';
    return response(payload);
  }});
  assert.deepEqual(first.sources.map(item => item.metadataDigest), second.sources.map(item => item.metadataDigest));
  assert.equal(second.comparison, 'not_performed');
  const payload = release(source('stats_player')); payload.assets[0].size++;
  assert.notEqual((await observe(payload)).metadataDigest, first.sources[0].metadataDigest);
  assert.equal(R.compactSummary(second).comparison, 'not_performed');
  assert.match(R.reportMarkdown(second), /no source-change claim is made/);
  assert.equal(JSON.stringify(second).includes('DO_NOT_SEND_SOURCE_PROSE'), false);
});

test('the worst-case selected metadata summary stays below 2500 bytes without source prose', async () => {
  const report = await R.research({now: NOW, env: {GITHUB_SHA: COMMIT}, fetchImpl: async url => {
    const spec = R.SOURCES.find(item => item.metadataUrl === url), payload = release(spec);
    for (const item of payload.assets) item.size = Number.MAX_SAFE_INTEGER;
    return response(payload);
  }});
  const summary = R.compactSummary(report), encoded = JSON.stringify(summary) + '\n';
  assert.ok(Buffer.byteLength(encoded) < 2500);
  assert.equal(summary.schemaVersion, 1);
  assert.equal(summary.generatedAt, '2026-12-10T14:00:00.000Z');
  assert.equal(summary.sources.length, 3);
  assert.ok(summary.sources.every(item => item.assets.length <= 3));
  assert.equal(encoded.includes('browser_download_url'), false);
  assert.equal(encoded.includes('documentation'), false);
  assert.equal(encoded.includes('detail'), false);
});

test('all-source failure still writes reviewable reports with unverified evidence', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gridiron-research-'));
  let calls = 0;
  try {
    const result = await R.main(['--output-dir', dir], {now: NOW, env: {GITHUB_SHA: COMMIT}, log: () => {},
      fetchImpl: async () => { calls++; throw new Error('secret'); }});
    assert.equal(calls, 3);
    assert.deepEqual(result.report.counts, {observed: 0, unverified: 3});
    assert.deepEqual(fs.readdirSync(dir).sort(), ['research-report.json', 'research-report.md', 'research-summary.json']);
    const summaryText = fs.readFileSync(path.join(dir, 'research-summary.json'), 'utf8');
    assert.ok(Buffer.byteLength(summaryText) < 2500);
    const summary = JSON.parse(summaryText);
    assert.equal(summary.sourceCommit, COMMIT);
    assert.ok(summary.sources.every(item => item.status === 'unverified' && item.assets.length === 0));
    const markdown = fs.readFileSync(path.join(dir, 'research-report.md'), 'utf8');
    assert.match(markdown, /No earlier observation was compared/);
    assert.match(markdown, /Attribute nflverse/);
    assert.match(markdown, /not live license verification/);
    assert.equal(markdown.includes('secret'), false);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
  await assert.rejects(R.main(['--url', 'https://example.invalid']), /Usage/);
  assert.match(R.sourceCommit({GITHUB_SHA: 'invalid'}), /^[a-f\d]{40}$/i);
});

test('report writes refuse a symlink output directory and symlink destination files', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gridiron-research-path-'));
  try {
    const destination = path.join(root, 'destination'), link = path.join(root, 'linked-output');
    fs.mkdirSync(destination);
    fs.symlinkSync(destination, link, 'dir');
    const report = await R.research({now: NOW, env: {GITHUB_SHA: COMMIT}, fetchImpl: goodFetch});
    assert.throws(() => R.writeReports(report, link), /not a symlink/);
    assert.deepEqual(fs.readdirSync(destination), []);
    const protectedFile = path.join(root, 'protected.txt');
    fs.writeFileSync(protectedFile, 'preserve this content');
    fs.symlinkSync(protectedFile, path.join(destination, 'research-report.json'));
    assert.throws(() => R.writeReports(report, destination));
    assert.equal(fs.readFileSync(protectedFile, 'utf8'), 'preserve this content');
  } finally { fs.rmSync(root, {recursive: true, force: true}); }
});

test('curated references retain reviewer compatibility and map to the fixed sources', () => {
  const references = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../.github/gridiron-improver/sources.json'), 'utf8'));
  assert.equal(references.length, 3);
  for (let i = 0; i < references.length; i++) {
    const item = references[i], fixed = R.SOURCES[i];
    for (const field of ['title', 'url', 'checkedAt', 'summary']) assert.equal(typeof item[field], 'string');
    assert.equal(item.url, fixed.documentation);
    assert.equal(item.metadata, fixed.metadataUrl);
    assert.equal(item.checkedAt, '2026-12-10');
    assert.ok(item.summary.length <= 500);
    assert.match(item.summary, /Curated documentation, not live data/);
    assert.match(item.license, /dataset-specific/);
    assert.ok(item.attribution.includes('nflverse'));
  }
});
