'use strict';

// This trusted module applies bounded text edits; it never executes a proposal.
// Workflow/publisher code must load it from the trusted base, not a candidate PR.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {TextDecoder} = require('node:util');

const POLICY_PATH = '.github/gridiron-improver/edit-policy.json';
const CAPS = Object.freeze({
  maxFiles: 2, maxChanges: 4, maxChangedBytes: 8000, maxSourceBytes: 262144,
  maxProposalBytes: 32000, maxTitleBytes: 120, maxSummaryBytes: 3000,
  maxManualChecks: 8, maxManualCheckBytes: 500, maxAgeMs: 7200000, maxFutureMs: 300000,
});
// The manifest documents the policy; these bounds prevent it from widening the
// editor's access accidentally. Changes to scopes require review of this module.
const SCOPES = Object.freeze({
  consistency: [{path: 'assets/homepage-feed.js', start: '  function paint(snapshot){', end: '  function renderResults(snapshot){', context: 'editable'}],
  analytics: [{path: 'assets/pick-reasons.js', start: '  function describe(', end: '  function hydrate(', context: 'full'}],
  usability: [{path: 'assets/homepage-responsive.css', context: 'full'}, {path: 'assets/pick-reasons.css', context: 'full'}],
});
const validatedObjects = new WeakMap();
const utf8 = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const bytes = value => Buffer.byteLength(value, 'utf8');
const fail = message => { throw new Error(message); };

function assertObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(`${label}: expected a plain object`);
  if (Object.getOwnPropertySymbols(value).length) fail(`${label}: unexpected symbol fields`);
  for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
    if (!Object.hasOwn(descriptor, 'value') || !descriptor.enumerable) fail(`${label}: accessors and hidden fields are not allowed`);
  }
}

function exactKeys(value, keys, label) {
  assertObject(value, label);
  const actual = Object.getOwnPropertyNames(value).sort(), expected = [...keys].sort();
  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index])) {
    fail(`${label}: missing or unexpected fields`);
  }
}

function denseArray(value, maxLength, label) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > maxLength || Object.getOwnPropertySymbols(value).length ||
      Object.getOwnPropertyNames(value).length !== value.length + 1) fail(`${label}: invalid array or too many items`);
  for (let i = 0; i < value.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) fail(`${label}: sparse arrays and accessors are not allowed`);
  }
}

function scalarString(value, label, maxBytes, nonblank = false) {
  if (typeof value !== 'string' || value.includes('\0')) fail(`${label}: expected text without NUL`);
  // Buffer.from() silently substitutes unpaired UTF-16 surrogates. Reject them
  // before hashing so the proposal and written UTF-8 bytes cannot disagree.
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) fail(`${label}: invalid Unicode`);
    } else if (code >= 0xdc00 && code <= 0xdfff) fail(`${label}: invalid Unicode`);
  }
  if (bytes(value) > maxBytes) fail(`${label}: exceeds byte limit`);
  if (nonblank && !value.trim()) fail(`${label}: cannot be blank`);
  return value;
}

function canonicalJson(value) {
  const active = new Set();
  function visit(item, depth) {
    if (depth > 64) fail('canonical JSON: excessive nesting');
    if (item === null || typeof item === 'boolean') return item;
    if (typeof item === 'string') return scalarString(item, 'canonical JSON string', Number.MAX_SAFE_INTEGER);
    if (typeof item === 'number' && Number.isFinite(item)) return item;
    if (typeof item !== 'object' || active.has(item)) fail('canonical JSON: invalid or cyclic value');
    active.add(item);
    let result;
    if (Array.isArray(item)) {
      denseArray(item, Number.MAX_SAFE_INTEGER, 'canonical JSON array');
      result = item.map(child => visit(child, depth + 1));
    } else {
      assertObject(item, 'canonical JSON object');
      result = Object.create(null);
      for (const key of Object.keys(item).sort()) result[key] = visit(item[key], depth + 1);
    }
    active.delete(item);
    return result;
  }
  return JSON.stringify(visit(value, 0));
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function deepFreeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function safeRelative(relative) {
  scalarString(relative, 'path', 240, true);
  if (relative.startsWith('/') || relative.includes('\\') || /[\x00-\x1f\x7f]/.test(relative) ||
      relative.split('/').some(part => !part || part === '.' || part === '..') ||
      !/^[a-zA-Z0-9._/-]+$/.test(relative)) fail('path: traversal or unsupported path');
  return relative;
}

function realRoot(root) {
  if (typeof root !== 'string' || !root) fail('root: directory is required');
  const absolute = path.resolve(root), stat = fs.lstatSync(absolute);
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('root: must be a regular directory without a symlink');
  return fs.realpathSync(absolute);
}

function checkedPath(root, relative) {
  safeRelative(relative);
  const parts = relative.split('/');
  let current = root;
  for (let index = 0; index < parts.length; index++) {
    current = path.join(current, parts[index]);
    const stat = fs.lstatSync(current);
    if (stat.isSymbolicLink()) fail('file: symlinks are not allowed');
    if (index < parts.length - 1 ? !stat.isDirectory() : !stat.isFile()) fail('file: expected a regular file and directories');
  }
  const resolved = fs.realpathSync(current);
  if (!resolved.startsWith(root + path.sep)) fail('file: outside root');
  return current;
}

function openSafe(root, relative, flags, limit) {
  const filename = checkedPath(root, relative);
  const fd = fs.openSync(filename, flags | fs.constants.O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd), pathStat = fs.lstatSync(checkedPath(root, relative));
    if (!stat.isFile() || stat.nlink !== 1 || stat.dev !== pathStat.dev || stat.ino !== pathStat.ino) fail('file: changed, nonregular, or hard-linked file');
    if (stat.size > limit) fail('file: exceeds byte limit');
    return {fd, filename, stat};
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

function readDescriptor(fd, limit) {
  const raw = fs.readFileSync(fd);
  if (raw.length > limit) fail('file: exceeds byte limit');
  let content;
  try { content = utf8.decode(raw); } catch { fail('file: invalid UTF-8'); }
  scalarString(content, 'file', limit);
  return content;
}

function readSafe(root, relative, limit) {
  const opened = openSafe(root, relative, fs.constants.O_RDONLY, limit);
  try { return readDescriptor(opened.fd, limit); } finally { fs.closeSync(opened.fd); }
}

function loadPolicy(root) {
  const rootPath = realRoot(root);
  let policy;
  try { policy = JSON.parse(readSafe(rootPath, POLICY_PATH, 32000)); } catch (error) { fail(`policy: ${error.message}`); }
  exactKeys(policy, ['schemaVersion', 'limits', 'tasks'], 'policy');
  if (policy.schemaVersion !== 1) fail('policy: unsupported schema version');
  exactKeys(policy.limits, Object.keys(CAPS), 'policy limits');
  for (const [name, ceiling] of Object.entries(CAPS)) {
    if (!Number.isSafeInteger(policy.limits[name]) || policy.limits[name] < 1 || policy.limits[name] > ceiling) fail(`policy: invalid ${name}`);
  }
  exactKeys(policy.tasks, Object.keys(SCOPES), 'policy tasks');
  for (const [taskId, scopes] of Object.entries(SCOPES)) {
    const task = policy.tasks[taskId];
    exactKeys(task, ['goal', 'files'], `policy ${taskId}`);
    scalarString(task.goal, 'policy goal', 2000, true);
    denseArray(task.files, scopes.length, 'policy files');
    if (task.files.length !== scopes.length) fail('policy: missing file scope');
    for (let index = 0; index < scopes.length; index++) {
      exactKeys(task.files[index], Object.keys(scopes[index]), 'policy file');
      if (canonicalJson(task.files[index]) !== canonicalJson(scopes[index])) fail('policy: file scope cannot be widened or changed');
    }
  }
  return deepFreeze(policy);
}

function scopeRange(content, scope) {
  if (!Object.hasOwn(scope, 'start')) return {start: 0, end: content.length};
  const start = content.indexOf(scope.start), end = content.indexOf(scope.end);
  if (start < 0 || end <= start || content.indexOf(scope.start, start + 1) !== -1 || content.indexOf(scope.end, end + 1) !== -1) {
    fail('scope: markers must appear exactly once in the expected order');
  }
  return {start, end};
}

function taskContext(root, taskId) {
  const policy = loadPolicy(root), rootPath = realRoot(root);
  if (!Object.hasOwn(policy.tasks, taskId)) fail('taskId: not approved');
  const task = policy.tasks[taskId];
  const files = task.files.map(scope => {
    const source = readSafe(rootPath, scope.path, policy.limits.maxSourceBytes), range = scopeRange(source, scope);
    const editableContent = source.slice(range.start, range.end);
    return {path: scope.path, content: scope.context === 'editable' ? editableContent : source, editableContent};
  });
  return {taskId, goal: task.goal, files};
}

function validatedTime(value, now, limits) {
  scalarString(value, 'generatedAt', 30);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) fail('generatedAt: canonical UTC ISO timestamp required');
  const at = Date.parse(value);
  if (!Number.isFinite(at) || new Date(at).toISOString() !== (value.length === 20 ? value.slice(0, -1) + '.000Z' : value)) fail('generatedAt: invalid date');
  if (!Number.isFinite(now)) fail('now: invalid clock');
  if (now - at > limits.maxAgeMs) fail('generatedAt: stale proposal');
  if (at - now > limits.maxFutureMs) fail('generatedAt: future proposal');
}

function validateProposal(input, {root, expectedCommit, now = Date.now()} = {}) {
  const policy = loadPolicy(root), limits = policy.limits, rootPath = realRoot(root);
  exactKeys(input, ['schemaVersion', 'baseCommit', 'generatedAt', 'taskId', 'title', 'summary', 'changes', 'manualChecks'], 'proposal');
  if (input.schemaVersion !== 1) fail('proposal: unsupported schema version');
  if (typeof expectedCommit !== 'string' || !/^[a-f0-9]{40}$/.test(expectedCommit)) fail('expectedCommit: full lowercase commit required');
  if (typeof input.baseCommit !== 'string' || !/^[a-f0-9]{40}$/.test(input.baseCommit) || input.baseCommit !== expectedCommit) fail('baseCommit: stale or mismatched commit');
  validatedTime(input.generatedAt, now, limits);
  if (typeof input.taskId !== 'string' || !Object.hasOwn(policy.tasks, input.taskId)) fail('taskId: not approved');
  scalarString(input.title, 'title', limits.maxTitleBytes, true);
  if (/[\r\n]/.test(input.title)) fail('title: must be a single line');
  scalarString(input.summary, 'summary', limits.maxSummaryBytes, true);
  denseArray(input.manualChecks, limits.maxManualChecks, 'manualChecks');
  for (const check of input.manualChecks) scalarString(check, 'manualCheck', limits.maxManualCheckBytes, true);
  denseArray(input.changes, limits.maxChanges, 'changes');
  const task = policy.tasks[input.taskId], grouped = new Map();
  let changedBytes = 0;
  for (const change of input.changes) {
    exactKeys(change, ['path', 'search', 'replace'], 'change');
    safeRelative(change.path);
    const scope = task.files.find(file => file.path === change.path);
    if (!scope) fail('change path: not approved for this task');
    scalarString(change.search, 'search', limits.maxChangedBytes);
    scalarString(change.replace, 'replace', limits.maxChangedBytes);
    if (!change.search.length) fail('search: cannot be empty');
    if (change.search === change.replace) fail('replace: must change the search text');
    changedBytes += bytes(change.search) + bytes(change.replace);
    if (changedBytes > limits.maxChangedBytes) fail('changes: combined byte limit exceeded');
    if (!grouped.has(change.path)) grouped.set(change.path, {scope, changes: []});
    grouped.get(change.path).changes.push(change);
  }
  if (grouped.size > limits.maxFiles) fail('changes: too many files');
  const canonical = canonicalJson(input);
  if (bytes(canonical) > limits.maxProposalBytes) fail('proposal: exceeds byte limit');
  // A private immutable copy means caller mutation cannot change a validated edit.
  const proposal = JSON.parse(canonical), files = [];
  for (const [relative, group] of grouped) {
    const before = readSafe(rootPath, relative, limits.maxSourceBytes), range = scopeRange(before, group.scope);
    const edits = group.changes.map(change => {
      const start = before.indexOf(change.search);
      if (start < 0) fail('search: exact text not found in baseline');
      if (before.indexOf(change.search, start + 1) !== -1) fail('search: ambiguous text in baseline');
      const end = start + change.search.length;
      if (start < range.start || end > range.end) fail('change: outside approved editable scope');
      return {start, end, replace: change.replace};
    }).sort((a, b) => a.start - b.start);
    for (let index = 1; index < edits.length; index++) {
      if (edits[index].start < edits[index - 1].end) fail('changes: overlapping baseline ranges');
    }
    let after = '', cursor = 0;
    for (const edit of edits) {
      after += before.slice(cursor, edit.start) + edit.replace;
      cursor = edit.end;
    }
    after += before.slice(cursor);
    if (after === before) fail('changes: no effective change to file');
    if (!after.length) fail('changes: cannot empty or delete a file');
    if (bytes(after) > limits.maxSourceBytes) fail('changed file: exceeds byte limit');
    // Preserve unique boundaries, including the starting function signature.
    const afterRange = scopeRange(after, group.scope);
    if (before.slice(0, range.start) !== after.slice(0, afterRange.start) || before.slice(range.end) !== after.slice(afterRange.end)) fail('changes: editable boundaries must be preserved');
    files.push({path: relative, before, after, beforeSha256: sha256(before), afterSha256: sha256(after)});
  }
  files.sort((a, b) => a.path.localeCompare(b.path, 'en'));
  const result = deepFreeze({proposal, files, digest: sha256(canonical)});
  validatedObjects.set(result, {files: result.files, digest: result.digest, maxSourceBytes: limits.maxSourceBytes});
  return result;
}

function applyProposal(validated, targetRoot) {
  const approved = validatedObjects.get(validated);
  if (!approved) fail('apply: requires a result returned by validateProposal in this process');
  const rootPath = realRoot(targetRoot), opened = [];
  try {
    // Preflight every file before any write, so a second-file conflict leaves
    // the first file untouched. Never copy candidate-provided file paths.
    for (const file of approved.files) {
      const descriptor = openSafe(rootPath, file.path, fs.constants.O_RDWR, approved.maxSourceBytes);
      opened.push({...descriptor, file, written: false});
      const current = readDescriptor(descriptor.fd, approved.maxSourceBytes);
      if (current !== file.before || sha256(current) !== file.beforeSha256) fail('apply: baseline changed; revalidate against the current commit');
    }
    for (const entry of opened) {
      const check = fs.lstatSync(checkedPath(rootPath, entry.file.path)), stat = fs.fstatSync(entry.fd);
      if (check.dev !== stat.dev || check.ino !== stat.ino || stat.nlink !== 1 || stat.size !== entry.stat.size ||
          stat.mtimeMs !== entry.stat.mtimeMs || stat.ctimeMs !== entry.stat.ctimeMs) fail('apply: file changed after preflight');
    }
    for (const entry of opened) {
      entry.written = true;
      const output = Buffer.from(entry.file.after, 'utf8');
      let offset = 0;
      while (offset < output.length) {
        const count = fs.writeSync(entry.fd, output, offset, output.length - offset, offset);
        if (!count) fail('apply: incomplete file write');
        offset += count;
      }
      fs.ftruncateSync(entry.fd, output.length);
      fs.fsyncSync(entry.fd);
    }
    return {digest: approved.digest, changedFiles: approved.files.map(file => file.path)};
  } catch (error) {
    for (const entry of opened.filter(item => item.written)) {
      try {
        const original = Buffer.from(entry.file.before, 'utf8');
        let offset = 0;
        while (offset < original.length) {
          const count = fs.writeSync(entry.fd, original, offset, original.length - offset, offset);
          if (!count) break;
          offset += count;
        }
        fs.ftruncateSync(entry.fd, original.length);
        fs.fsyncSync(entry.fd);
      } catch { /* Preserve the original error; the isolated checkout is discarded. */ }
    }
    throw error;
  } finally {
    for (const entry of opened) fs.closeSync(entry.fd);
  }
}

module.exports = {loadPolicy, taskContext, validateProposal, applyProposal, canonicalJson, sha256};
