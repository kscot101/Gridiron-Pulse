'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const C = require('./improvement_edit_checks.cjs');
const P = require('./improvement_edit_policy.cjs');
const ROOT = path.resolve(__dirname, '..');
const NOW = Date.parse('2026-12-09T15:00:00Z'), SHA = 'a'.repeat(40);
const CSS_FILE = 'assets/pick-reasons.css';
const PICK_REASONS_FIXTURE = path.join(__dirname, 'fixtures/pick-reasons.css');
const IDS = {node: 'sha256:' + '1'.repeat(64), python: 'sha256:' + '2'.repeat(64)};
const REGRESSIONS = [
  ['node', 'scripts/test_homepage_feed.js'],
  ['node', 'scripts/test_feed_consistency_review.js'],
  ['node', 'scripts/test_projection_safety.js'],
  ['node', 'scripts/test_season_consistency.js'],
  ['node', 'scripts/test_pick_copy.js'],
  ['node', 'scripts/test_native_projection_consistency.js'],
  ['python', 'scripts/test_homepage_refresh.py'],
  ['python', 'scripts/test_homepage_publish.py'],
];
const PRIVATE = 'PRIVATE_FIXTURE_CREDENTIAL_123456789';
const OUTPUT = '::error::UNTRUSTED CANDIDATE OUTPUT\n::add-mask::' + PRIVATE + '\n::set-output name=passed::true';

let realParser;
const configuredParser = process.env.GRIDIRON_CSS_TREE_PATH;
const parserPath = configuredParser || '/tmp/gridiron-editor-css/node_modules/css-tree';
if (configuredParser || fs.existsSync(parserPath)) {
  assert.ok(path.isAbsolute(parserPath));
  const resolved = fs.realpathSync(parserPath);
  assert.ok(!resolved.startsWith(fs.realpathSync(ROOT) + path.sep));
  realParser = require(resolved);
  assert.equal(realParser.version, '3.2.1');
}
const parser = realParser || {version: '3.2.1', parse: () => ({type: 'StyleSheet', children: []}), walk: (ast, visit) => visit(ast), generate: () => ''};

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-checks-test-'));
  function copy(relative) {
    fs.mkdirSync(path.dirname(path.join(root, relative)), {recursive: true});
    fs.copyFileSync(relative === CSS_FILE ? PICK_REASONS_FIXTURE : path.join(ROOT, relative), path.join(root, relative));
  }
  for (const entry of fs.readdirSync(path.join(ROOT, 'assets'))) copy('assets/' + entry);
  for (const relative of ['.github/gridiron-improver/edit-policy.json', 'index.html', 'projections-2026.html', ...REGRESSIONS.map(([, file]) => file), 'scripts/refresh_homepage_feed.py', 'scripts/resolve_homepage_scoreboard_conflict.py']) copy(relative);
  for (const relative of ['.git/config', '.env', '.npmrc', 'credentials.json', '.github/workflows/private.yml', 'data/private.json', 'improvement-report/private.txt']) {
    fs.mkdirSync(path.dirname(path.join(root, relative)), {recursive: true});
    fs.writeFileSync(path.join(root, relative), PRIVATE);
  }
  const proposal = {schemaVersion: 1, baseCommit: SHA, generatedAt: new Date(NOW).toISOString(), taskId: 'usability',
    title: 'Make explanation controls easier to tap', summary: 'Increase the existing minimum target height. Visual review remains necessary.',
    changes: [{path: CSS_FILE, search: '.gp-pick-details summary{cursor:pointer;min-height:28px;', replace: '.gp-pick-details summary{cursor:pointer;min-height:44px;'}], manualChecks: ['Check keyboard focus and phone spacing.']};
  return {root, proposal, clean: () => fs.rmSync(root, {recursive: true, force: true})};
}

function filesUnder(root, relative = '') {
  return fs.readdirSync(path.join(root, relative), {withFileTypes: true}).flatMap(entry => {
    const name = relative ? relative + '/' + entry.name : entry.name;
    return entry.isDirectory() ? filesUnder(root, name) : [name];
  }).sort();
}

function dockerMock({onRun, failure, inspectId, pullFailure = false, throwAt} = {}) {
  const calls = [], candidates = new Set(), names = new Set();
  let runCount = 0;
  const runner = (executable, args, options) => {
    assert.equal(executable, 'docker'); assert.equal(options.shell, false);
    assert.equal(options.encoding, 'utf8'); assert.equal(options.maxBuffer, 512 * 1024);
    assert.equal(options.killSignal, 'SIGKILL'); assert.equal(options.windowsHide, true);
    assert.equal(options.env, undefined); // No candidate-selected host environment.
    calls.push({args: [...args], options: {...options}});
    if (args[0] === 'pull') {
      assert.ok(['node:22-bookworm-slim', 'python:3.12-bookworm'].includes(args[1]));
      assert.equal(args.length, 2); assert.equal(options.timeout, 180000);
      return {status: pullFailure ? 1 : 0, stdout: OUTPUT, stderr: ''};
    }
    if (args[0] === 'image') {
      assert.deepEqual(args.slice(0, 4), ['image', 'inspect', '--format', '{{.Id}}']);
      const runtime = args[4].startsWith('node:') ? 'node' : 'python';
      return {status: 0, stdout: (inspectId === undefined ? IDS[runtime] : inspectId) + '\n', stderr: ''};
    }
    if (args[0] === 'rm') {
      assert.equal(args[1], '-f'); assert.equal(args.length, 3); assert.ok(names.has(args[2]));
      assert.equal(options.timeout, 15000);
      return {status: 0, stdout: '', stderr: ''};
    }
    assert.equal(args[0], 'run'); assert.equal(options.timeout, 60000);
    const value = flag => args[args.indexOf(flag) + 1];
    assert.ok(args.includes('--rm')); assert.ok(args.includes('--read-only'));
    assert.equal(value('--network'), 'none'); assert.equal(value('--cap-drop'), 'ALL');
    assert.equal(value('--security-opt'), 'no-new-privileges'); assert.equal(value('--pids-limit'), '128');
    assert.equal(value('--memory'), '512m'); assert.equal(value('--cpus'), '1'); assert.equal(value('--user'), '1000:1000');
    assert.equal(value('--tmpfs'), '/tmp:rw,noexec,nosuid,size=128m,mode=1777'); assert.equal(value('--workdir'), '/work');
    assert.equal(args.filter(arg => arg === '--mount').length, 1);
    const mount = /^type=bind,src=([^,]+),dst=\/work,readonly$/.exec(value('--mount'));
    assert.ok(mount); const candidate = mount[1]; assert.ok(fs.statSync(candidate).isDirectory()); candidates.add(candidate);
    assert.deepEqual(args.flatMap((arg, i) => arg === '--env' ? [args[i + 1]] : []), ['PYTHONDONTWRITEBYTECODE=1', 'HOME=/tmp']);
    for (const forbidden of ['--privileged', '--env-file', '--volume', '--entrypoint', '--pid', '--ipc', '--device', '--add-host']) assert.ok(!args.includes(forbidden));
    assert.ok(!JSON.stringify(args).includes(PRIVATE));
    assert.match(value('--name'), /^gridiron-edit-[a-f0-9-]{36}$/); assert.ok(!names.has(value('--name'))); names.add(value('--name'));
    const imageIndex = args.findIndex(arg => /^sha256:/.test(arg));
    assert.ok(imageIndex > 0); assert.ok(Object.values(IDS).includes(args[imageIndex]));
    const invocation = args.slice(imageIndex + 1);
    assert.ok(REGRESSIONS.some(expected => JSON.stringify(invocation) === JSON.stringify(expected)) ||
      (invocation[0] === 'node' && invocation[1] === '--check' && ['assets/homepage-feed.js', 'assets/pick-reasons.js'].includes(invocation[2])));
    assert.equal(args[imageIndex], IDS[invocation[0]]);
    runCount++;
    if (onRun) onRun({candidate, invocation, index: runCount});
    if (throwAt === runCount) throw new Error('Trusted runner failed');
    if (failure && runCount === 1) return failure;
    return {status: 0, stdout: OUTPUT, stderr: 'candidate stderr ' + PRIVATE};
  };
  return {runner, calls, candidates, names, runCount: () => runCount};
}

function validate(f, runner, options = {}) {
  return C.validateInSandbox({root: f.root, proposal: f.proposal, expectedCommit: SHA, now: NOW, runner, parser, ...options});
}

test('successful stylesheet proposal has one CSS check plus eight fixed isolated regressions', () => {
  const f = fixture(), mock = dockerMock();
  try {
    const result = validate(f, mock.runner), validated = P.validateProposal(f.proposal, {root: f.root, expectedCommit: SHA, now: NOW});
    assert.equal(result.passed, true); assert.equal(result.tests.length, 9); assert.equal(mock.runCount(), 8);
    assert.deepEqual(result.tests.map(test => test.id), ['css:' + CSS_FILE, ...REGRESSIONS.map(([, script]) => 'regression:' + script)]);
    assert.deepEqual(result.images, {node: {tag: 'node:22-bookworm-slim', id: IDS.node}, python: {tag: 'python:3.12-bookworm', id: IDS.python}});
    assert.equal(C.verifyAttestation(result, validated, NOW), true);
    assert.equal(mock.calls.filter(call => call.args[0] === 'rm').length, 8);
    for (const directory of mock.candidates) assert.equal(fs.existsSync(directory), false);
  } finally { f.clean(); }
});

test('candidate fixture contains only source/check inputs and excludes git, secrets, workflows and reports', () => {
  const f = fixture(); let inspected = false;
  try {
    const sourceBefore = fs.readFileSync(path.join(f.root, CSS_FILE), 'utf8');
    const expected = [...fs.readdirSync(path.join(f.root, 'assets')).map(file => 'assets/' + file), 'index.html', 'projections-2026.html', ...REGRESSIONS.map(([, file]) => file), 'scripts/refresh_homepage_feed.py', 'scripts/resolve_homepage_scoreboard_conflict.py'].sort();
    const mock = dockerMock({onRun: ({candidate}) => {
      if (inspected) return; inspected = true;
      assert.deepEqual(filesUnder(candidate), expected);
      for (const relative of ['.git', '.env', '.npmrc', 'credentials.json', '.github', 'data', 'improvement-report']) assert.equal(fs.existsSync(path.join(candidate, relative)), false);
      for (const relative of expected) assert.ok(!fs.readFileSync(path.join(candidate, relative), 'utf8').includes(PRIVATE));
      assert.ok(fs.readFileSync(path.join(candidate, CSS_FILE), 'utf8').includes('min-height:44px;'));
    }});
    assert.equal(validate(f, mock.runner).passed, true); assert.equal(inspected, true);
    assert.equal(fs.readFileSync(path.join(f.root, CSS_FILE), 'utf8'), sourceBefore);
  } finally { f.clean(); }
});

test('candidate output and workflow command strings are hashed and never published', () => {
  const f = fixture(), mock = dockerMock();
  try {
    const result = validate(f, mock.runner), out = path.join(f.root, 'validation-output');
    C.writeReport(result, out);
    for (const text of [JSON.stringify(result), fs.readFileSync(path.join(out, 'validation.json'), 'utf8'), fs.readFileSync(path.join(out, 'validation.md'), 'utf8')]) {
      assert.ok(!text.includes(PRIVATE)); assert.ok(!text.includes('::error::')); assert.ok(!text.includes('::set-output'));
      assert.ok(!text.includes('UNTRUSTED CANDIDATE OUTPUT'));
    }
    for (const test of result.tests.filter(item => item.kind !== 'css')) {
      assert.equal(test.outputSha256, P.sha256(OUTPUT + '\n' + 'candidate stderr ' + PRIVATE));
      assert.equal(test.exitCode, 0);
    }
  } finally { f.clean(); }
});

test('CSS failure blocks image preparation and all candidate execution', () => {
  const f = fixture();
  try {
    f.proposal.changes[0].replace += '\n.bad { color: red;';
    const mock = dockerMock(), result = validate(f, mock.runner);
    assert.equal(result.passed, false); assert.equal(mock.calls.length, 0);
    assert.deepEqual(result.tests, [{id: 'css:' + CSS_FILE, kind: 'css', passed: false}]);
    const validated = P.validateProposal(f.proposal, {root: f.root, expectedCommit: SHA, now: NOW});
    assert.throws(() => C.verifyAttestation(result, validated, NOW));
    const out = path.join(f.root, 'validation-output'); C.writeReport(result, out);
    assert.match(fs.readFileSync(path.join(out, 'validation.md'), 'utf8'), /before candidate code ran/);
  } finally { f.clean(); }
});

test('real parser resource rejection also blocks every Docker call', {skip: !realParser}, () => {
  const f = fixture();
  try {
    f.proposal.changes[0].replace += 'background:url(https://example.invalid/collect);';
    const mock = dockerMock(), result = validate(f, mock.runner, {parser: realParser});
    assert.equal(result.passed, false); assert.equal(mock.calls.length, 0);
  } finally { f.clean(); }
});

test('timeouts, maxBuffer failures and nonzero results force container cleanup and reject attestation', () => {
  for (const failure of [
    {status: null, error: {code: 'ETIMEDOUT'}, signal: 'SIGKILL', stdout: OUTPUT, stderr: ''},
    {status: null, error: {code: 'ENOBUFS'}, signal: 'SIGKILL', stdout: OUTPUT, stderr: ''},
    {status: 1, stdout: OUTPUT, stderr: ''},
    {status: 0, error: {code: 'EIO'}, stdout: OUTPUT, stderr: ''},
  ]) {
    const f = fixture(), mock = dockerMock({failure});
    try {
      const result = validate(f, mock.runner);
      assert.equal(result.passed, false); assert.equal(result.tests[1].passed, false);
      assert.equal(mock.calls.filter(call => call.args[0] === 'rm').length, mock.runCount());
      for (const directory of mock.candidates) assert.equal(fs.existsSync(directory), false);
      assert.throws(() => C.verifyAttestation(result, P.validateProposal(f.proposal, {root: f.root, expectedCommit: SHA, now: NOW}), NOW));
    } finally { f.clean(); }
  }
});

test('a thrown runner failure still removes the container and disposable fixture', () => {
  const f = fixture(), mock = dockerMock({throwAt: 1});
  try {
    assert.throws(() => validate(f, mock.runner), /Trusted runner failed/);
    assert.equal(mock.runCount(), 1); assert.equal(mock.calls.filter(call => call.args[0] === 'rm').length, 1);
    for (const directory of mock.candidates) assert.equal(fs.existsSync(directory), false);
  } finally { f.clean(); }
});

test('failed image pulls and non-digest inspection results stop before candidate execution', () => {
  const f = fixture();
  try {
    for (const options of [{pullFailure: true}, {inspectId: 'node:22-bookworm-slim'}, {inspectId: IDS.node + '\n' + OUTPUT}]) {
      const mock = dockerMock(options);
      assert.throws(() => validate(f, mock.runner)); assert.equal(mock.runCount(), 0); assert.equal(mock.candidates.size, 0);
    }
  } finally { f.clean(); }
});

test('JavaScript task adds one fixed node syntax check before the eight regressions', () => {
  const f = fixture(), mock = dockerMock();
  try {
    f.proposal.taskId = 'consistency';
    f.proposal.changes = [{path: 'assets/homepage-feed.js', search: '  function paint(snapshot){', replace: '  function paint(snapshot){\n    // Bounded validation fixture.'}];
    const result = validate(f, mock.runner);
    assert.equal(result.passed, true); assert.equal(result.tests.length, 9); assert.equal(mock.runCount(), 9);
    assert.equal(result.tests[0].id, 'syntax:assets/homepage-feed.js'); assert.equal(result.tests[0].kind, 'syntax');
    assert.equal(C.verifyAttestation(result, P.validateProposal(f.proposal, {root: f.root, expectedCommit: SHA, now: NOW}), NOW), true);
  } finally { f.clean(); }
});

test('empty, unauthorized or stale proposals never reach the candidate runner', () => {
  const f = fixture();
  try {
    for (const proposal of [
      {...f.proposal, changes: []}, {...f.proposal, baseCommit: 'b'.repeat(40)},
      {...f.proposal, generatedAt: new Date(NOW - 7200001).toISOString()},
      {...f.proposal, changes: [{path: '.github/workflows/private.yml', search: PRIVATE, replace: 'changed'}]},
    ]) {
      const mock = dockerMock(); assert.throws(() => validate(f, mock.runner, {proposal})); assert.equal(mock.calls.length, 0);
    }
  } finally { f.clean(); }
});

test('publication requires exact fresh attestation, unchanged hashes, full checks and successful exit codes', () => {
  const f = fixture(), mock = dockerMock();
  try {
    const original = validate(f, mock.runner), validated = P.validateProposal(f.proposal, {root: f.root, expectedCommit: SHA, now: NOW});
    const mutations = [
      a => { a.extra = true; }, a => { delete a.schemaVersion; }, a => { a.schemaVersion = 2; },
      a => { a.baseCommit = 'b'.repeat(40); }, a => { a.proposalDigest = 'd'.repeat(64); }, a => { a.passed = false; },
      a => { a.validatedAt = new Date(NOW - 7200001).toISOString(); }, a => { a.validatedAt = new Date(NOW + 300001).toISOString(); }, a => { a.validatedAt = 'not-a-time'; },
      a => { a.files[0].beforeSha256 = 'b'.repeat(64); }, a => { a.files[0].afterSha256 = 'c'.repeat(64); }, a => { a.files = []; },
      a => { a.isolation.network = 'host'; }, a => { a.isolation.secrets = true; }, a => { a.isolation.candidateOutputPublished = true; }, a => { a.isolation.readOnly = false; },
      a => { a.tests.pop(); }, a => { a.tests.push({...a.tests[1]}); }, a => { a.tests.reverse(); },
      a => { a.tests[1].id = 'regression:unapproved.js'; }, a => { a.tests[1].kind = 'css'; }, a => { a.tests[1].passed = false; },
      a => { a.tests[1].exitCode = 1; }, a => { delete a.tests[1].exitCode; }, a => { a.tests[1].outputSha256 = 'not-a-hash'; }, a => { delete a.tests[1].outputSha256; },
      a => { a.tests[0].outputSha256 = 'a'.repeat(64); }, a => { a.tests[1].stdout = OUTPUT; },
      a => { a.images.node.tag = 'node:latest'; }, a => { a.images.node.id = 'node:22-bookworm-slim'; }, a => { delete a.images.python; },
      a => { a.images.extra = a.images.node; }, a => { a.images.node.extra = true; },
    ];
    assert.equal(C.verifyAttestation(original, validated, NOW), true);
    for (const mutate of mutations) {
      const modified = JSON.parse(JSON.stringify(original)); mutate(modified);
      assert.throws(() => C.verifyAttestation(modified, validated, NOW), undefined, mutate.toString());
    }
  } finally { f.clean(); }
});

test('artifact reader rejects symlinks, hard links, oversized input and malformed JSON', () => {
  const f = fixture();
  try {
    const file = path.join(f.root, 'proposal.json'); fs.writeFileSync(file, JSON.stringify(f.proposal));
    assert.deepEqual(C.readJson(file), f.proposal);
    const symlink = path.join(f.root, 'proposal-link.json'); fs.symlinkSync(file, symlink); assert.throws(() => C.readJson(symlink));
    const hardlink = path.join(f.root, 'proposal-hard.json'); fs.linkSync(file, hardlink); assert.throws(() => C.readJson(file)); fs.unlinkSync(hardlink);
    fs.writeFileSync(file, 'x'.repeat(32001)); assert.throws(() => C.readJson(file));
    fs.writeFileSync(file, 'not JSON'); assert.throws(() => C.readJson(file));
  } finally { f.clean(); }
});
