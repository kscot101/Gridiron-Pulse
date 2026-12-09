#!/usr/bin/env node
'use strict';

// Trusted publisher: validates data, writes a new branch, opens a draft. It has
// no merge/approval/ref-update endpoint and never runs candidate code or a shell.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {validateProposal} = require('./improvement_edit_policy.cjs');
const {compactAudit} = require('./cloudflare_improvement_review.cjs');
const {readJson, verifyAttestation} = require('./improvement_edit_checks.cjs');
const ROOT = path.resolve(__dirname, '..');
const REPOSITORY = 'kscot101/Gridiron-Pulse';
const API = 'https://api.github.com/repos/' + REPOSITORY;
const BRANCH_PREFIX = 'bot/improvement-';
const MAX_API_BYTES = 5 * 1024 * 1024;

function runIdentity(env) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REPOSITORY !== REPOSITORY || env.GITHUB_REF !== 'refs/heads/main' ||
      !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA || '') || !/^[1-9]\d*$/.test(env.GITHUB_RUN_ID || '') || !/^[1-9]\d*$/.test(env.GITHUB_RUN_ATTEMPT || '')) throw new Error('Drafts require a trusted main-branch workflow run');
  return {baseCommit: env.GITHUB_SHA, runId: env.GITHUB_RUN_ID, attempt: env.GITHUB_RUN_ATTEMPT,
    runUrl: 'https://github.com/' + REPOSITORY + '/actions/runs/' + env.GITHUB_RUN_ID};
}

function githubClient(env, fetchImpl = fetch) {
  if (typeof env.GH_TOKEN !== 'string' || !/^[\x21-\x7e]{20,512}$/.test(env.GH_TOKEN)) throw new Error('A job-scoped GitHub token is required');
  return async function request(route, body) {
    if (typeof route !== 'string' || !/^\/(?:pulls(?:\?state=open&per_page=100&page=[1-3])?|git\/(?:ref\/heads\/main|commits(?:\/[a-f0-9]{40})?|trees(?:\/[a-f0-9]{40}\?recursive=1)?|refs))$/.test(route)) throw new Error('GitHub endpoint is not approved');
    const isWrite = body !== undefined;
    if (isWrite && !['/pulls', '/git/trees', '/git/commits', '/git/refs'].includes(route)) throw new Error('GitHub write endpoint is not approved');
    const response = await fetchImpl(API + route, {
      method: isWrite ? 'POST' : 'GET', redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(30000),
      headers: {Authorization: 'Bearer ' + env.GH_TOKEN, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28'},
      ...(isWrite ? {body: JSON.stringify(body)} : {}),
    });
    if (!response.ok) {
      if (response.body) await response.body.cancel();
      const error = new Error(response.status === 403 ? 'GitHub denied the draft action. Check the repository Actions pull-request permission.' : 'GitHub did not complete the requested operation. No automatic retry was attempted.');
      error.httpStatus = response.status;
      throw error;
    }
    if (!response.body) throw new Error('GitHub returned an empty response');
    const chunks = [], reader = response.body.getReader();
    let length = 0;
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_API_BYTES) { await reader.cancel(); throw new Error('GitHub response exceeded its limit'); }
      chunks.push(Buffer.from(value));
    }
    try { return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks))); }
    catch { throw new Error('GitHub returned an unreadable response'); }
  };
}

async function pendingDraft(api) {
  for (let page = 1; page <= 3; page++) {
    const pulls = await api('/pulls?state=open&per_page=100&page=' + page);
    if (!Array.isArray(pulls) || pulls.length > 100) throw new Error('Could not verify the pending pull-request queue');
    for (const pull of pulls) {
      if (pull?.head?.repo?.full_name === REPOSITORY && typeof pull.head.ref === 'string' && pull.head.ref.startsWith(BRANCH_PREFIX)) {
        if (!Number.isSafeInteger(pull.number) || pull.number < 1) throw new Error('Invalid pending pull request');
        return {number: pull.number, url: 'https://github.com/' + REPOSITORY + '/pull/' + pull.number};
      }
    }
    if (pulls.length < 100) return null;
  }
  throw new Error('Pull-request queue exceeded the bounded lookup');
}

async function preflight({root = ROOT, audit, env = process.env, now = Date.now(), api} = {}) {
  const identity = runIdentity(env);
  const facts = compactAudit(audit, now, identity.baseCommit);
  if (facts.summary.counts.fail > 0) return {status: 'blocked', canDraft: false, reason: 'Baseline site checks failed; this run can produce a review only.'};
  const pending = await pendingDraft(api || githubClient(env));
  if (pending) return {status: 'pending-review', canDraft: false, reason: 'An existing bot pull request needs review before another edit is prepared.', pullRequest: pending};
  return {status: 'ready', canDraft: true, reason: 'Baseline checks and the pending-proposal gate allow one draft attempt.', baseCommit: identity.baseCommit};
}

function entries(tree) {
  if (!tree || tree.truncated !== false || !Array.isArray(tree.tree) || tree.tree.length > 20000) throw new Error('GitHub tree is incomplete');
  const result = new Map();
  for (const item of tree.tree) {
    if (item.type === 'tree') continue;
    if (typeof item.path !== 'string' || result.has(item.path) || !/^[a-f0-9]{40}$/.test(item.sha || '') || !['blob', 'commit'].includes(item.type)) throw new Error('GitHub tree contains an invalid entry');
    result.set(item.path, {type: item.type, mode: item.mode, sha: item.sha});
  }
  return result;
}

function generatedData(relative) {
  return /^data\/[a-zA-Z0-9._/-]+\.json$/.test(relative) || /^[a-zA-Z0-9_-]+-verification\.json$/.test(relative) || relative === 'home-picks-layout-report.json';
}

function dataOnlyDrift(baseTree, currentTree) {
  const before = entries(baseTree), after = entries(currentTree), changed = [];
  for (const relative of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(relative), current = after.get(relative);
    if (old && current && old.sha === current.sha && old.type === current.type && old.mode === current.mode) continue;
    if (!old || !current || old.type !== 'blob' || current.type !== 'blob' || old.mode !== '100644' || current.mode !== '100644' || !generatedData(relative)) throw new Error('Main source changed after validation. A fresh workflow run is required.');
    changed.push(relative);
  }
  return {before, after, changed};
}

function gitBlob(text) {
  const body = Buffer.from(text, 'utf8');
  return crypto.createHash('sha1').update('blob ' + body.length + '\0').update(body).digest('hex');
}

function humanText(text) {
  return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(/@/g, '＠').replace(/https?:/gi, value => value.slice(0, -1) + '∶').replace(/[\\`*_[\]<>#|]/g, '\\$&');
}

function pullBody(validated, attestation, identity, facts, driftCount, currentCommit) {
  const p = validated.proposal;
  return [
    '<!-- gridiron-improvement-bot schema=1 proposal=' + validated.digest + ' -->',
    '## Proposed improvement', '', humanText(p.summary), '',
    'This draft contains one bounded AI proposal in the **' + p.taskId + '** scope. Review the diff and the manual checks before merging.', '',
    '## Changes and evidence', '',
    ...validated.files.map(file => '- `' + file.path + '`'),
    '- Baseline audit: ' + facts.summary.counts.pass + ' passed, ' + facts.summary.counts.warning + ' warnings, ' + facts.summary.counts.fail + ' failures, ' + facts.summary.counts.unverified + ' unverified.',
    '- ' + attestation.tests.length + ' scoped syntax/regression checks passed. Candidate code ran in containers without network access, secrets or writable source files.',
    '- [Validation run and downloadable reports](' + identity.runUrl + ') (`gridiron-edit-proposal`, `gridiron-edit-validation`).',
    '- Tested source commit: `' + p.baseCommit + '`.',
    '- Draft parent: `' + currentCommit + '`. ' + driftCount + ' newer generated-data file updates were preserved; no source, test or policy drift was accepted.', '',
    '## Manual review', '',
    '- Check the affected page on desktop and a narrow phone viewport, including keyboard navigation.',
    ...p.manualChecks.map(check => '- ' + humanText(check)),
    '- Confirm visible status messages, sample sizes and the meaning of the existing numbers remain accurate.', '',
    'The checks do not prove visual quality, accessibility compliance or better predictions. No browser preview was produced. Only existing supplied data and approved source text were used; this run did not perform new data research.', '',
    'The bot does not approve or merge pull requests, deploy Workers, change account settings or alter saved forecast history. It waits while any bot proposal remains open. Ordinary data refreshes continue separately.', '',
  ].join('\n');
}

async function publish({root = ROOT, proposal, attestation, audit, env = process.env, now = Date.now(), api} = {}) {
  const identity = runIdentity(env), client = api || githubClient(env);
  const validated = validateProposal(proposal, {root, expectedCommit: identity.baseCommit, now});
  verifyAttestation(attestation, validated, now);
  const facts = compactAudit(audit, now, identity.baseCommit);
  if (facts.summary.counts.fail) throw new Error('Baseline checks failed; no draft is allowed');
  const pending = await pendingDraft(client);
  if (pending) return {status: 'pending-review', published: false, reason: 'Another bot proposal is already open.', pullRequest: pending};
  const head = await client('/git/ref/heads/main'), currentCommit = head?.object?.sha;
  if (!/^[a-f0-9]{40}$/.test(currentCommit || '')) throw new Error('Could not read current main commit');
  const current = await client('/git/commits/' + currentCommit);
  const baseline = currentCommit === identity.baseCommit ? current : await client('/git/commits/' + identity.baseCommit);
  if (![current?.tree?.sha, baseline?.tree?.sha].every(sha => /^[a-f0-9]{40}$/.test(sha || ''))) throw new Error('Could not read source trees');
  const currentTree = await client('/git/trees/' + current.tree.sha + '?recursive=1');
  const baselineTree = current.tree.sha === baseline.tree.sha ? currentTree : await client('/git/trees/' + baseline.tree.sha + '?recursive=1');
  const drift = dataOnlyDrift(baselineTree, currentTree);
  for (const file of validated.files) {
    const entry = drift.after.get(file.path);
    if (entry?.mode !== '100644' || entry?.type !== 'blob' || entry?.sha !== gitBlob(file.before)) throw new Error('An edited file no longer matches its tested baseline');
  }
  const tree = await client('/git/trees', {base_tree: current.tree.sha, tree: validated.files.map(file => ({path: file.path, mode: '100644', type: 'blob', content: file.after}))});
  if (!/^[a-f0-9]{40}$/.test(tree?.sha || '')) throw new Error('GitHub did not confirm the draft tree');
  const title = '[Bot] ' + humanText(validated.proposal.title).replace(/\s+/g, ' ').slice(0, 160);
  const commit = await client('/git/commits', {message: title + '\n\nProposal: ' + validated.digest + '\nValidation: ' + identity.runUrl, tree: tree.sha, parents: [currentCommit]});
  if (!/^[a-f0-9]{40}$/.test(commit?.sha || '')) throw new Error('GitHub did not confirm the draft commit');
  const branch = BRANCH_PREFIX + identity.runId + '-' + identity.attempt;
  await client('/git/refs', {ref: 'refs/heads/' + branch, sha: commit.sha});
  const pull = await client('/pulls', {title, body: pullBody(validated, attestation, identity, facts, drift.changed.length, currentCommit), head: branch, base: 'main', draft: true});
  if (!Number.isSafeInteger(pull?.number) || pull.number < 1 || pull.draft !== true || pull.head?.ref !== branch || pull.base?.ref !== 'main') throw new Error('GitHub did not confirm a draft pull request');
  return {status: 'published', published: true, branch, commit: commit.sha, proposalDigest: validated.digest,
    reason: 'A tested draft pull request is ready for human review. It has not been merged.',
    preservedDataUpdates: drift.changed.length, pullRequest: {number: pull.number, url: 'https://github.com/' + REPOSITORY + '/pull/' + pull.number}};
}

function writeResult(result, outputDir, filename) {
  const directory = path.resolve(outputDir);
  fs.mkdirSync(directory, {recursive: true});
  if (fs.lstatSync(directory).isSymbolicLink()) throw new Error('Invalid output directory');
  for (const [name, content] of [[filename + '.json', JSON.stringify(result, null, 2) + '\n'], [filename + '.md', '# Gridiron edit ' + filename + '\n\n**' + result.status.toUpperCase() + '**\n\n' + result.reason + '\n\n' + (result.pullRequest ? '[Review the pull request](' + result.pullRequest.url + ')\n' : '')]]) {
    const fd = fs.openSync(path.join(directory, name), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, 0o644);
    try { fs.writeFileSync(fd, content); } finally { fs.closeSync(fd); }
  }
}

async function main(args) {
  const operation = args.shift();
  if (!['preflight', 'publish'].includes(operation)) throw new Error('Invalid operation');
  const options = {reportDir: 'improvement-report', proposalDir: 'improvement-edit', validationDir: 'improvement-validation', outputDir: operation === 'preflight' ? 'improvement-gate' : 'improvement-publication'};
  const flags = {'--report-dir': 'reportDir', '--proposal-dir': 'proposalDir', '--validation-dir': 'validationDir', '--output-dir': 'outputDir'};
  for (let index = 0; index < args.length; index++) {
    if (!Object.hasOwn(flags, args[index]) || !args[index + 1]) throw new Error('Invalid arguments');
    options[flags[args[index]]] = args[++index];
  }
  let result;
  try {
    const audit = readJson(path.resolve(options.reportDir, 'audit-report.json'), 1024 * 1024);
    result = operation === 'preflight' ? await preflight({audit}) : await publish({audit,
      proposal: readJson(path.resolve(options.proposalDir, 'proposal.json')),
      attestation: readJson(path.resolve(options.validationDir, 'validation.json'), 65536)});
  } catch (error) {
    result = {status: 'blocked', canDraft: false, published: false, reason: error.httpStatus === 403 ? 'GitHub denied the draft action. Check Settings → Actions → General → Allow GitHub Actions to create and approve pull requests.' : 'Required evidence, validation or GitHub checks could not be confirmed. No automatic retry or site merge was attempted.'};
    if (operation === 'publish') process.exitCode = 1;
  }
  writeResult(result, options.outputDir, operation === 'preflight' ? 'gate' : 'publication');
  console.log(JSON.stringify({status: result.status, canDraft: result.canDraft === true, published: result.published === true, pullRequest: result.pullRequest?.url || null}));
}

module.exports = {REPOSITORY, API, BRANCH_PREFIX, runIdentity, githubClient, pendingDraft, preflight, generatedData, dataOnlyDrift, gitBlob, humanText, pullBody, publish, writeResult};
if (require.main === module) main(process.argv.slice(2)).catch(() => { console.error('Draft publishing could not finish. No automatic retry was attempted.'); process.exitCode = 1; });
