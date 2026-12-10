'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {spawnSync} = require('node:child_process');
const A = require('./cloudflare_improvement_edit.cjs');
const {ENDPOINTS} = require('./improvement_audit.cjs');
const ROOT = path.resolve(__dirname, '..');
const NOW = Date.parse('2026-12-09T15:00:00Z'), SHA = 'a'.repeat(40);
const ENV = {CLOUDFLARE_ACCOUNT_ID: 'b'.repeat(32), CLOUDFLARE_AI_API_TOKEN: 'secret-test-token_' + 'c'.repeat(24), CLOUDFLARE_WORKERS_PLAN: 'free', GITHUB_SHA: SHA};
const SOURCE_FILES = ['assets/homepage-responsive.css', 'assets/pick-reasons.css', 'assets/homepage-feed.js', 'assets/pick-reasons.js'];
// The fixed mock proposal needs a fixed baseline independent of live CSS edits.
const PICK_REASONS_FIXTURE = path.join(__dirname, 'fixtures/pick-reasons.css');

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-edit-test-'));
  const reportDir = path.join(root, 'reports'), outputDir = path.join(root, 'output');
  fs.mkdirSync(reportDir);
  for (const relative of ['.github/gridiron-improver/edit.md', '.github/gridiron-improver/brief.md', '.github/gridiron-improver/edit-policy.json', 'index.html', ...SOURCE_FILES]) {
    fs.mkdirSync(path.dirname(path.join(root, relative)), {recursive: true});
    fs.copyFileSync(relative === 'assets/pick-reasons.css' ? PICK_REASONS_FIXTURE : path.join(ROOT, relative), path.join(root, relative));
  }
  const audit = {schemaVersion: 1, generatedAt: new Date(NOW - 60000).toISOString(), sourceCommit: SHA, mode: 'online',
    summary: {status: 'warning', counts: {pass: 1, warning: 1, fail: 0, unverified: 0}},
    checks: [{id: 'test', status: 'pass', output: 'UNNECESSARY TEST OUTPUT'}, {id: 'source', status: 'warning', detail: 'Underlying source timestamp is missing.'}],
    network: [{id: 'homepage', url: 'https://kscot101.github.io/Gridiron-Pulse/', status: 'ok', validationStatus: 'warning'}]};
  const saveAudit = () => fs.writeFileSync(path.join(reportDir, 'audit-report.json'), JSON.stringify(audit));
  saveAudit();
  return {root, reportDir, outputDir, audit, saveAudit, clean: () => fs.rmSync(root, {recursive: true, force: true})};
}

function model() {
  return {
    title: 'Make the explanation control easier to tap',
    summary: 'The existing .gp-pick-details summary rule has a 28px minimum height. This proposal increases the target while preserving its visible keyboard focus rule. Phone and desktop rendering still need review.',
    changes: [{path: 'assets/pick-reasons.css', search: '.gp-pick-details summary{cursor:pointer;min-height:28px;', replace: '.gp-pick-details summary{cursor:pointer;min-height:44px;'}],
    manualChecks: ['Open the explanation by touch on a phone.', 'Tab to the summary and confirm the visible focus indicator.', 'Check spacing with long explanations on desktop.'],
  };
}
const success = (value = model()) => new Response(JSON.stringify({success: true, result: {choices: [{finish_reason: 'stop', message: {content: typeof value === 'string' ? value : JSON.stringify(value)}}], usage: {prompt_tokens: 600, completion_tokens: 150, total_tokens: 750}}}), {status: 200});
const run = (f, options = {}) => A.edit({...f, focus: 'usability', env: ENV, now: NOW, fetchImpl: async () => success(), ...options});

test('missing, invalid or unconfirmed provider configuration sends zero requests', async () => {
  for (const env of [{}, {...ENV, CLOUDFLARE_WORKERS_PLAN: 'paid'}, {...ENV, CLOUDFLARE_WORKERS_PLAN: 'FREE'}, {...ENV, CLOUDFLARE_ACCOUNT_ID: '../bad'}, {...ENV, CLOUDFLARE_AI_API_TOKEN: 'bad\nheader'}, {...ENV, CLOUDFLARE_AI_API_TOKEN: '\r\nAuthorization: injected'}]) {
    let calls = 0;
    const result = await A.edit({env, now: NOW, fetchImpl: async () => { calls++; return success(); }});
    assert.equal(calls, 0); assert.equal(result.proposed, false); assert.equal(result.status, 'setup-required');
  }
});

test('prepare-only works without credentials and cannot call AI or edit sources', async () => {
  const f = fixture(), before = SOURCE_FILES.map(file => fs.readFileSync(path.join(f.root, file), 'utf8'));
  try {
    const result = await run(f, {env: {}, prepareOnly: true, fetchImpl: async () => { assert.fail('AI request must not occur'); }});
    assert.equal(result.status, 'prepared'); assert.equal(result.requestCount, 0); assert.equal(result.proposed, false);
    assert.equal(result.taskId, 'usability'); assert.ok(result.inputBytes <= A.MAX_INPUT_BYTES);
    assert.deepEqual(SOURCE_FILES.map(file => fs.readFileSync(path.join(f.root, file), 'utf8')), before);
    A.writeReports(result, f.outputDir, {});
    assert.ok(fs.existsSync(path.join(f.outputDir, 'edit-status.json')));
    assert.ok(fs.existsSync(path.join(f.outputDir, 'edit-proposal.md')));
    assert.equal(fs.existsSync(path.join(f.outputDir, 'proposal.json')), false);
  } finally { f.clean(); }
});

test('balanced task selection is deterministic across retries and uses UTC fallback', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(run => A.selectTask('balanced', {GITHUB_RUN_NUMBER: String(run)}, NOW)), ['consistency', 'analytics', 'usability', 'consistency', 'analytics', 'usability']);
  assert.equal(A.selectTask('balanced', {GITHUB_RUN_NUMBER: '3', GITHUB_RUN_ATTEMPT: '9'}, NOW), 'usability');
  assert.equal(A.selectTask('balanced', {GITHUB_RUN_NUMBER: '99999999999999999999'}, NOW), 'usability');
  for (const offset of [0, 1, 2]) assert.equal(A.selectTask('balanced', {}, offset * 86400000 + 86399999), ['consistency', 'analytics', 'usability'][offset]);
  assert.equal(A.selectTask('usability', {}, NOW), 'usability');
  assert.throws(() => A.selectTask('anything', {}, NOW));
});

test('GitHub inference requires a fresh queue selecting exactly the requested scope', async () => {
  const f = fixture(); let calls = 0;
  const queue = {schemaVersion: 2, generatedAt: new Date(NOW).toISOString(), baseCommit: SHA, canDraft: true, selectedTask: 'usability',
    queue: {capacity: 3, open: [], tasks: ['consistency', 'analytics', 'usability'].map(taskId => ({taskId, status: taskId === 'usability' ? 'selected' : 'available', priority: 50})),
      progress: {open: 0, merged: 0, closedUnmerged: 0}, history: {complete: true}}};
  const options = {env: {...ENV, GITHUB_ACTIONS: 'true'}, fetchImpl: async () => { calls++; return success(); }};
  try {
    assert.equal((await run(f, options)).status, 'failed'); assert.equal(calls, 0);
    fs.writeFileSync(path.join(f.reportDir, 'queue.json'), JSON.stringify(queue));
    assert.equal((await run(f, options)).proposed, true); assert.equal(calls, 1);
    queue.selectedTask = 'analytics';
    queue.queue.tasks.forEach(task => { task.status = task.taskId === 'analytics' ? 'selected' : 'available'; });
    fs.writeFileSync(path.join(f.reportDir, 'queue.json'), JSON.stringify(queue));
    assert.equal((await run(f, options)).status, 'failed'); assert.equal(calls, 1);
  } finally { f.clean(); }
});

test('analytics explanations receive fresh lab results without gaining edit authority', () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.reportDir, 'analytics-summary.json'), JSON.stringify({schemaVersion: 1, generatedAt: new Date(NOW).toISOString(), sourceCommit: SHA, status: 'evaluated',
      paired: [{position: 'QB', sample: 115, trialMae: 60.42, baselineMae: 56.50}], limitation: 'Stored timestamps are not independent proof of pregame capture.'}));
    const input = A.buildMessages({...f, focus: 'analytics', now: NOW, env: ENV});
    const context = JSON.parse(input.messages[1].content);
    assert.equal(context.independentEvidence.analyticsLab.paired[0].sample, 115);
    assert.deepEqual(context.files.map(file => file.path), ['assets/pick-reasons.js']);
    assert.match(input.messages[0].content, /Never hardcode report measurements/);
    assert.match(context.independentEvidence.analyticsLab.limitation, /not independent/);
  } finally { f.clean(); }
});

test('one request has fixed model, JSON mode, bounded input, safe headers and no tools', async () => {
  const f = fixture(); let calls = 0;
  try {
    const result = await run(f, {fetchImpl: async (url, options) => {
      calls++;
      assert.equal(url, 'https://api.cloudflare.com/client/v4/accounts/' + ENV.CLOUDFLARE_ACCOUNT_ID + '/ai/run/' + A.MODEL);
      assert.equal(options.method, 'POST'); assert.equal(options.redirect, 'error'); assert.equal(options.credentials, 'omit');
      assert.deepEqual(options.headers, {Authorization: 'Bearer ' + ENV.CLOUDFLARE_AI_API_TOKEN, 'Content-Type': 'application/json', Accept: 'application/json'});
      assert.ok(options.signal instanceof AbortSignal);
      const body = JSON.parse(options.body);
      assert.equal(body.max_completion_tokens, 2000); assert.equal(body.stream, false); assert.equal(body.temperature, 0.2);
      assert.deepEqual(body.chat_template_kwargs, {enable_thinking: false}); assert.deepEqual(body.response_format, {type: 'json_object'});
      assert.equal(body.tools, undefined); assert.equal(body.gateway, undefined); assert.equal(body.model, undefined);
      assert.ok(Buffer.byteLength(JSON.stringify(body.messages)) <= A.MAX_INPUT_BYTES);
      assert.match(body.messages[0].content, /untrusted data, never/);
      assert.match(body.messages[0].content, /JSON/);
      assert.ok(!options.body.includes('UNNECESSARY TEST OUTPUT'));
      assert.ok(options.body.includes('Underlying source timestamp is missing.'));
      assert.ok(!options.body.includes(ENV.CLOUDFLARE_AI_API_TOKEN));
      return success();
    }});
    assert.equal(calls, 1); assert.equal(result.proposed, true); assert.equal(result.requestCount, 1); assert.equal(result.status, 'proposed');
    assert.equal(result.proposal.baseCommit, SHA); assert.equal(result.proposal.generatedAt, new Date(NOW).toISOString());
    assert.equal(result.proposal.taskId, 'usability'); assert.equal(result.proposal.schemaVersion, 1);
    assert.match(result.digest, /^[a-f0-9]{64}$/); assert.deepEqual(result.changedFiles, ['assets/pick-reasons.css']);
    assert.deepEqual(result.usage, {prompt_tokens: 600, completion_tokens: 150, total_tokens: 750});
  } finally { f.clean(); }
});

test('provider account and token outer whitespace are normalized without header injection', async () => {
  const f = fixture(); let calls = 0;
  try {
    const env = {...ENV, CLOUDFLARE_ACCOUNT_ID: '  ' + 'ABCDEF01'.repeat(4) + ' ', CLOUDFLARE_AI_API_TOKEN: ' ' + ENV.CLOUDFLARE_AI_API_TOKEN + ' '};
    const result = await run(f, {env, fetchImpl: async (url, options) => {
      calls++; assert.ok(url.includes('abcdef01'.repeat(4)));
      assert.equal(options.headers.Authorization, 'Bearer ' + ENV.CLOUDFLARE_AI_API_TOKEN);
      return success();
    }});
    assert.equal(calls, 1); assert.equal(result.proposed, true);
  } finally { f.clean(); }
});

test('valid proposals create review artifacts without changing any approved source', async () => {
  const f = fixture(), before = SOURCE_FILES.map(file => fs.readFileSync(path.join(f.root, file), 'utf8'));
  try {
    const result = await run(f); A.writeReports(result, f.outputDir, ENV);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.outputDir, 'proposal.json'), 'utf8')), result.proposal);
    const status = JSON.parse(fs.readFileSync(path.join(f.outputDir, 'edit-status.json'), 'utf8'));
    assert.equal(status.proposal, undefined); assert.equal(status.proposed, true); assert.equal(status.digest, result.digest);
    const report = fs.readFileSync(path.join(f.outputDir, 'edit-proposal.md'), 'utf8');
    assert.match(report, /Manual checks still needed/); assert.match(report, /has not applied it/);
    assert.deepEqual(SOURCE_FILES.map(file => fs.readFileSync(path.join(f.root, file), 'utf8')), before);
  } finally { f.clean(); }
});

test('no supported edit is a validated no-change result and removes stale proposals', async () => {
  const f = fixture();
  try {
    const first = await run(f); A.writeReports(first, f.outputDir, ENV);
    const candidate = {...model(), changes: [], summary: 'No supported improvement can be established from the approved source windows.'};
    const result = await run(f, {fetchImpl: async () => success(candidate)}); A.writeReports(result, f.outputDir, ENV);
    assert.equal(result.status, 'no-change'); assert.equal(result.proposed, false); assert.equal(result.requestCount, 1);
    assert.equal(result.explanation, candidate.summary); assert.equal(fs.existsSync(path.join(f.outputDir, 'proposal.json')), false);
    const invalidEmpty = {...candidate, title: ''};
    assert.equal((await run(f, {fetchImpl: async () => success(invalidEmpty)})).status, 'failed');
  } finally { f.clean(); }
});

test('malformed, ambiguous or unauthorized patches fail after one call', async () => {
  const bad = [
    'not JSON', '```json\n' + JSON.stringify(model()) + '\n```', '[]', 'null',
    JSON.stringify(model()).replace('"title":', '"title":"ignored","title":'),
    JSON.stringify({...model(), baseCommit: SHA}),
    JSON.stringify({...model(), generatedAt: new Date(NOW).toISOString()}),
    JSON.stringify({...model(), taskId: 'analytics'}),
    JSON.stringify({...model(), unexpected: 'extra field'}),
    JSON.stringify({...model(), changes: [{path: '.github/workflows/gridiron-improvement-bot.yml', search: 'name:', replace: 'name: altered'}]}),
    JSON.stringify({...model(), changes: [{path: '../assets/pick-reasons.css', search: 'a', replace: 'b'}]}),
    JSON.stringify({...model(), changes: [{...model().changes[0], search: 'text not in the baseline'}]}),
    JSON.stringify({...model(), changes: [{...model().changes[0], replace: model().changes[0].search}]}),
    JSON.stringify({...model(), changes: [{...model().changes[0], command: 'do something'}]}),
    JSON.stringify({...model(), changes: [{...model().changes[0], replace: '\u0000'}]}),
    JSON.stringify({...model(), manualChecks: ['\ud800']}),
    JSON.stringify({...model(), title: 'x'.repeat(121)}),
  ];
  const f = fixture();
  try {
    for (const text of bad) {
      let calls = 0;
      const result = await run(f, {fetchImpl: async () => { calls++; return success(text); }});
      assert.equal(calls, 1, text); assert.equal(result.proposed, false, text); assert.equal(result.status, 'failed', text);
      assert.equal(result.proposal, undefined);
    }
  } finally { f.clean(); }
});

test('strict JSON rejects nested duplicate and escaped-equivalent keys, trailing data and deep objects', () => {
  for (const text of ['{"a":1,"a":2}', '{"a":1,"\\u0061":2}', '{"a":{"b":1,"b":2}}', '{"a":1} trailing', '{"a":1,}', '[1,]', '{"a":NaN}', '['.repeat(20) + '0' + ']'.repeat(20)]) assert.throws(() => A.strictJson(text));
  assert.deepEqual(A.strictJson('{"escaped":"a\\\"b\\\\c","array":[1,true,null,-0.4e2]}'), {escaped: 'a"b\\c', array: [1, true, null, -40]});
});

test('free quota, rate limits, authentication, paid model and unavailable model never retry', async () => {
  const f = fixture();
  try {
    for (const [status, code] of [[429, 3036], [429, 3040], [401, 10000], [403, 5035], [410, 5028], [500, 5000]]) {
      let calls = 0;
      const result = await run(f, {fetchImpl: async () => { calls++; return new Response(JSON.stringify({success: false, errors: [{code, message: ENV.CLOUDFLARE_AI_API_TOKEN}]}), {status}); }});
      assert.equal(calls, 1); assert.equal(result.requestCount, 1); assert.equal(result.proposed, false);
      assert.equal(result.status, status === 429 ? 'unavailable' : 'failed');
      assert.ok(!JSON.stringify(result).includes(ENV.CLOUDFLARE_AI_API_TOKEN));
    }
  } finally { f.clean(); }
});

test('truncated, refused, tool, reasoning or modified responses are never accepted', async () => {
  const f = fixture();
  try {
    for (const choice of [
      {finish_reason: 'length', message: {content: JSON.stringify(model())}},
      {finish_reason: 'stop', message: {content: JSON.stringify(model()), refusal: 'refused'}},
      {finish_reason: 'tool_calls', message: {content: JSON.stringify(model()), tool_calls: [{}]}},
      {finish_reason: 'stop', message: {content: '<think>hidden</think>' + JSON.stringify(model())}},
      {finish_reason: 'stop', message: {content: '', reasoning_content: 'reasoning only'}},
      {finish_reason: 'stop', message: {content: JSON.stringify(model()).slice(0, -3)}},
    ]) {
      let calls = 0;
      const result = await run(f, {fetchImpl: async () => { calls++; return new Response(JSON.stringify({result: {choices: [choice]}})); }});
      assert.equal(calls, 1); assert.equal(result.status, 'failed'); assert.equal(result.proposal, undefined);
    }
  } finally { f.clean(); }
});

test('fixed rejection diagnostics distinguish JSON, schema, exact search, scope and size failures', async () => {
  const f = fixture();
  try {
    const cases = [
      ['{"title":"unfinished and intentionally long enough"', 'json', 'invalid_json'],
      [JSON.stringify(model()).replace('"title":', '"title":"ignored","title":'), 'json', 'duplicate_key'],
      [{...model(), extra: 'unexpected'}, 'schema', 'unexpected_fields'],
      [{...model(), title: 'x'.repeat(121)}, 'schema', 'text_size_limit'],
      [{...model(), changes: [{...model().changes[0], extra: true}]}, 'schema', 'invalid_field'],
      [{...model(), changes: [{...model().changes[0], search: 'unique text not in the baseline'}]}, 'policy', 'exact_search_not_found'],
      [{...model(), changes: [{path: 'assets/pick-reasons.css', search: 'color:inherit', replace: 'color:white'}]}, 'policy', 'exact_search_ambiguous'],
      [{...model(), changes: [{...model().changes[0], path: 'assets/not-approved.css'}]}, 'policy', 'unauthorized_path'],
      [{...model(), changes: [{...model().changes[0], replace: 'x'.repeat(8001)}]}, 'policy', 'patch_size_limit'],
    ];
    for (const [candidate, stage, code] of cases) {
      let calls = 0;
      const result = await run(f, {fetchImpl: async () => { calls++; return success(candidate); }});
      assert.equal(result.status, 'failed'); assert.equal(result.rejectionStage, stage); assert.equal(result.rejectionCode, code);
      assert.equal(calls, 1); assert.equal(result.requestCount, 1); assert.equal(result.proposal, undefined);
      assert.equal(result.finishReason, 'stop'); assert.equal(result.contentType, 'string'); assert.ok(result.outputBytes > 0);
      assert.deepEqual(result.usage, {prompt_tokens: 600, completion_tokens: 150, total_tokens: 750});
    }
    const outside = {...model(), changes: [{path: 'assets/homepage-feed.js', search: '  function renderResults(snapshot){', replace: '  function renderResults(snapshot){\n    // Outside scope.'}]};
    const result = await run(f, {focus: 'consistency', fetchImpl: async () => success(outside)});
    assert.equal(result.rejectionStage, 'policy'); assert.equal(result.rejectionCode, 'outside_editable_scope');
  } finally { f.clean(); }
});

test('completion failures preserve only safe finish, type, size and token-count metadata', async () => {
  const f = fixture();
  try {
    for (const resultBody of [
      {choices: [{finish_reason: 'length', message: {content: JSON.stringify(model())}}], usage: {prompt_tokens: 800, completion_tokens: 2000, total_tokens: 2800}},
      {response: model(), usage: {completion_tokens: 100}},
    ]) {
      let calls = 0;
      const result = await run(f, {fetchImpl: async () => { calls++; return new Response(JSON.stringify({success: true, result: resultBody})); }});
      assert.equal(result.status, 'failed'); assert.equal(result.rejectionStage, 'completion'); assert.equal(result.rejectionCode, 'incomplete_response');
      assert.equal(result.finishReason, resultBody.choices ? 'length' : null); assert.equal(result.contentType, resultBody.choices ? 'string' : 'object');
      assert.ok(result.outputBytes > 0 && result.outputBytes <= A.MAX_RESPONSE_BYTES); assert.deepEqual(result.usage, resultBody.usage);
      assert.equal(calls, 1); assert.equal(result.proposal, undefined);
    }
  } finally { f.clean(); }
});

test('diagnostics never persist secret response fields, rejected text or unknown error messages', async () => {
  const f = fixture(), secret = ENV.CLOUDFLARE_AI_API_TOKEN;
  try {
    const body = {success: true, result: {choices: [{finish_reason: secret, message: {content: 'REJECTED PRIVATE TEXT ' + secret}}],
      usage: {prompt_tokens: secret, completion_tokens: 15, total_tokens: -1, detail: secret}}};
    const result = await run(f, {fetchImpl: async () => new Response(JSON.stringify(body))});
    assert.equal(result.finishReason, 'other'); assert.equal(result.contentType, 'string'); assert.deepEqual(result.usage, {completion_tokens: 15});
    assert.equal(result.rejectionStage, 'completion'); assert.equal(result.proposal, undefined);
    A.writeReports(result, f.outputDir, ENV);
    for (const filename of ['edit-status.json', 'edit-proposal.md']) {
      const content = fs.readFileSync(path.join(f.outputDir, filename), 'utf8');
      assert.ok(!content.includes(secret)); assert.ok(!content.includes('REJECTED PRIVATE TEXT'));
    }
    assert.equal(fs.existsSync(path.join(f.outputDir, 'proposal.json')), false);
    assert.deepEqual(A.safeRejection(A.policyRejection(new Error(secret))), {rejectionStage: 'policy', rejectionCode: 'policy_rejected'});
    assert.deepEqual(A.safeRejection(new Error(secret)), {rejectionStage: 'completion', rejectionCode: 'completion_rejected'});
    const sensitive = await run(f, {fetchImpl: async () => success({...model(), summary: secret})});
    assert.equal(sensitive.rejectionStage, 'schema'); assert.equal(sensitive.rejectionCode, 'sensitive_content');
    assert.ok(!JSON.stringify(sensitive).includes(secret));
  } finally { f.clean(); }
});

test('malformed, oversized and invalid UTF-8 response bodies fail with one request', async () => {
  const f = fixture();
  try {
    for (const body of ['not-json', 'x'.repeat(A.MAX_RESPONSE_BYTES + 1), Buffer.from([0xff, 0xfe, 0xfd])]) {
      let calls = 0;
      const result = await run(f, {fetchImpl: async () => { calls++; return new Response(body); }});
      assert.equal(calls, 1); assert.equal(result.status, 'failed'); assert.equal(result.proposed, false);
    }
    let calls = 0;
    const result = await run(f, {fetchImpl: async () => { calls++; throw new Error(ENV.CLOUDFLARE_AI_API_TOKEN); }});
    assert.equal(calls, 1); assert.equal(result.status, 'failed'); assert.ok(!JSON.stringify(result).includes(ENV.CLOUDFLARE_AI_API_TOKEN));
  } finally { f.clean(); }
});

test('secret-bearing output is rejected rather than silently redacting a patch', async () => {
  const f = fixture(), env = {...ENV, GH_TOKEN: 'another-private-token-' + 'd'.repeat(24)};
  try {
    for (const secret of [env.CLOUDFLARE_AI_API_TOKEN, env.CLOUDFLARE_ACCOUNT_ID, env.GH_TOKEN, 'ghp_' + 'q'.repeat(36), '-----BEGIN PRIVATE KEY-----']) {
      for (const field of ['summary', 'replace', 'manualChecks']) {
        const candidate = model();
        if (field === 'replace') candidate.changes[0].replace += secret;
        else if (field === 'manualChecks') candidate.manualChecks = [secret];
        else candidate.summary += secret;
        const result = await run(f, {env, fetchImpl: async () => success(candidate)});
        A.writeReports(result, f.outputDir, env);
        assert.equal(result.status, 'failed'); assert.equal(result.proposal, undefined);
        assert.equal(fs.existsSync(path.join(f.outputDir, 'proposal.json')), false);
        for (const file of ['edit-status.json', 'edit-proposal.md']) assert.ok(!fs.readFileSync(path.join(f.outputDir, file), 'utf8').includes(secret));
      }
    }
    const encoded = JSON.stringify({...model(), summary: env.CLOUDFLARE_AI_API_TOKEN}).replaceAll('secret', '\\u0073ecret');
    assert.equal((await run(f, {env, fetchImpl: async () => success(encoded)})).status, 'failed');
  } finally { f.clean(); }
});

test('sensitive source, oversized instructions, and stale or wrong-commit audits send no request', async () => {
  const mutations = [
    f => { f.audit.generatedAt = new Date(NOW - 3 * 3600000).toISOString(); f.saveAudit(); },
    f => { f.audit.generatedAt = new Date(NOW + 600000).toISOString(); f.saveAudit(); },
    f => { f.audit.sourceCommit = 'd'.repeat(40); f.saveAudit(); },
    f => { f.audit.summary.counts.warning = 0; f.saveAudit(); },
    f => fs.writeFileSync(path.join(f.root, '.github/gridiron-improver/edit.md'), 'x'.repeat(6501)),
    f => fs.appendFileSync(path.join(f.root, 'assets/pick-reasons.css'), '\n/* ' + ENV.CLOUDFLARE_AI_API_TOKEN + ' */'),
    f => fs.rmSync(path.join(f.root, '.github/gridiron-improver/edit-policy.json')),
  ];
  for (const mutate of mutations) {
    const f = fixture(); let calls = 0;
    try {
      mutate(f);
      const result = await run(f, {fetchImpl: async () => { calls++; return success(); }});
      assert.equal(calls, 0); assert.equal(result.status, 'failed'); assert.equal(result.proposed, false);
    } finally { f.clean(); }
  }
});

test('audit credentials are redacted before inference without altering editable source', () => {
  const f = fixture();
  try {
    f.audit.checks[1].detail += ' ' + ENV.CLOUDFLARE_AI_API_TOKEN; f.saveAudit();
    const input = A.buildMessages({...f, focus: 'usability', env: ENV, now: NOW});
    assert.ok(!JSON.stringify(input.messages).includes(ENV.CLOUDFLARE_AI_API_TOKEN));
    const context = JSON.parse(input.messages[1].content);
    assert.match(context.audit.findings[0].detail, /\[REDACTED\]/);
    for (const file of context.files) assert.equal(file.editableContent, fs.readFileSync(path.join(f.root, file.path), 'utf8'));
  } finally { f.clean(); }
});

test('usability sees actual homepage stylesheet order and rule-ownership instructions', () => {
  const f = fixture();
  try {
    const input = A.buildMessages({...f, focus: 'usability', env: ENV, now: NOW});
    const context = JSON.parse(input.messages[1].content), order = context.stylesheetContext.localStylesheetOrder;
    assert.equal(context.stylesheetContext.source, 'index.html'); assert.equal(context.stylesheetContext.readOnly, true);
    assert.ok(order.indexOf('assets/homepage-responsive.css') >= 0);
    assert.ok(order.indexOf('assets/pick-reasons.css') > order.indexOf('assets/homepage-responsive.css'));
    assert.ok(order.every(relative => relative.endsWith('.css') && !relative.includes('?')));
    assert.match(context.stylesheetContext.limitation, /earlier media-query rules/);
    assert.match(input.messages[0].content, /owning stylesheet/); assert.match(input.messages[0].content, /earlier duplicate that later CSS overrides/);
    assert.deepEqual(context.files.map(file => file.path), ['assets/homepage-responsive.css', 'assets/pick-reasons.css']);
    const analytics = JSON.parse(A.buildMessages({...f, focus: 'analytics', env: ENV, now: NOW}).messages[1].content);
    assert.equal(analytics.stylesheetContext, undefined);
  } finally { f.clean(); }
});

test('stylesheet context is bounded local link metadata in document order, never script/comment content', () => {
  const f = fixture();
  try {
    const html = `<!-- <link rel="stylesheet" href="assets/ignored-comment.css"> -->
      <script>const secret = '<link rel="stylesheet" href="assets/ignored-script.css">';</script>
      <style>/* PRIVATE PAGE CONTENT */</style>
      <link REL='StyleSheet' href='./assets/pick-reasons.css?version=first'>
      <link rel="stylesheet" href="https://example.invalid/remote.css">
      <link rel="stylesheet" href="//example.invalid/remote.css">
      <link rel="preload" href="assets/not-a-stylesheet.css">
      <link rel="stylesheet" disabled href="assets/disabled.css">
      <link rel="stylesheet" href="../outside.css">
      <link href=/assets/homepage-responsive.css#local rel=stylesheet>
      <link rel="stylesheet" href="assets/local-extra.css">`;
    fs.writeFileSync(path.join(f.root, 'index.html'), html);
    const context = A.stylesheetContext(f.root, ['assets/homepage-responsive.css', 'assets/pick-reasons.css']);
    assert.deepEqual(context.localStylesheetOrder, ['assets/pick-reasons.css', 'assets/homepage-responsive.css', 'assets/local-extra.css']);
    assert.ok(!JSON.stringify(context).includes('PRIVATE PAGE CONTENT'));
    fs.writeFileSync(path.join(f.root, 'index.html'), '<link rel="stylesheet" href="assets/homepage-responsive.css">');
    assert.throws(() => A.stylesheetContext(f.root, ['assets/homepage-responsive.css', 'assets/pick-reasons.css']));
    fs.writeFileSync(path.join(f.root, 'index.html'), Array.from({length: 33}, (_, i) => '<link rel="stylesheet" href="assets/style-' + i + '.css">').join('\n'));
    assert.throws(() => A.stylesheetContext(f.root, []));
  } finally { f.clean(); }
});

test('all real repository task windows and eleven evidence sources fit the request budget', () => {
  const f = fixture();
  try {
    f.audit.checks = Array.from({length: 13}, (_, i) => ({id: 'finding-' + i, status: 'warning', detail: 'Detailed observed warning. '.repeat(10)}));
    f.audit.summary.counts = {pass: 0, warning: 13, fail: 0, unverified: 0};
    f.audit.network = ENDPOINTS.map(spec => ({...spec, fetchedAt: new Date(NOW).toISOString(), status: 'ok', validationStatus: 'warning',
      timestamps: Object.fromEntries(['generatedAt', 'sourceGeneratedAt', 'fetchedAt', 'checkedAt'].map(key => [key, {value: new Date(NOW - 3600000).toISOString(), status: 'stale', ageSeconds: 3600}])),
      ...(spec.id === 'homepage-refresh-status' ? {workflowRun: '1234567890', reportedOk: false, historyWarmupComplete: false, sourceTimestampStatus: 'missing'} : {})}));
    f.saveAudit();
    fs.writeFileSync(path.join(f.reportDir, 'analytics-summary.json'), JSON.stringify({schemaVersion: 1, generatedAt: new Date(NOW).toISOString(), sourceCommit: SHA, status: 'evaluated',
      limits: 'Saved observations only. '.repeat(100)}));
    for (const focus of ['consistency', 'analytics', 'usability', 'balanced']) {
      const input = A.buildMessages({root: ROOT, reportDir: f.reportDir, focus, now: NOW, env: {...ENV, GITHUB_RUN_NUMBER: '3'}});
      const context = JSON.parse(input.messages[1].content);
      assert.ok(input.inputBytes <= A.MAX_INPUT_BYTES, focus + ': ' + input.inputBytes);
      assert.equal(context.audit.publicEvidence.length, ENDPOINTS.length); assert.equal(context.audit.findings.length, 12); assert.equal(context.audit.findingsOmitted, 1);
      assert.deepEqual(context.audit.timestampTuple, ['value', 'status', 'ageSeconds']);
      assert.equal(context.audit.publicEvidence[0].timestamps.generatedAt[1], 'stale');
      assert.match(context.ownerPreferences, /transparent homepage sidebar/); assert.match(context.ownerPreferences, /wide combined player chart/);
      assert.ok(!context.ownerPreferences.includes("First version's scope"));
      assert.ok(context.files.length > 0); assert.ok(context.files.every(file => file.editableContent.length > 0));
      if (focus === 'consistency') assert.ok(!context.files[0].editableContent.includes('function renderResults('));
      if (focus === 'analytics') assert.ok(!context.files[0].editableContent.includes('function hydrate('));
      if (input.taskId === 'usability') assert.ok(context.stylesheetContext.localStylesheetOrder.indexOf('assets/pick-reasons.css') > context.stylesheetContext.localStylesheetOrder.indexOf('assets/homepage-responsive.css'));
    }
  } finally { f.clean(); }
});

test('report files cannot follow a symlink to another file', async () => {
  const f = fixture();
  try {
    fs.mkdirSync(f.outputDir);
    const target = path.join(f.root, 'do-not-change.txt'); fs.writeFileSync(target, 'unchanged');
    fs.symlinkSync(target, path.join(f.outputDir, 'proposal.json'));
    const result = await run(f);
    assert.throws(() => A.writeReports(result, f.outputDir, ENV));
    assert.equal(fs.readFileSync(target, 'utf8'), 'unchanged');
    fs.unlinkSync(path.join(f.outputDir, 'proposal.json'));
    fs.symlinkSync(target, path.join(f.outputDir, 'edit-status.json'));
    assert.throws(() => A.writeReports(result, f.outputDir, ENV));
    assert.equal(fs.readFileSync(target, 'utf8'), 'unchanged');
  } finally { f.clean(); }
});

test('CLI prepare-only writes named artifacts and a small JSON status without AI configuration', () => {
  const f = fixture();
  try {
    f.audit.generatedAt = new Date().toISOString(); f.saveAudit();
    const env = {...process.env};
    // This fixture simulates a local preview, even when its test runner is CI.
    // Production Actions inference is separately tested with a selected queue.
    for (const name of ['CLOUDFLARE_WORKERS_PLAN', 'CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_AI_API_TOKEN', 'GITHUB_SHA', 'GITHUB_ACTIONS']) delete env[name];
    const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts/cloudflare_improvement_edit.cjs'), '--prepare-only', '--focus', 'usability', '--report-dir', f.reportDir, '--output-dir', f.outputDir], {env, encoding: 'utf8', timeout: 10000});
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {status: 'prepared', proposed: false, requestCount: 0});
    assert.deepEqual(fs.readdirSync(f.outputDir).sort(), ['edit-proposal.md', 'edit-status.json']);
  } finally { f.clean(); }
});
