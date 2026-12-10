'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const A = require('./cloudflare_improvement_review.cjs');
const {ENDPOINTS} = require('./improvement_audit.cjs');
const NOW = Date.parse('2026-12-07T15:00:00Z'), SHA = 'a'.repeat(40);
const ENV = {CLOUDFLARE_ACCOUNT_ID: 'b'.repeat(32), CLOUDFLARE_AI_API_TOKEN: 'secret-test-token_' + 'c'.repeat(24), CLOUDFLARE_WORKERS_PLAN: 'free'};
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-cf-test-')), reportDir = path.join(root, 'reports');
  fs.mkdirSync(path.join(root, '.github/gridiron-improver'), {recursive: true}); fs.mkdirSync(reportDir);
  fs.writeFileSync(path.join(root, '.github/gridiron-improver/review.md'), 'Recommend one evidence-backed improvement.');
  fs.writeFileSync(path.join(root, '.github/gridiron-improver/brief.md'), 'Preserve the wide chart and transparent sidebar.');
  const audit = {schemaVersion: 1, generatedAt: new Date(NOW - 60000).toISOString(), sourceCommit: SHA, mode: 'online',
    summary: {status: 'warning', counts: {pass: 1, warning: 1, fail: 0, unverified: 0}},
    checks: [{id: 'test', status: 'pass', output: 'UNNECESSARY TEST OUTPUT'}, {id: 'source', status: 'warning', detail: 'Underlying source timestamp is missing.'}],
    network: [{id: 'homepage', url: 'https://kscot101.github.io/Gridiron-Pulse/', status: 'ok', validationStatus: 'warning'}]};
  fs.writeFileSync(path.join(reportDir, 'audit-report.json'), JSON.stringify(audit));
  return {root, reportDir, audit, clean: () => fs.rmSync(root, {recursive: true, force: true})};
}
const success = (text = 'Investigate the missing underlying source timestamp before adding new analysis.') => new Response(JSON.stringify({success: true, result: {choices: [{finish_reason: 'stop', message: {content: text}}], usage: {prompt_tokens: 600, completion_tokens: 100, total_tokens: 700}}}), {status: 200});

test('missing, invalid or unconfirmed configuration makes zero calls', async () => {
  for (const env of [{}, {...ENV, CLOUDFLARE_WORKERS_PLAN: 'paid'}, {...ENV, CLOUDFLARE_WORKERS_PLAN: 'FREE'}, {...ENV, CLOUDFLARE_ACCOUNT_ID: '../bad'}, {...ENV, CLOUDFLARE_AI_API_TOKEN: 'bad\nheader'}]) {
    let calls = 0;
    const result = await A.review({env, now: NOW, fetchImpl: async () => { calls++; return success(); }});
    assert.equal(calls, 0); assert.equal(result.generated, false); assert.equal(result.status, 'setup-required');
  }
});
test('prepare-only is useful without credentials and cannot call AI', async () => {
  const f = fixture();
  try {
    const result = await A.review({...f, env: {}, now: NOW, prepareOnly: true, fetchImpl: async () => { throw new Error('must not call'); }});
    assert.equal(result.status, 'prepared'); assert.equal(result.requestCount, 0); assert.equal(result.generated, false);
    assert.ok(result.inputBytes <= A.MAX_INPUT_BYTES);
  } finally { f.clean(); }
});
test('single request has fixed model, limits, no redirects, tools, gateway or thinking', async () => {
  const f = fixture(); let calls = 0;
  try {
    const result = await A.review({...f, env: ENV, now: NOW, fetchImpl: async (url, options) => {
      calls++;
      assert.equal(url, 'https://api.cloudflare.com/client/v4/accounts/' + ENV.CLOUDFLARE_ACCOUNT_ID + '/ai/run/' + A.MODEL);
      assert.equal(options.method, 'POST'); assert.equal(options.redirect, 'error'); assert.equal(options.credentials, 'omit');
      assert.equal(options.headers.Authorization, 'Bearer ' + ENV.CLOUDFLARE_AI_API_TOKEN);
      const body = JSON.parse(options.body);
      assert.equal(body.max_completion_tokens, 2000); assert.equal(body.stream, false);
      assert.deepEqual(body.chat_template_kwargs, {enable_thinking: false});
      assert.equal(body.tools, undefined); assert.equal(body.gateway, undefined);
      assert.ok(Buffer.byteLength(JSON.stringify(body.messages)) <= A.MAX_INPUT_BYTES);
      assert.ok(!options.body.includes('UNNECESSARY TEST OUTPUT'));
      assert.ok(options.body.includes('Underlying source timestamp is missing.'));
      return success();
    }});
    assert.equal(calls, 1); assert.equal(result.generated, true); assert.equal(result.requestCount, 1);
    assert.deepEqual(result.usage, {prompt_tokens: 600, completion_tokens: 100, total_tokens: 700});
  } finally { f.clean(); }
});
test('free-quota and transient rate limits stop after one request', async () => {
  for (const code of [3036, 3040]) {
    const f = fixture(); let calls = 0;
    try {
      const result = await A.review({...f, env: ENV, now: NOW, fetchImpl: async () => { calls++; return new Response(JSON.stringify({success: false, errors: [{code, message: ENV.CLOUDFLARE_AI_API_TOKEN}]}), {status: 429}); }});
      assert.equal(calls, 1); assert.equal(result.status, 'unavailable'); assert.equal(result.generated, false);
      assert.ok(!JSON.stringify(result).includes(ENV.CLOUDFLARE_AI_API_TOKEN)); assert.match(result.reason, /No retry or paid fallback/);
    } finally { f.clean(); }
  }
});
test('authentication, paid-model, deprecated model and server errors have no fallback', async () => {
  for (const [status, code] of [[401, 10000], [403, 5035], [410, 5028], [500, 5000]]) {
    const f = fixture(); let calls = 0;
    try {
      const result = await A.review({...f, env: ENV, now: NOW, fetchImpl: async () => { calls++; return new Response(JSON.stringify({success: false, errors: [{code, message: 'private:' + ENV.CLOUDFLARE_AI_API_TOKEN}]}), {status}); }});
      assert.equal(calls, 1); assert.equal(result.status, 'failed'); assert.equal(result.exitCode, 1);
      assert.ok(!JSON.stringify(result).includes(ENV.CLOUDFLARE_AI_API_TOKEN));
    } finally { f.clean(); }
  }
});
test('malformed and oversized API bodies fail without retry or leaked errors', async () => {
  for (const body of ['not-json', 'x'.repeat(A.MAX_RESPONSE_BYTES + 1)]) {
    const f = fixture(); let calls = 0;
    try {
      const result = await A.review({...f, env: ENV, now: NOW, fetchImpl: async () => { calls++; return new Response(body); }});
      assert.equal(calls, 1); assert.equal(result.status, 'failed'); assert.equal(result.generated, false);
    } finally { f.clean(); }
  }
});
test('refusal, truncation and reasoning-only responses are not completed reports', () => {
  for (const choice of [
    {finish_reason: 'length', message: {content: 'A long enough but truncated proposal for the website.'}},
    {finish_reason: 'stop', message: {content: '', reasoning_content: 'private reasoning'}},
    {finish_reason: 'stop', message: {content: '<think>some hidden analysis</think>'}},
    {finish_reason: 'stop', message: {content: 'A long enough answer here.', refusal: 'refused'}},
    {finish_reason: 'tool_calls', message: {content: 'A long enough answer here.', tool_calls: [{}]}},
  ]) assert.throws(() => A.completion({choices: [choice]}));
  assert.equal(A.completion({result: {response: 'A supported recommendation from the legacy response field.'}}).text, 'A supported recommendation from the legacy response field.');
});
test('stale, future, inconsistent and wrong-commit evidence is rejected before inference', async () => {
  for (const mutate of [
    a => { a.generatedAt = new Date(NOW - 3 * 3600000).toISOString(); },
    a => { a.generatedAt = new Date(NOW + 600000).toISOString(); },
    a => { a.summary.counts.warning = 0; },
    a => { a.sourceCommit = 'not-a-commit'; },
  ]) {
    const f = fixture(); let calls = 0;
    try {
      mutate(f.audit); fs.writeFileSync(path.join(f.reportDir, 'audit-report.json'), JSON.stringify(f.audit));
      const result = await A.review({...f, env: ENV, now: NOW, fetchImpl: async () => { calls++; return success(); }});
      assert.equal(calls, 0); assert.equal(result.status, 'failed');
    } finally { f.clean(); }
  }
  const f = fixture();
  try { assert.throws(() => A.buildMessages({...f, env: {...ENV, GITHUB_SHA: 'd'.repeat(40)}, now: NOW})); }
  finally { f.clean(); }
});
test('reference notes keep checked date and cannot pretend live research occurred', () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.root, '.github/gridiron-improver/sources.json'), JSON.stringify([{title: 'nflverse schedule', url: 'https://nflreadr.nflverse.com/articles/nflverse_data_schedule.html', checkedAt: '2026-12-07', summary: 'Dataset update timing varies.'}]));
    const result = A.buildMessages({...f, now: NOW, env: ENV});
    assert.equal(result.referenceCount, 1); assert.match(result.messages[1].content, /not fetched during this run/);
    assert.match(result.messages[1].content, /2026-12-07/);
  } finally { f.clean(); }
});
test('all approved sources and distinct freshness clocks survive bounded review preparation', () => {
  const f = fixture();
  try {
    const retrievedAt = new Date(NOW).toISOString(), old = new Date(NOW - 4 * 3600000).toISOString();
    f.audit.network = ENDPOINTS.map(spec => ({...spec, fetchedAt: retrievedAt, status: 'ok', validationStatus: 'warning',
      timestamps: spec.id === 'homepage-scoreboard' ? {fetchedAt: {value: old, status: 'stale', ageSeconds: 14400}} :
        spec.id === 'homepage-refresh-status' ? {checkedAt: {value: old, status: 'stale', ageSeconds: 14400}} :
        {generatedAt: {value: old, status: 'stale', ageSeconds: 14400}, sourceGeneratedAt: {value: null, status: 'missing', ageSeconds: null}},
      ...(spec.id === 'homepage-refresh-status' ? {workflowRun: '456', reportedOk: false, historyWarmupComplete: false, sourceTimestampStatus: 'missing'} : {})})).reverse();
    // Unrecognized rows and duplicates cannot displace approved forecast feeds.
    f.audit.network.unshift(...Array.from({length: 20}, (_, i) => ({id: 'unknown-' + i, url: 'https://example.com/', status: 'ok'})), {...f.audit.network[0]});
    fs.writeFileSync(path.join(f.reportDir, 'audit-report.json'), JSON.stringify(f.audit));
    const result = A.buildMessages({...f, now: NOW, env: ENV});
    const audit = JSON.parse(result.messages[1].content).audit;
    assert.deepEqual(audit.publicEvidence.map(item => item.id), ENDPOINTS.map(item => item.id));
    assert.equal(audit.publicEvidenceOmitted, 21);
    const scoreboard = audit.publicEvidence.find(item => item.id === 'homepage-scoreboard');
    assert.equal(scoreboard.retrievedAt, retrievedAt);
    assert.deepEqual(scoreboard.timestamps.fetchedAt, {value: old, status: 'stale', ageSeconds: 14400});
    const refresh = audit.publicEvidence.find(item => item.id === 'homepage-refresh-status');
    assert.equal(refresh.timestamps.checkedAt.value, old);
    assert.equal(refresh.reportedOk, false);
    assert.equal(refresh.workflowRun, '456');
    assert.equal(refresh.historyWarmupComplete, false);
    assert.equal(refresh.sourceTimestampStatus, 'missing');
    assert.equal(audit.publicEvidence.find(item => item.id === 'season').timestamps.sourceGeneratedAt.status, 'missing');
    assert.equal(audit.publicEvidence.find(item => item.id === 'history').timestamps.generatedAt.status, 'stale');
    assert.ok(result.inputBytes <= A.MAX_INPUT_BYTES);
    assert.match(audit.scope, /not when its underlying data changed/);
  } finally { f.clean(); }
});
test('oversized instructions cannot bypass the bounded input budget', async () => {
  const f = fixture(); let calls = 0;
  try {
    fs.writeFileSync(path.join(f.root, '.github/gridiron-improver/review.md'), 'x'.repeat(8000));
    const result = await A.review({...f, now: NOW, env: ENV, fetchImpl: async () => { calls++; return success(); }});
    assert.equal(result.status, 'failed'); assert.equal(calls, 0);
  } finally { f.clean(); }
});

test('large independent reports yield prompt space to every audit source and finding', () => {
  const f = fixture();
  try {
    f.audit.checks = Array.from({length: 13}, (_, i) => ({id: 'finding-' + i, status: 'warning', detail: 'Detailed observed warning. '.repeat(10)}));
    f.audit.summary.counts = {pass: 0, warning: 13, fail: 0, unverified: 0};
    f.audit.network = ENDPOINTS.map(spec => ({...spec, fetchedAt: new Date(NOW).toISOString(), status: 'ok', validationStatus: 'warning',
      timestamps: Object.fromEntries(['generatedAt', 'sourceGeneratedAt', 'fetchedAt', 'checkedAt'].map(key => [key, {value: new Date(NOW - 3600000).toISOString(), status: 'stale', ageSeconds: 3600}]))}));
    fs.writeFileSync(path.join(f.reportDir, 'audit-report.json'), JSON.stringify(f.audit));
    const envelope = {schemaVersion: 1, generatedAt: new Date(NOW).toISOString(), sourceCommit: SHA};
    fs.writeFileSync(path.join(f.reportDir, 'analytics-summary.json'), JSON.stringify({...envelope, limits: 'x'.repeat(2700)}));
    fs.writeFileSync(path.join(f.reportDir, 'research-summary.json'), JSON.stringify({...envelope, limits: 'x'.repeat(2300)}));
    fs.copyFileSync(path.resolve(__dirname, '../.github/gridiron-improver/review.md'), path.join(f.root, '.github/gridiron-improver/review.md'));
    fs.writeFileSync(path.join(f.root, '.github/gridiron-improver/brief.md'), 'Owner requirements. '.repeat(160));
    fs.writeFileSync(path.join(f.root, '.github/gridiron-improver/sources.json'), JSON.stringify(Array.from({length: 3}, (_, i) => ({title: 'Reference ' + i, url: 'https://nflreadr.nflverse.com/', checkedAt: '2026-12-07', summary: 'x'.repeat(500)}))));
    const input = A.buildMessages({...f, now: NOW, env: ENV}), context = JSON.parse(input.messages[1].content);
    assert.ok(input.inputBytes <= A.MAX_INPUT_BYTES);
    assert.equal(context.audit.findings.length, 12); assert.equal(context.audit.findingsOmitted, 1);
    assert.equal(context.audit.publicEvidence.length, ENDPOINTS.length);
    assert.equal(context.independentEvidence.sourceMetadata.status, 'omitted-from-prompt');
    assert.match(context.independentEvidence.sourceMetadata.reason, /Do not infer/);
  } finally { f.clean(); }
});
test('credentials are removed from model output, reports and status metadata', async () => {
  const f = fixture();
  try {
    const result = await A.review({...f, now: NOW, env: ENV, fetchImpl: async () => success('A recommendation containing ' + ENV.CLOUDFLARE_AI_API_TOKEN + ' and ' + ENV.CLOUDFLARE_ACCOUNT_ID)});
    A.writeReports(result, f.reportDir, ENV);
    for (const name of ['ai-review.md', 'ai-review-status.json']) {
      const text = fs.readFileSync(path.join(f.reportDir, name), 'utf8');
      assert.ok(!text.includes(ENV.CLOUDFLARE_AI_API_TOKEN)); assert.ok(!text.includes(ENV.CLOUDFLARE_ACCOUNT_ID));
    }
    assert.match(fs.readFileSync(path.join(f.reportDir, 'ai-review.md'), 'utf8'), /\[REDACTED\]/);
  } finally { f.clean(); }
});
test('untrusted network errors never get copied into output', async () => {
  const f = fixture(); let calls = 0;
  try {
    const result = await A.review({...f, now: NOW, env: ENV, fetchImpl: async () => { calls++; throw new Error(ENV.CLOUDFLARE_AI_API_TOKEN); }});
    assert.equal(calls, 1); assert.ok(!JSON.stringify(result).includes(ENV.CLOUDFLARE_AI_API_TOKEN));
    assert.equal(result.status, 'failed');
  } finally { f.clean(); }
});
