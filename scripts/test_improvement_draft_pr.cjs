'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {test} = require('node:test');
const D = require('./improvement_draft_pr.cjs');
const P = require('./improvement_edit_policy.cjs');
const C = require('./improvement_edit_checks.cjs');
const {ENDPOINTS} = require('./improvement_audit.cjs');

const ROOT = path.resolve(__dirname, '..');
const NOW = Date.parse('2026-12-09T15:00:00.000Z');
const BASE = 'a'.repeat(40), CURRENT = 'b'.repeat(40), BASE_TREE = 'c'.repeat(40), CURRENT_TREE = 'd'.repeat(40);
const NEW_TREE = 'e'.repeat(40), NEW_COMMIT = 'f'.repeat(40);
const ENV = {GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: D.REPOSITORY, GITHUB_REF: 'refs/heads/main', GITHUB_SHA: BASE,
  GITHUB_RUN_ID: '12345678', GITHUB_RUN_ATTEMPT: '1', GH_TOKEN: 'fixture-token-not-a-credential-1234567890'};
const APPROVED = ['assets/homepage-feed.js', 'assets/pick-reasons.js', 'assets/homepage-responsive.css', 'assets/pick-reasons.css'];
const POLICY = '.github/gridiron-improver/edit-policy.json';
const PICK_REASONS_FIXTURE = path.join(__dirname, 'fixtures/pick-reasons.css');
const clone = value => structuredClone(value);

function audit() {
  return {schemaVersion: 1, sourceCommit: BASE, generatedAt: new Date(NOW - 60000).toISOString(), mode: 'online',
    summary: {status: 'warning', counts: {pass: 1, warning: 1, fail: 0, unverified: 0}},
    checks: [{id: 'script:homepage-consistency', status: 'pass', detail: 'Fixture regression check passed.'},
      {id: 'homepage-source-time', status: 'warning', detail: 'Underlying source timestamp is unavailable.'}],
    network: ENDPOINTS.map(source => ({id: source.id, url: source.url, status: 'ok', validationStatus: 'warning',
      fetchedAt: new Date(NOW - 60000).toISOString(), timestamps: {sourceGeneratedAt: {value: null, status: 'missing'}}}))};
}

function proposal(overrides = {}) {
  return {schemaVersion: 1, baseCommit: BASE, generatedAt: new Date(NOW).toISOString(), taskId: 'usability',
    title: 'Improve explanation controls and mobile spacing',
    summary: 'Increase the explanation control target and adjust the existing mobile spacing. Visual review is still needed.',
    changes: [
      {path: 'assets/pick-reasons.css', search: '.gp-pick-details summary{cursor:pointer;min-height:28px;', replace: '.gp-pick-details summary{cursor:pointer;min-height:44px;'},
      {path: 'assets/homepage-responsive.css', search: 'padding-top: 34px;', replace: 'padding-top: 36px;'},
    ], manualChecks: ['Check the summary with keyboard focus on desktop and phone.'], ...overrides};
}

function attestation(validated) {
  return {schemaVersion: 1, baseCommit: BASE, proposalDigest: validated.digest, validatedAt: new Date(NOW).toISOString(),
    files: validated.files.map(({path, beforeSha256, afterSha256}) => ({path, beforeSha256, afterSha256})),
    isolation: {network: 'none', readOnly: true, secrets: false, candidateOutputPublished: false},
    images: Object.fromEntries(Object.entries(C.IMAGES).map(([runtime, tag]) => [runtime, {tag, id: 'sha256:' + '1'.repeat(64)}])),
    tests: C.testPlan(validated).map(item => ({id: item.id, kind: item.kind, passed: true,
      ...(item.kind === 'css' ? {} : {exitCode: 0, outputSha256: '2'.repeat(64)})})), passed: true};
}

function fixture(t, value = proposal()) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gridiron-draft-test-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  for (const relative of [POLICY, ...APPROVED]) {
    fs.mkdirSync(path.dirname(path.join(root, relative)), {recursive: true});
    fs.copyFileSync(relative === 'assets/pick-reasons.css' ? PICK_REASONS_FIXTURE : path.join(ROOT, relative), path.join(root, relative));
  }
  const validated = P.validateProposal(value, {root, expectedCommit: BASE, now: NOW});
  const tree = {truncated: false, tree: [POLICY, ...APPROVED].map(relative => ({path: relative, mode: '100644', type: 'blob', sha: D.gitBlob(fs.readFileSync(path.join(root, relative), 'utf8'))}))};
  for (const relative of ['index.html', 'scripts/improvement_edit_policy.cjs', 'scripts/test_pick_copy.js', '.github/workflows/gridiron-improvement-bot.yml', 'data/feed.json', 'data/model-history.json', 'home-picks-layout-report.json']) {
    tree.tree.push({path: relative, mode: '100644', type: 'blob', sha: D.gitBlob('baseline fixture ' + relative)});
  }
  return {root, proposal: value, validated, attestation: attestation(validated), audit: audit(), tree};
}

function server(fixture, options = {}) {
  const calls = [], currentCommit = options.currentCommit || BASE;
  const currentTree = options.currentTree || fixture.tree, baselineTree = options.baselineTree || fixture.tree;
  const api = async (route, body) => {
    calls.push({route, ...(body === undefined ? {} : {body: clone(body)})});
    if (options.failRoute === route) throw new Error('Mock GitHub request failed');
    if (route.startsWith('/pulls?state=open')) return clone(options.pages?.[Number(route.match(/page=(\d+)$/)[1]) - 1] || []);
    if (route.startsWith('/pulls?state=closed')) return clone(options.closedPages?.[Number(route.match(/page=(\d+)$/)[1]) - 1] || []);
    const fileMatch = /^\/pulls\/(\d+)\/files\?per_page=100$/.exec(route);
    if (fileMatch) return clone(options.files?.[fileMatch[1]] || [{filename: 'assets/pick-reasons.css', status: 'modified'}]);
    if (route === '/git/ref/heads/main') return {object: {sha: currentCommit}};
    if (route === '/git/commits/' + BASE) return {tree: {sha: BASE_TREE}};
    if (route === '/git/commits/' + CURRENT) return {tree: {sha: CURRENT_TREE}};
    if (route === '/git/trees/' + BASE_TREE + '?recursive=1') return clone(baselineTree);
    if (route === '/git/trees/' + CURRENT_TREE + '?recursive=1') return clone(currentTree);
    if (route === '/git/trees' && body) return {sha: NEW_TREE};
    if (route === '/git/commits' && body) return {sha: NEW_COMMIT};
    if (route === '/git/refs' && body) return {ref: body.ref, object: {sha: body.sha}};
    if (route === '/pulls' && body) return options.pullResult || {number: 42, draft: true, head: {ref: body.head}, base: {ref: body.base}};
    assert.fail('Unexpected API route: ' + route);
  };
  return {api, calls, writes: () => calls.filter(call => Object.hasOwn(call, 'body'))};
}

const publish = (f, s, overrides = {}) => D.publish({root: f.root, proposal: f.proposal, attestation: f.attestation, audit: f.audit, env: ENV, now: NOW, api: s.api, ...overrides});
const openPull = (number, ref = 'feature/ordinary', extra = {}) => ({number, state: 'open', draft: false, base: {ref: 'main'}, head: {ref, repo: {full_name: D.REPOSITORY}}, ...extra});

test('missing or invalid GitHub tokens cannot issue a request', () => {
  let requests = 0;
  for (const GH_TOKEN of [undefined, '', 'short', 'token\nwith-header-injection-123456', 'x'.repeat(513)]) {
    assert.throws(() => D.githubClient({...ENV, GH_TOKEN}, async () => { requests++; }), /token/);
  }
  assert.equal(requests, 0);
});

test('publication requires the exact trusted repository and main workflow identity', async t => {
  const f = fixture(t);
  for (const change of [{GITHUB_ACTIONS: 'false'}, {GITHUB_REPOSITORY: 'other/repo'}, {GITHUB_REF: 'refs/heads/topic'}, {GITHUB_SHA: 'abc'}, {GITHUB_RUN_ID: '0'}, {GITHUB_RUN_ATTEMPT: '../1'}]) {
    const s = server(f);
    await assert.rejects(publish(f, s, {env: {...ENV, ...change}}), /trusted main/);
    assert.equal(s.calls.length, 0);
  }
});

test('draft and ready-for-review bot PRs both block another draft in their own scope', async t => {
  const f = fixture(t);
  for (const draft of [true, false]) {
    const s = server(f, {pages: [[openPull(17, 'bot/improvement-older', {draft})]]});
    const gate = await D.preflight({audit: f.audit, focus: 'usability', env: ENV, now: NOW, api: s.api});
    assert.equal(gate.status, 'pending-review'); assert.equal(gate.canDraft, false); assert.equal(gate.queue.open[0].number, 17);
    const result = await publish(f, s);
    assert.equal(result.status, 'pending-review'); assert.equal(result.published, false);
    assert.equal(s.writes().length, 0);
  }
});

test('pending-PR lookup follows bounded pages and fails closed when the queue cannot be checked', async t => {
  const f = fixture(t), full = Array.from({length: 100}, (_, index) => openPull(index + 1));
  const secondPage = server(f, {pages: [full, [openPull(201, 'bot/improvement-pending')]]});
  assert.equal((await D.pendingDraft(secondPage.api)).number, 201);
  assert.equal(secondPage.calls.length, 2);
  for (const options of [{pages: [full, full, full]}, {pages: [Array(101).fill(openPull(1))]}, {pages: [full], failRoute: '/pulls?state=open&per_page=100&page=2'}]) {
    const s = server(f, options);
    await assert.rejects(publish(f, s), /queue|Mock GitHub/);
    assert.equal(s.writes().length, 0); assert.ok(s.calls.filter(call => call.route.startsWith('/pulls?')).length <= 3);
  }
  await assert.rejects(D.pendingDraft(async () => ({message: 'not a list'})), /queue/);
});

test('ordinary and foreign-fork PRs do not impersonate this repository bot queue', async t => {
  const f = fixture(t), s = server(f, {pages: [[openPull(9), openPull(10, 'bot/improvement-fork', {head: {ref: 'bot/improvement-fork', repo: {full_name: 'someone/fork'}}})]]});
  const result = await D.preflight({audit: f.audit, env: ENV, now: NOW, api: s.api});
  assert.equal(result.status, 'ready'); assert.equal(result.canDraft, true); assert.equal(s.writes().length, 0);
});

test('balanced preflight advances despite the legacy usability draft and saves a readable backlog', async t => {
  const f = fixture(t), s = server(f, {pages: [[openPull(22, 'bot/improvement-48372416483-1')]]});
  const gate = await D.preflight({root: f.root, audit: f.audit, env: ENV, now: NOW, api: s.api});
  assert.equal(gate.schemaVersion, 2); assert.equal(gate.selectedTask, 'consistency'); assert.equal(gate.canDraft, true);
  assert.equal(gate.queue.open[0].taskId, 'usability');
  const out = path.join(f.root, 'reports');
  D.writeResult(gate, out, 'queue');
  const saved = JSON.parse(fs.readFileSync(path.join(out, 'queue.json'), 'utf8'));
  assert.deepEqual(saved, gate);
  const md = fs.readFileSync(path.join(out, 'queue.md'), 'utf8');
  assert.match(md, /pull\/22/); assert.match(md, /Prioritized work/); assert.match(md, /Last seven days/);
});

test('failed preflight CLI preserves only a trusted checkout identity for report-only fallback', t => {
  const f = fixture(t), reportDir = path.join(f.root, 'reports'), outputDir = path.join(f.root, 'gate');
  fs.mkdirSync(reportDir);
  const fresh = {...f.audit, generatedAt: new Date().toISOString()};
  fs.writeFileSync(path.join(reportDir, 'audit-report.json'), JSON.stringify(fresh));
  for (const invalidIdentity of [false, true]) {
    const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts/improvement_draft_pr.cjs'), 'preflight',
      '--report-dir', reportDir, '--output-dir', outputDir], {encoding: 'utf8', timeout: 10000,
      env: {...process.env, ...ENV, GH_TOKEN: '', ...(invalidIdentity ? {GITHUB_REF: 'refs/heads/untrusted'} : {})}});
    assert.equal(run.status, 0, run.stderr);
    const saved = JSON.parse(fs.readFileSync(path.join(reportDir, 'queue.json'), 'utf8'));
    assert.equal(saved.status, 'blocked'); assert.equal(saved.canDraft, false); assert.equal(saved.selectedTask, null); assert.equal(saved.queue, null);
    assert.equal(saved.baseCommit, invalidIdentity ? null : BASE);
    assert.ok(!run.stdout.includes(ENV.GH_TOKEN));
  }
});

test('publisher creates a third independent draft with two other scopes already open', async t => {
  const f = fixture(t), s = server(f, {pages: [[openPull(20, 'bot/improvement-consistency'), openPull(21, 'bot/improvement-analytics')]],
    files: {20: [{filename: 'assets/homepage-feed.js', status: 'modified'}], 21: [{filename: 'assets/pick-reasons.js', status: 'modified'}]}});
  const gate = await D.preflight({audit: f.audit, env: ENV, now: NOW, api: s.api});
  assert.equal(gate.canDraft, true); assert.equal(gate.selectedTask, 'usability');
  assert.equal((await publish(f, s)).published, true);
  assert.deepEqual(s.writes().map(call => call.route), ['/git/trees', '/git/commits', '/git/refs', '/pulls']);
  assert.match(s.writes().at(-1).body.body, /Up to three independent proposals/);
});

test('publisher rechecks live files instead of trusting an earlier available queue', async t => {
  const f = fixture(t), options = {pages: [[]]}, s = server(f, options);
  const gate = await D.preflight({audit: f.audit, focus: 'usability', env: ENV, now: NOW, api: s.api});
  assert.equal(gate.canDraft, true);
  options.pages[0] = [openPull(22, 'bot/improvement-newly-opened')];
  const result = await publish(f, s);
  assert.equal(result.published, false); assert.equal(result.status, 'pending-review');
  assert.equal(s.writes().length, 0);
  const lastQueueRead = s.calls.findLastIndex(call => call.route === '/pulls?state=open&per_page=100&page=1');
  const treeRead = s.calls.findLastIndex(call => call.route.startsWith('/git/trees/'));
  assert.ok(lastQueueRead > treeRead);
});

test('publisher refuses a scope rejected after the proposal was prepared', async t => {
  const f = fixture(t), closedAt = new Date(NOW - 60000).toISOString();
  const rejected = openPull(22, 'bot/improvement-rejected', {state: 'closed', closed_at: closedAt, updated_at: closedAt, merged_at: null});
  const s = server(f, {closedPages: [[rejected]]});
  const result = await publish(f, s);
  assert.equal(result.published, false); assert.equal(result.status, 'cooldown'); assert.equal(result.selectedTask, null);
  assert.equal(s.writes().length, 0);
});

test('unknown pending files or unavailable queue history never permit publication', async t => {
  const f = fixture(t);
  for (const options of [
    {pages: [[openPull(22, 'bot/improvement-unknown')]], files: {22: [{filename: 'index.html', status: 'modified'}]}},
    {failRoute: '/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=1'},
    {pages: [[openPull(22, 'bot/improvement-unknown')]], failRoute: '/pulls/22/files?per_page=100'},
  ]) {
    const s = server(f, options); await assert.rejects(publish(f, s), /scope|Mock GitHub/); assert.equal(s.writes().length, 0);
  }
});

test('baseline failures block both preflight editing and publication before API requests', async t => {
  const f = fixture(t), s = server(f);
  f.audit.checks[0].status = 'fail'; f.audit.summary = {status: 'fail', counts: {pass: 0, warning: 1, fail: 1, unverified: 0}};
  const gate = await D.preflight({audit: f.audit, env: ENV, now: NOW, api: s.api});
  assert.equal(gate.status, 'blocked'); assert.equal(gate.canDraft, false);
  await assert.rejects(publish(f, s), /Baseline checks failed/);
  assert.equal(s.calls.length, 0);
});

test('stale, mismatched, or internally inconsistent audit evidence cannot authorize publication', async t => {
  const f = fixture(t);
  for (const change of [value => { value.sourceCommit = CURRENT; }, value => { value.generatedAt = new Date(NOW - 7200001).toISOString(); }, value => { value.summary.counts.pass = 2; }, value => { value.summary.status = 'pass'; }]) {
    const evidence = clone(f.audit), s = server(f); change(evidence);
    await assert.rejects(publish(f, s, {audit: evidence}));
    assert.equal(s.calls.length, 0);
  }
});

test('attestation digest, file, test, isolation, image, and timing mismatches prevent all API writes', async t => {
  const f = fixture(t);
  const changes = [
    a => { a.schemaVersion = 2; }, a => { a.proposalDigest = '0'.repeat(64); }, a => { a.baseCommit = CURRENT; }, a => { a.passed = false; },
    a => { a.validatedAt = new Date(NOW - 7200001).toISOString(); }, a => { a.validatedAt = new Date(NOW + 300001).toISOString(); },
    a => { a.files.pop(); }, a => { a.files[0].path = 'index.html'; }, a => { a.files[0].beforeSha256 = '0'.repeat(64); }, a => { a.files[0].afterSha256 = '0'.repeat(64); }, a => { a.files.reverse(); },
    a => { a.tests.pop(); }, a => { a.tests[0].id = 'other'; }, a => { a.tests[0].kind = 'regression'; }, a => { a.tests[0].passed = false; }, a => { a.tests.reverse(); },
    a => { a.tests.find(test => test.kind === 'regression').exitCode = 1; }, a => { a.tests.find(test => test.kind === 'regression').outputSha256 = 'bad'; },
    a => { a.tests[0].command = 'unapproved'; }, a => { a.extra = true; },
    a => { a.isolation.network = 'bridge'; }, a => { a.isolation.secrets = true; }, a => { a.isolation.readOnly = false; }, a => { a.isolation.candidateOutputPublished = true; },
    a => { a.images.node.tag = 'node:latest'; }, a => { a.images.node.id = 'invalid'; }, a => { delete a.images.python; },
  ];
  for (const change of changes) {
    const proof = clone(f.attestation), s = server(f); change(proof);
    await assert.rejects(publish(f, s, {attestation: proof}), /attestation/i);
    assert.equal(s.calls.length, 0);
  }
});

test('empty or unauthorized proposals cannot be published even with a claimed passing attestation', async t => {
  const f = fixture(t);
  for (const value of [proposal({changes: []}), proposal({changes: [{path: 'index.html', search: 'before', replace: 'after'}]}), proposal({command: 'unapproved'})]) {
    const s = server(f);
    await assert.rejects(publish(f, s, {proposal: value})); assert.equal(s.calls.length, 0);
  }
});

test('a successful publication writes exactly the approved files and creates only a new draft branch', async t => {
  const f = fixture(t), s = server(f), original = APPROVED.map(relative => fs.readFileSync(path.join(f.root, relative), 'utf8'));
  const result = await publish(f, s), writes = s.writes();
  assert.equal(result.status, 'published'); assert.equal(result.published, true); assert.equal(result.pullRequest.url, 'https://github.com/kscot101/Gridiron-Pulse/pull/42');
  assert.equal(result.proposalDigest, f.validated.digest);
  assert.deepEqual(writes.map(call => call.route), ['/git/trees', '/git/commits', '/git/refs', '/pulls']);
  assert.equal(writes[0].body.base_tree, BASE_TREE);
  assert.deepEqual(writes[0].body.tree, f.validated.files.map(file => ({path: file.path, mode: '100644', type: 'blob', content: file.after})));
  assert.equal(writes[0].body.tree.length, 2);
  assert.deepEqual(writes[1].body.parents, [BASE]); assert.equal(writes[1].body.tree, NEW_TREE);
  assert.equal(writes[2].body.ref, 'refs/heads/bot/improvement-12345678-1'); assert.equal(writes[2].body.sha, NEW_COMMIT);
  assert.equal(writes[3].body.draft, true); assert.equal(writes[3].body.base, 'main'); assert.equal(writes[3].body.head, 'bot/improvement-12345678-1');
  assert.match(writes[3].body.body, /gridiron-edit-validation/); assert.match(writes[3].body.body, /No browser preview/);
  assert.ok(!writes.some(call => /merge|reviews/.test(call.route) || call.body.ref === 'refs/heads/main'));
  assert.deepEqual(APPROVED.map(relative => fs.readFileSync(path.join(f.root, relative), 'utf8')), original);
});

test('newer existing data files are preserved by branching from the current tree and commit', async t => {
  const f = fixture(t), tree = clone(f.tree);
  for (const relative of ['data/feed.json', 'data/model-history.json', 'home-picks-layout-report.json']) tree.tree.find(item => item.path === relative).sha = D.gitBlob('new generated data: ' + relative);
  const s = server(f, {currentCommit: CURRENT, currentTree: tree});
  const result = await publish(f, s), writes = s.writes();
  assert.equal(result.preservedDataUpdates, 3); assert.equal(writes[0].body.base_tree, CURRENT_TREE);
  assert.deepEqual(writes[1].body.parents, [CURRENT]);
  assert.ok(writes[0].body.tree.every(item => APPROVED.includes(item.path)));
  assert.ok(!writes[0].body.tree.some(item => item.path.startsWith('data/')));
  assert.match(writes[3].body.body, /3 newer generated-data file updates were preserved/);
});

test('source, policy, tests, workflow, new-file, deleted-file, mode, and truncated-tree drift block all writes', async t => {
  const f = fixture(t);
  const changes = [
    tree => { tree.tree.find(item => item.path === 'assets/pick-reasons.css').sha = '0'.repeat(40); },
    tree => { tree.tree.find(item => item.path === POLICY).sha = '0'.repeat(40); },
    tree => { tree.tree.find(item => item.path === 'scripts/test_pick_copy.js').sha = '0'.repeat(40); },
    tree => { tree.tree.find(item => item.path === '.github/workflows/gridiron-improvement-bot.yml').sha = '0'.repeat(40); },
    tree => { tree.tree.push({path: 'data/new-feed.json', type: 'blob', mode: '100644', sha: '0'.repeat(40)}); },
    tree => { tree.tree = tree.tree.filter(item => item.path !== 'data/feed.json'); },
    tree => { tree.tree.find(item => item.path === 'data/feed.json').mode = '100755'; },
    tree => { tree.tree.find(item => item.path === 'data/feed.json').type = 'commit'; },
    tree => { tree.truncated = true; },
    tree => { tree.tree.push(clone(tree.tree[0])); },
  ];
  for (const change of changes) {
    const tree = clone(f.tree); change(tree);
    const s = server(f, {currentCommit: CURRENT, currentTree: tree});
    await assert.rejects(publish(f, s), /changed|incomplete|invalid entry/);
    assert.equal(s.writes().length, 0);
  }
});

test('even unchanged main must prove that each edited blob equals the validated baseline', async t => {
  const f = fixture(t), tree = clone(f.tree);
  tree.tree.find(item => item.path === 'assets/pick-reasons.css').sha = '0'.repeat(40);
  const s = server(f, {baselineTree: tree});
  await assert.rejects(publish(f, s), /tested baseline/); assert.equal(s.writes().length, 0);
});

test('GitHub client uses only the fixed repository, safe transport options, and bounded endpoints', async () => {
  const calls = [], client = D.githubClient(ENV, async (url, options) => {
    calls.push({url, options}); return new Response(JSON.stringify({ok: true}), {status: 200});
  });
  await client('/git/ref/heads/main'); await client('/git/trees', {base_tree: BASE_TREE, tree: []});
  await client('/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=1');
  await client('/pulls/22/files?per_page=100');
  for (const {url, options} of calls) {
    assert.ok(url.startsWith(D.API + '/')); assert.equal(options.redirect, 'error'); assert.equal(options.credentials, 'omit');
    assert.equal(options.headers.Authorization, 'Bearer ' + ENV.GH_TOKEN); assert.ok(options.signal instanceof AbortSignal);
  }
  assert.equal(calls[0].options.method, 'GET'); assert.equal(calls[0].options.body, undefined); assert.equal(calls[1].options.method, 'POST');
  const count = calls.length;
  for (const route of ['https://evil.invalid', '/git/ref/heads/topic', '/git/refs/heads/main', '/pulls/42/merge', '/pulls/42/reviews', '/pulls?state=open&per_page=100&page=4', '/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=4', '/pulls/22/files?per_page=100&page=1', '/pulls/0/files?per_page=100', '/git/trees/../../main', '/actions/permissions']) {
    await assert.rejects(client(route), /not approved/);
  }
  await assert.rejects(client('/git/ref/heads/main', {sha: NEW_COMMIT}), /write endpoint/);
  await assert.rejects(client('/pulls/22/files?per_page=100', {}), /write endpoint/);
  await assert.rejects(client('/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=1', {}), /write endpoint/);
  assert.equal(calls.length, count);
});

test('GitHub 403 responses are redacted and never retried', async () => {
  let calls = 0, cancellations = 0;
  const client = D.githubClient(ENV, async () => {
    calls++;
    return new Response(new ReadableStream({start(controller) { controller.enqueue(new TextEncoder().encode('private response ' + ENV.GH_TOKEN)); }, cancel() { cancellations++; }}), {status: 403});
  });
  await assert.rejects(client('/git/refs', {ref: 'refs/heads/bot/improvement-example', sha: NEW_COMMIT}), error => {
    assert.equal(error.httpStatus, 403); assert.match(error.message, /GitHub denied/);
    assert.ok(!error.message.includes(ENV.GH_TOKEN)); assert.ok(!error.message.includes('private response')); return true;
  });
  assert.equal(calls, 1); assert.equal(cancellations, 1);
});

test('redirects, oversized, malformed, and invalid UTF-8 GitHub responses fail without retries', async () => {
  for (const response of [
    () => new Response('redirect', {status: 302, headers: {Location: 'https://evil.invalid'}}),
    () => new Response('not JSON', {status: 200}),
    () => new Response(new Uint8Array([0xff]), {status: 200}),
    () => new Response('x'.repeat(5 * 1024 * 1024 + 1), {status: 200}),
    () => new Response(null, {status: 200}),
  ]) {
    let calls = 0;
    const client = D.githubClient(ENV, async () => { calls++; return response(); });
    await assert.rejects(client('/git/ref/heads/main'), /GitHub/); assert.equal(calls, 1);
  }
});

test('model-supplied titles, summaries, and manual checks cannot send mentions or inject active links', async t => {
  const value = proposal({title: '@everyone [link](https://evil.invalid/) <b>Title</b>',
    summary: '@kscot101 **Claim** [click](https://evil.invalid/) <script>bad</script>\n# Heading',
    manualChecks: ['@someone inspect <img> https://evil.invalid/ and #123']});
  const f = fixture(t, value), s = server(f); await publish(f, s);
  const create = s.writes().find(call => call.route === '/pulls').body;
  assert.ok(!create.title.includes('@')); assert.ok(!create.body.includes('@'));
  assert.ok(!create.title.includes('https://evil')); assert.ok(!create.body.includes('https://evil'));
  assert.ok(!create.body.includes('<script>')); assert.ok(!create.body.includes('<img>'));
  assert.match(create.body, /https:\/\/github\.com\/kscot101\/Gridiron-Pulse\/actions\/runs\/12345678/);
  assert.ok(create.body.includes('＠kscot101')); assert.ok(create.body.includes('https∶//evil.invalid/'));
});

test('publisher handles candidate JavaScript only as text and never executes it', async t => {
  const marker = '__gridironPublisherCandidateExecuted';
  assert.equal(globalThis[marker], undefined);
  const f = fixture(t, proposal({taskId: 'consistency', changes: [{path: 'assets/homepage-feed.js', search: '  function paint(snapshot){', replace: '  function paint(snapshot){\n    globalThis.' + marker + ' = true;'}]}));
  const s = server(f); assert.equal((await publish(f, s)).status, 'published');
  assert.equal(globalThis[marker], undefined);
});

test('publication requires GitHub to confirm a draft with the expected head and base', async t => {
  const f = fixture(t);
  for (const pullResult of [{number: 42, draft: false, head: {ref: 'bot/improvement-12345678-1'}, base: {ref: 'main'}},
    {number: 42, draft: true, head: {ref: 'other'}, base: {ref: 'main'}}, {number: 42, draft: true, head: {ref: 'bot/improvement-12345678-1'}, base: {ref: 'other'}}]) {
    const s = server(f, {pullResult});
    await assert.rejects(publish(f, s), /confirm a draft/);
    assert.equal(s.writes().filter(call => call.route === '/pulls').length, 1);
    assert.equal(s.writes().at(-1).body.draft, true);
  }
});
