#!/usr/bin/env node
'use strict';

// The controller is loaded from the trusted workflow checkout. Candidate code
// runs only in disposable containers; it cannot write this job's attestation.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawnSync} = require('node:child_process');
const {validateProposal, applyProposal, sha256} = require('./improvement_edit_policy.cjs');
const ROOT = path.resolve(__dirname, '..');
const IMAGES = Object.freeze({node: 'node:22-bookworm-slim', python: 'python:3.12-bookworm'});
const TESTS = Object.freeze([
  ['node', 'scripts/test_homepage_feed.js'],
  ['node', 'scripts/test_feed_consistency_review.js'],
  ['node', 'scripts/test_projection_safety.js'],
  ['node', 'scripts/test_season_consistency.js'],
  ['node', 'scripts/test_pick_copy.js'],
  ['node', 'scripts/test_native_projection_consistency.js'],
  ['python', 'scripts/test_homepage_refresh.py'],
  ['python', 'scripts/test_homepage_publish.py'],
].map(([runtime, script]) => Object.freeze({runtime, script})));

function testPlan(validated) {
  return [
    ...validated.files.filter(file => file.path.endsWith('.css')).map(file => ({id: 'css:' + file.path, kind: 'css'})),
    ...validated.files.filter(file => file.path.endsWith('.js')).map(file => ({id: 'syntax:' + file.path, kind: 'syntax', runtime: 'node', args: ['--check', file.path]})),
    ...TESTS.map(test => ({id: 'regression:' + test.script, kind: 'regression', runtime: test.runtime, args: [test.script]})),
  ];
}

function readJson(filename, maxBytes = 32000) {
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > maxBytes) throw new Error('Invalid input artifact');
  const fd = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try { return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(fs.readFileSync(fd))); }
  finally { fs.closeSync(fd); }
}

function copyFile(root, target, relative) {
  if (!/^[a-zA-Z0-9._/-]+$/.test(relative) || relative.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Invalid fixture path');
  const source = path.join(root, relative), stat = fs.lstatSync(source);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 4 * 1024 * 1024 || fs.realpathSync(source) !== source) throw new Error('Invalid source fixture');
  const destination = path.join(target, relative);
  fs.mkdirSync(path.dirname(destination), {recursive: true, mode: 0o755});
  fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(destination, 0o644);
}

function candidateCheckout(root, validated) {
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'gridiron-edit-candidate-'));
  try {
    fs.chmodSync(target, 0o755);
    for (const entry of fs.readdirSync(path.join(root, 'assets'), {withFileTypes: true})) {
      if (!entry.isFile() || !/\.(?:js|css)$/.test(entry.name)) throw new Error('Unexpected asset fixture');
      copyFile(root, target, 'assets/' + entry.name);
    }
    for (const relative of ['index.html', 'projections-2026.html', ...TESTS.map(test => test.script), 'scripts/refresh_homepage_feed.py', 'scripts/resolve_homepage_scoreboard_conflict.py']) copyFile(root, target, relative);
    applyProposal(validated, target);
    return target;
  } catch (error) {
    fs.rmSync(target, {recursive: true, force: true});
    throw error;
  }
}

function command(runner, executable, args, timeout = 60000) {
  // Never echo stdout/stderr: candidate output can contain workflow commands.
  const result = runner(executable, args, {encoding: 'utf8', shell: false, timeout, maxBuffer: 512 * 1024, killSignal: 'SIGKILL', windowsHide: true});
  return {ok: result.status === 0 && !result.error && !result.signal, stdout: result.stdout || '', stderr: result.stderr || '', code: Number.isInteger(result.status) ? result.status : null};
}

function resolveImage(runtime, runner) {
  const tag = IMAGES[runtime];
  if (!tag || !command(runner, 'docker', ['pull', tag], 180000).ok) throw new Error('Could not prepare the trusted test image');
  const inspected = command(runner, 'docker', ['image', 'inspect', '--format', '{{.Id}}', tag]);
  const id = inspected.stdout.trim();
  if (!inspected.ok || !/^sha256:[a-f0-9]{64}$/.test(id)) throw new Error('Could not identify the trusted test image');
  return {tag, id};
}

function dockerArgs(candidate, test, image, name) {
  return ['run', '--rm', '--name', name, '--network', 'none', '--read-only', '--cap-drop', 'ALL',
    '--security-opt', 'no-new-privileges', '--pids-limit', '128', '--memory', '512m', '--cpus', '1',
    '--user', '1000:1000', '--tmpfs', '/tmp:rw,noexec,nosuid,size=128m,mode=1777',
    '--mount', 'type=bind,src=' + candidate + ',dst=/work,readonly', '--workdir', '/work',
    '--env', 'PYTHONDONTWRITEBYTECODE=1', '--env', 'HOME=/tmp', image.id, test.runtime, ...test.args];
}

function runContainer(candidate, test, image, runner) {
  const name = 'gridiron-edit-' + crypto.randomUUID();
  let result;
  try { result = command(runner, 'docker', dockerArgs(candidate, test, image, name), 60000); }
  finally { command(runner, 'docker', ['rm', '-f', name], 15000); }
  return {id: test.id, kind: test.kind, passed: result.ok, exitCode: result.code,
    outputSha256: sha256(result.stdout + '\n' + result.stderr)};
}

function validateInSandbox({root = ROOT, proposal, expectedCommit, now = Date.now(), runner = spawnSync, parser} = {}) {
  const validated = validateProposal(proposal, {root, expectedCommit, now});
  if (!validated.files.length) throw new Error('An empty proposal cannot be tested or published');
  const {checkStyles} = require('./check_improvement_styles.cjs');
  const tests = checkStyles(validated, {parser, root});
  const images = {}, plan = testPlan(validated), fileHashes = validated.files.map(({path, beforeSha256, afterSha256}) => ({path, beforeSha256, afterSha256}));
  let candidate;
  try {
    if (tests.every(test => test.passed)) {
      for (const runtime of ['node', 'python']) images[runtime] = resolveImage(runtime, runner);
      candidate = candidateCheckout(path.resolve(root), validated);
      for (const test of plan.filter(test => test.kind !== 'css')) tests.push(runContainer(candidate, test, images[test.runtime], runner));
    }
  } finally { if (candidate) fs.rmSync(candidate, {recursive: true, force: true}); }
  return {
    schemaVersion: 1, baseCommit: proposal.baseCommit, proposalDigest: validated.digest,
    validatedAt: new Date(now).toISOString(), files: fileHashes,
    isolation: {network: 'none', readOnly: true, secrets: false, candidateOutputPublished: false},
    images, tests, passed: tests.length === plan.length && tests.every(test => test.passed === true),
  };
}

function verifyAttestation(attestation, validated, now = Date.now()) {
  const expected = testPlan(validated), at = Date.parse(attestation?.validatedAt);
  const files = validated.files.map(({path, beforeSha256, afterSha256}) => ({path, beforeSha256, afterSha256}));
  const keys = (value, wanted) => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join(',') === [...wanted].sort().join(',');
  if (!keys(attestation, ['schemaVersion', 'baseCommit', 'proposalDigest', 'validatedAt', 'files', 'isolation', 'images', 'tests', 'passed']) ||
      !validated.files.length || attestation?.schemaVersion !== 1 || attestation.baseCommit !== validated.proposal.baseCommit ||
      attestation.proposalDigest !== validated.digest || attestation.passed !== true || !Number.isFinite(at) ||
      now - at > 7200000 || at - now > 300000 || JSON.stringify(attestation.files) !== JSON.stringify(files) ||
      JSON.stringify(attestation.isolation) !== JSON.stringify({network: 'none', readOnly: true, secrets: false, candidateOutputPublished: false}) ||
      !Array.isArray(attestation.tests) || attestation.tests.length !== expected.length ||
      expected.some((test, index) => attestation.tests[index]?.id !== test.id || attestation.tests[index]?.kind !== test.kind || attestation.tests[index]?.passed !== true ||
        !keys(attestation.tests[index], test.kind === 'css' ? ['id', 'kind', 'passed'] : ['id', 'kind', 'passed', 'exitCode', 'outputSha256']) ||
        (test.kind !== 'css' && (attestation.tests[index]?.exitCode !== 0 || !/^[a-f0-9]{64}$/.test(attestation.tests[index]?.outputSha256 || '')))) ||
      !keys(attestation.images, ['node', 'python']) || ['node', 'python'].some(runtime => !keys(attestation.images?.[runtime], ['tag', 'id']) || attestation.images?.[runtime]?.tag !== IMAGES[runtime] || !/^sha256:[a-f0-9]{64}$/.test(attestation.images?.[runtime]?.id || ''))) throw new Error('Validation attestation is missing, stale, incomplete, or mismatched');
  return true;
}

function writeReport(result, outputDir) {
  const directory = path.resolve(outputDir);
  fs.mkdirSync(directory, {recursive: true});
  if (fs.lstatSync(directory).isSymbolicLink()) throw new Error('Invalid output directory');
  const lines = ['# Gridiron edit validation', '', '**Result: ' + (result.passed ? 'PASSED' : 'FAILED') + '**', '',
    result.tests.some(test => test.kind !== 'css') ? 'Candidate code ran without network access, secrets, a Git checkout or write access to its source files. Candidate logs are not published.' : 'CSS checks stopped validation before candidate code ran. No draft is authorized.', '',
    '| Check | Result |', '| --- | --- |', ...result.tests.map(test => '| ' + test.id + ' | ' + (test.passed ? 'Pass' : 'Fail') + ' |'), '',
    'These are scoped regression and syntax checks. They do not establish visual quality, accessibility compliance, data accuracy or predictive improvement. Review the draft before merging.', ''];
  for (const [filename, content] of [['validation.json', JSON.stringify(result, null, 2) + '\n'], ['validation.md', lines.join('\n')]]) {
    const fd = fs.openSync(path.join(directory, filename), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, 0o644);
    try { fs.writeFileSync(fd, content); } finally { fs.closeSync(fd); }
  }
}

function trustedParser(env) {
  if (env.GITHUB_ACTIONS !== 'true' || !env.RUNNER_TEMP) throw new Error('CSS parser requires the trusted CI setup');
  const directory = path.join(fs.realpathSync(env.RUNNER_TEMP), 'gridiron-css', 'node_modules', 'css-tree');
  if (fs.realpathSync(directory) !== directory || directory.startsWith(ROOT + path.sep)) throw new Error('Invalid CSS parser location');
  return require(directory);
}

async function main(args) {
  let proposalDir = 'improvement-edit', outputDir = 'improvement-validation', smoke = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--smoke') smoke = true;
    else if (args[index] === '--proposal-dir' && args[index + 1]) proposalDir = args[++index];
    else if (args[index] === '--output-dir' && args[index + 1]) outputDir = args[++index];
    else throw new Error('Invalid arguments');
  }
  const expectedCommit = process.env.GITHUB_SHA;
  const proposal = smoke ? {
    schemaVersion: 1, baseCommit: expectedCommit, generatedAt: new Date().toISOString(), taskId: 'usability',
    title: 'Trusted sandbox smoke fixture', summary: 'Exercise isolation and regression checks without an AI request or a site edit.',
    changes: [{path: 'assets/homepage-responsive.css', search: '/* Preserve the homepage layout while keeping wide data inside its container. */', replace: '/* Preserve the homepage layout while keeping wide data inside its container. */\n/* Disposable sandbox smoke fixture. */'}], manualChecks: [],
  } : readJson(path.resolve(proposalDir, 'proposal.json'));
  const result = validateInSandbox({proposal, expectedCommit, parser: trustedParser(process.env)});
  writeReport(result, outputDir);
  console.log(JSON.stringify({passed: result.passed, checks: result.tests.length, smoke}));
  process.exitCode = result.passed ? 0 : 1;
}

module.exports = {IMAGES, TESTS, testPlan, readJson, candidateCheckout, dockerArgs, validateInSandbox, verifyAttestation, writeReport};
if (require.main === module) main(process.argv.slice(2)).catch(() => {
  console.error('Edit validation could not finish. No draft is authorized by this run.'); process.exitCode = 1;
});
