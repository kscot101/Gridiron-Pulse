'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const P = require('./improvement_edit_policy.cjs');

const REPO = path.resolve(__dirname, '..');
const COMMIT = 'a'.repeat(40), NOW = Date.parse('2026-12-09T12:00:00.000Z');
const FEED = 'assets/homepage-feed.js', REASONS = 'assets/pick-reasons.js';
const CSS = 'assets/homepage-responsive.css', OTHER_CSS = 'assets/pick-reasons.css';
const POLICY = '.github/gridiron-improver/edit-policy.json';
const SOURCES = {
  [FEED]: [
    '// protected feed logic', '  function stamp(){return 1;}',
    '  function paint(snapshot){', '    var message = "Awaiting update";',
    '    var context = "Source timestamp";', '    var overlap = "ABCDE";',
    '    return message + context + overlap;', '  }',
    '  function renderResults(snapshot){', '    return "Protected results";', '  }', '',
  ].join('\n'),
  [REASONS]: [
    '// protected reason validation', '  function validFeed(){return true;}',
    '  function describe(r){', '    return "Recorded games";', '  }',
    '  function details(){return "Details";}',
    '  function hydrate(){return "Protected hydration";}', '',
  ].join('\n'),
  [CSS]: '/* responsive */\n.card { color: #fff; padding: 8px; }\n',
  [OTHER_CSS]: '/* explanations */\n.reason { font-size: 14px; margin: 4px; }\n',
};

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gridiron-edit-policy-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  for (const [relative, content] of Object.entries(SOURCES)) {
    fs.mkdirSync(path.dirname(path.join(root, relative)), {recursive: true});
    fs.writeFileSync(path.join(root, relative), content);
  }
  fs.mkdirSync(path.dirname(path.join(root, POLICY)), {recursive: true});
  fs.copyFileSync(path.join(REPO, POLICY), path.join(root, POLICY));
  return root;
}

function proposal(overrides = {}) {
  return {
    schemaVersion: 1, baseCommit: COMMIT, generatedAt: new Date(NOW).toISOString(),
    taskId: 'consistency', title: 'Clarify saved data status',
    summary: 'Clarify the existing status message without changing feed selection.',
    changes: [{path: FEED, search: '"Awaiting update"', replace: '"Awaiting a verified update"'}],
    manualChecks: ['Read the unavailable-data message on a narrow screen.'],
    ...overrides,
  };
}

const validate = (root, value, options = {}) => P.validateProposal(value, {root, expectedCommit: COMMIT, now: NOW, ...options});
const read = (root, relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const alterPolicy = (root, change) => {
  const value = JSON.parse(read(root, POLICY)); change(value);
  fs.writeFileSync(path.join(root, POLICY), JSON.stringify(value));
};

test('the checked-in policy exposes only the three fixed task scopes', () => {
  const policy = P.loadPolicy(REPO);
  assert.deepEqual(Object.keys(policy.tasks), ['consistency', 'analytics', 'usability']);
  assert.equal(policy.limits.maxFiles, 2);
  assert.equal(policy.limits.maxChanges, 4);
  assert.equal(policy.limits.maxChangedBytes, 8000);
  for (const taskId of Object.keys(policy.tasks)) {
    const context = P.taskContext(REPO, taskId);
    assert.equal(context.taskId, taskId);
    assert.ok(context.goal);
    assert.ok(context.files.every(file => file.content.includes(file.editableContent)));
  }
  const feed = P.taskContext(REPO, 'consistency').files[0];
  assert.equal(feed.content, feed.editableContent);
  assert.ok(feed.content.startsWith('  function paint(snapshot){'));
  assert.ok(!feed.content.includes('  function renderResults(snapshot){'));
  const reasons = P.taskContext(REPO, 'analytics').files[0];
  assert.ok(reasons.content.length > reasons.editableContent.length);
  assert.ok(!reasons.editableContent.includes('  function hydrate('));
});

test('a narrow valid edit is hashed, frozen, and applied with protected text intact', t => {
  const root = fixture(t), value = proposal(), result = validate(root, value);
  assert.equal(result.digest, P.sha256(P.canonicalJson(value)));
  assert.equal(result.files[0].beforeSha256, P.sha256(SOURCES[FEED]));
  assert.equal(result.files[0].afterSha256, P.sha256(result.files[0].after));
  value.changes[0].replace = 'untrusted later mutation';
  assert.throws(() => { result.files[0].after = 'tamper'; }, TypeError);
  assert.throws(() => { result.proposal.changes[0].replace = 'tamper'; }, TypeError);
  const applied = P.applyProposal(result, root);
  assert.deepEqual(applied.changedFiles, [FEED]);
  assert.equal(applied.digest, result.digest);
  assert.equal(read(root, FEED), SOURCES[FEED].replace('"Awaiting update"', '"Awaiting a verified update"'));
  assert.equal(read(root, REASONS), SOURCES[REASONS]);
});

test('independent edits use original offsets regardless of proposal order', t => {
  const root = fixture(t);
  const result = validate(root, proposal({changes: [
    {path: FEED, search: '"Source timestamp"', replace: '"Verified source timestamp"'},
    {path: FEED, search: '"Awaiting update"', replace: '"Waiting"'},
  ]}));
  P.applyProposal(result, root);
  assert.equal(read(root, FEED), SOURCES[FEED].replace('"Awaiting update"', '"Waiting"').replace('"Source timestamp"', '"Verified source timestamp"'));
});

test('replacement text is never searched again by a later change', t => {
  const root = fixture(t);
  const result = validate(root, proposal({changes: [
    {path: FEED, search: '"Awaiting update"', replace: '"Source timestamp"'},
    {path: FEED, search: '"Source timestamp"', replace: '"Verified source timestamp"'},
  ]}));
  assert.match(result.files[0].after, /message = "Source timestamp"/);
  assert.match(result.files[0].after, /context = "Verified source timestamp"/);
  assert.throws(() => validate(root, proposal({changes: [
    {path: FEED, search: '"Awaiting update"', replace: '"Newly inserted"'},
    {path: FEED, search: '"Newly inserted"', replace: '"Chained replacement"'},
  ]})), /not found in baseline/);
});

test('overlapping baseline ranges and duplicate changes are rejected', t => {
  const root = fixture(t);
  for (const changes of [
    [{path: FEED, search: 'ABC', replace: 'abc'}, {path: FEED, search: 'BCD', replace: 'bcd'}],
    [{path: FEED, search: 'ABCDE', replace: 'abcde'}, {path: FEED, search: 'ABCDE', replace: 'abc'}],
  ]) assert.throws(() => validate(root, proposal({changes})), /overlapping/);
});

test('search must be unique in the entire baseline, including overlapping matches', t => {
  const root = fixture(t);
  assert.throws(() => validate(root, proposal({changes: [{path: FEED, search: 'function', replace: 'FUNCTION'}]})), /ambiguous/);
  fs.writeFileSync(path.join(root, FEED), SOURCES[FEED].replace('ABCDE', 'AAAA'));
  assert.throws(() => validate(root, proposal({changes: [{path: FEED, search: 'AAA', replace: 'BBB'}]})), /ambiguous/);
});

test('edits before, after, or across the function scope are rejected', t => {
  const root = fixture(t);
  for (const search of ['// protected feed logic', 'Protected results', '  function renderResults(snapshot){', '  }\n  function renderResults(snapshot){']) {
    assert.throws(() => validate(root, proposal({changes: [{path: FEED, search, replace: 'outside'}]})), /outside approved/);
  }
  assert.throws(() => validate(root, proposal({taskId: 'analytics', changes: [{path: REASONS, search: 'function validFeed()', replace: 'function unsafeFeed()'}]})), /outside approved/);
});

test('editable markers must remain unique and in place', t => {
  const root = fixture(t);
  assert.throws(() => validate(root, proposal({changes: [{path: FEED, search: '  function paint(snapshot){', replace: '  function paintOther(snapshot){'}]})), /markers/);
  assert.throws(() => validate(root, proposal({changes: [{path: FEED, search: '"Awaiting update"', replace: '"  function renderResults(snapshot){"'}]})), /markers/);
  assert.throws(() => validate(root, proposal({changes: [{path: FEED, search: '  function paint(snapshot){', replace: '// moved marker\n  function paint(snapshot){'}]})), /boundaries/);
});

test('analytics may edit its approved explanation region and CSS may edit both approved files', t => {
  const root = fixture(t);
  const analytics = validate(root, proposal({taskId: 'analytics', changes: [{path: REASONS, search: 'Recorded games', replace: 'Recorded games in this sample'}]}));
  assert.equal(analytics.files.length, 1);
  const usability = validate(root, proposal({taskId: 'usability', changes: [
    {path: CSS, search: 'padding: 8px', replace: 'padding: 12px'},
    {path: OTHER_CSS, search: 'font-size: 14px', replace: 'font-size: 16px'},
  ]}));
  assert.equal(usability.files.length, 2);
  P.applyProposal(usability, root);
  assert.match(read(root, CSS), /padding: 12px/);
  assert.match(read(root, OTHER_CSS), /font-size: 16px/);
});

test('main scripts, workflows, data, history, credentials, and another task are excluded', t => {
  const root = fixture(t);
  for (const relative of ['scripts/improvement_edit_policy.cjs', '.github/workflows/daily.yml', 'data/model-history.json', '.env', 'assets/season-consistency.js', CSS, REASONS]) {
    assert.throws(() => validate(root, proposal({changes: [{path: relative, search: 'before', replace: 'after'}]})), /not approved/);
  }
});

test('traversal, absolute, encoded, backslash, and noncanonical paths are rejected', t => {
  const root = fixture(t);
  for (const relative of ['../assets/homepage-feed.js', '/assets/homepage-feed.js', 'assets/../assets/homepage-feed.js', 'assets//homepage-feed.js', 'assets\\homepage-feed.js', './assets/homepage-feed.js', 'assets/%2e%2e/homepage-feed.js', 'C:/assets/homepage-feed.js', 'assets/homepage-feed.js\n']) {
    assert.throws(() => validate(root, proposal({changes: [{path: relative, search: 'before', replace: 'after'}]})), /path/);
  }
});

test('symlinked source files, parent directories, and policy files are rejected', t => {
  for (const mode of ['file', 'directory', 'policy']) {
    const root = fixture(t);
    if (mode === 'file') {
      fs.renameSync(path.join(root, FEED), path.join(root, 'original.js'));
      fs.symlinkSync('../original.js', path.join(root, FEED));
    } else if (mode === 'directory') {
      fs.renameSync(path.join(root, 'assets'), path.join(root, 'original-assets'));
      fs.symlinkSync('original-assets', path.join(root, 'assets'));
    } else {
      fs.renameSync(path.join(root, POLICY), path.join(root, 'policy.json'));
      fs.symlinkSync('../../policy.json', path.join(root, POLICY));
    }
    assert.throws(() => validate(root, proposal()), /symlinks/);
  }
});

test('hard links cannot turn an approved edit into an edit of another file', t => {
  const root = fixture(t);
  fs.linkSync(path.join(root, FEED), path.join(root, 'protected.js'));
  assert.throws(() => validate(root, proposal()), /hard-linked/);
});

test('missing files cannot be created and files cannot be emptied', t => {
  const root = fixture(t);
  fs.unlinkSync(path.join(root, FEED));
  assert.throws(() => validate(root, proposal()), /ENOENT/);
  assert.throws(() => validate(root, proposal({taskId: 'usability', changes: [{path: CSS, search: SOURCES[CSS], replace: ''}]})), /cannot empty/);
});

test('stale or mismatched commits and stale, future, or non-UTC timestamps are rejected', t => {
  const root = fixture(t);
  for (const baseCommit of ['b'.repeat(40), 'abc', null]) assert.throws(() => validate(root, proposal({baseCommit})), /commit/i);
  assert.throws(() => validate(root, proposal(), {expectedCommit: 'abc'}), /expectedCommit/);
  for (const generatedAt of [new Date(NOW - 7200001).toISOString(), new Date(NOW + 300001).toISOString(), '2026-12-09T12:00:00', '2026-12-09T12:00:00+00:00', '2026-02-30T12:00:00.000Z']) {
    assert.throws(() => validate(root, proposal({generatedAt})), /generatedAt/);
  }
  validate(root, proposal({generatedAt: new Date(NOW - 7200000).toISOString()}));
  validate(root, proposal({generatedAt: new Date(NOW + 300000).toISOString()}));
  validate(root, proposal({generatedAt: '2026-12-09T12:00:00Z'}));
});

test('unknown fields, unsupported tasks, schema versions, arrays, and accessors fail closed', t => {
  const root = fixture(t);
  for (const value of [proposal({command: 'anything'}), proposal({schemaVersion: 2}), proposal({taskId: 'balanced'}), proposal({taskId: '__proto__'}), proposal({changes: [{...proposal().changes[0], command: 'anything'}]}), []]) {
    assert.throws(() => validate(root, value), /fields|schema|taskId|object/);
  }
  const value = proposal();
  Object.defineProperty(value, 'summary', {get() { throw new Error('must not invoke accessor'); }, enumerable: true});
  assert.throws(() => validate(root, value), /accessors/);
  const hidden = proposal(); Object.defineProperty(hidden, 'summary', {value: 'hidden', enumerable: false});
  assert.throws(() => validate(root, hidden), /hidden fields/);
  assert.throws(() => validate(root, proposal({manualChecks: new Array(2)})), /array/);
});

test('blank, multiline, oversized, NUL, and invalid Unicode text are rejected', t => {
  const root = fixture(t);
  for (const title of ['', '   ', 'line\nbreak', 'x'.repeat(121), '\0bad', '\ud800', '\udc00']) assert.throws(() => validate(root, proposal({title})), /title/);
  assert.throws(() => validate(root, proposal({summary: 'x'.repeat(3001)})), /summary/);
  assert.throws(() => validate(root, proposal({manualChecks: ['x'.repeat(501)]})), /manualCheck/);
  assert.throws(() => validate(root, proposal({manualChecks: Array(9).fill('Check')})), /manualChecks/);
  assert.throws(() => validate(root, proposal({changes: [{path: FEED, search: '', replace: 'text'}]})), /empty/);
  assert.throws(() => validate(root, proposal({changes: [{path: FEED, search: 'same', replace: 'same'}]})), /must change/);
  assert.throws(() => validate(root, proposal({changes: [{path: FEED, search: '"Awaiting update"', replace: '\ud800'}]})), /Unicode/);
  assert.throws(() => validate(root, proposal({changes: [{path: FEED, search: '"Awaiting update"', replace: 'bad\0text'}]})), /NUL/);
  validate(root, proposal({title: 'Clarify status 🏈'}));
});

test('change, file, UTF-8 byte, source, and total proposal limits are enforced', t => {
  const root = fixture(t);
  assert.throws(() => validate(root, proposal({changes: Array(5).fill(proposal().changes[0])})), /changes/);
  assert.throws(() => validate(root, proposal({changes: [{path: FEED, search: '"Awaiting update"', replace: 'é'.repeat(4000)}]})), /byte limit/);
  alterPolicy(root, policy => { policy.limits.maxFiles = 1; });
  assert.throws(() => validate(root, proposal({taskId: 'usability', changes: [
    {path: CSS, search: 'padding: 8px', replace: 'padding: 12px'},
    {path: OTHER_CSS, search: 'font-size: 14px', replace: 'font-size: 16px'},
  ]})), /too many files/);
  alterPolicy(root, policy => { policy.limits.maxProposalBytes = 100; });
  assert.throws(() => validate(root, proposal()), /proposal: exceeds/);
  fs.writeFileSync(path.join(root, FEED), 'x'.repeat(262145));
  assert.throws(() => P.taskContext(root, 'consistency'), /file: exceeds/);
});

test('source decoding rejects invalid UTF-8 and NUL while preserving a UTF-8 BOM', t => {
  const root = fixture(t);
  for (const content of [Buffer.from([0xc0, 0xaf]), Buffer.from([0xff]), Buffer.from(SOURCES[FEED] + '\0')]) {
    fs.writeFileSync(path.join(root, FEED), content);
    assert.throws(() => validate(root, proposal()), /UTF-8|NUL/);
  }
  fs.writeFileSync(path.join(root, FEED), '\ufeff' + SOURCES[FEED]);
  const result = validate(root, proposal());
  P.applyProposal(result, root);
  assert.deepEqual(fs.readFileSync(path.join(root, FEED)).subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]));
});

test('the manifest cannot widen caps, paths, context, or region boundaries', t => {
  for (const alter of [
    policy => { policy.limits.maxChanges = 5; },
    policy => { policy.limits.extra = 1; },
    policy => { policy.tasks.consistency.files[0].path = 'scripts/main.cjs'; },
    policy => { policy.tasks.consistency.files[0].start = '// protected'; },
    policy => { delete policy.tasks.consistency.files[0].end; },
    policy => { policy.tasks.consistency.files[0].context = 'full'; },
  ]) {
    const root = fixture(t); alterPolicy(root, alter);
    assert.throws(() => P.loadPolicy(root), /policy/);
  }
});

test('apply rejects fabricated or serialized validation results', t => {
  const root = fixture(t), result = validate(root, proposal());
  assert.throws(() => P.applyProposal({...result}, root), /validateProposal/);
  assert.throws(() => P.applyProposal(JSON.parse(JSON.stringify(result)), root), /validateProposal/);
  assert.equal(read(root, FEED), SOURCES[FEED]);
});

test('a changed destination baseline or newly symlinked destination is rejected', t => {
  const root = fixture(t), target = fixture(t), result = validate(root, proposal());
  fs.writeFileSync(path.join(target, FEED), SOURCES[FEED] + '// competing change\n');
  assert.throws(() => P.applyProposal(result, target), /baseline changed/);
  assert.match(read(target, FEED), /competing change/);
  fs.unlinkSync(path.join(target, FEED));
  fs.symlinkSync(path.join(root, FEED), path.join(target, FEED));
  assert.throws(() => P.applyProposal(result, target), /symlinks/);
  assert.equal(read(root, FEED), SOURCES[FEED]);
});

test('all destination files are checked before the first write', t => {
  const root = fixture(t), target = fixture(t);
  const result = validate(root, proposal({taskId: 'usability', changes: [
    {path: CSS, search: 'padding: 8px', replace: 'padding: 12px'},
    {path: OTHER_CSS, search: 'font-size: 14px', replace: 'font-size: 16px'},
  ]}));
  fs.writeFileSync(path.join(target, OTHER_CSS), SOURCES[OTHER_CSS] + '/* changed */\n');
  assert.throws(() => P.applyProposal(result, target), /baseline changed/);
  assert.equal(read(target, CSS), SOURCES[CSS]);
});

test('an approved proposal can be applied to an identical separate checkout once', t => {
  const root = fixture(t), target = fixture(t), result = validate(root, proposal());
  P.applyProposal(result, target);
  assert.equal(read(root, FEED), SOURCES[FEED]);
  assert.equal(read(target, FEED), result.files[0].after);
  assert.throws(() => P.applyProposal(result, target), /baseline changed/);
});

test('empty changes are a valid no-change result with no writes', t => {
  const root = fixture(t), result = validate(root, proposal({changes: [], manualChecks: []}));
  assert.deepEqual(result.files, []);
  assert.deepEqual(P.applyProposal(result, root).changedFiles, []);
  assert.equal(read(root, FEED), SOURCES[FEED]);
});

test('canonical proposal digests ignore object key order but preserve array order', t => {
  const root = fixture(t), value = proposal();
  const reversed = Object.fromEntries(Object.entries(value).reverse());
  assert.equal(validate(root, value).digest, validate(root, reversed).digest);
  assert.equal(P.canonicalJson({z: 1, a: {b: 2, a: 1}}), '{"a":{"a":1,"b":2},"z":1}');
  assert.notEqual(P.sha256(P.canonicalJson(['a', 'b'])), P.sha256(P.canonicalJson(['b', 'a'])));
  assert.throws(() => P.canonicalJson({invalid: undefined}), /invalid/);
  assert.throws(() => P.canonicalJson([NaN]), /invalid/);
});
