'use strict';

// Read-only scheduling policy. GitHub titles and bodies are deliberately never
// used to classify or prioritize work: only the actual changed-file list is used.
const REPOSITORY = 'kscot101/Gridiron-Pulse';
const BRANCH_PREFIX = 'bot/improvement-';
const CAPACITY = 3;
const HISTORY_DAYS = 7;
const HISTORY_MS = HISTORY_DAYS * 86400000;
const MAX_PAGES = 3;
const PAGE_SIZE = 100;
const MAX_RECENT_BOT_PULLS = 24;
const FUTURE_MS = 300000;
const TASKS = Object.freeze({
  consistency: Object.freeze({
    title: 'Clarify data freshness and unavailable states',
    goal: 'Explain verified freshness, missing source timestamps and unavailable states without changing data, forecasts or saved history.',
    files: Object.freeze(['assets/homepage-feed.js']),
  }),
  analytics: Object.freeze({
    title: 'Explain existing matchup and recent-form statistics',
    goal: 'Make supplied matchup context, recent form and sample sizes easier to understand while preserving uncertainty and missing values.',
    files: Object.freeze(['assets/pick-reasons.js']),
  }),
  usability: Object.freeze({
    title: 'Improve mobile readability and keyboard interaction',
    goal: 'Improve existing controls and readability in their owning stylesheets while preserving visible data, focus indicators and page structure.',
    files: Object.freeze(['assets/homepage-responsive.css', 'assets/pick-reasons.css']),
  }),
});
const TASK_IDS = Object.keys(TASKS);
const FOCUSES = new Set(['balanced', ...TASK_IDS]);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const pullUrl = number => 'https://github.com/' + REPOSITORY + '/pull/' + number;

function timestamp(value, now, label) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value)) throw new Error('Invalid queue ' + label);
  const at = Date.parse(value);
  const canonical = value.length === 20 ? value.slice(0, -1) + '.000Z' : value;
  if (!Number.isFinite(at) || new Date(at).toISOString() !== canonical || at > now + FUTURE_MS) throw new Error('Invalid queue ' + label);
  return at;
}

function isBotPull(pull) {
  if (!object(pull) || !Number.isSafeInteger(pull.number) || pull.number < 1 || !object(pull.head) || typeof pull.head.ref !== 'string') throw new Error('Could not verify the pull-request queue');
  if (!pull.head.ref.startsWith(BRANCH_PREFIX)) return false;
  if (!object(pull.head.repo) || typeof pull.head.repo.full_name !== 'string') throw new Error('Could not verify a bot pull-request repository');
  return pull.head.repo.full_name === REPOSITORY;
}

async function listOpen(api) {
  const found = [], seen = new Set();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const pulls = await api('/pulls?state=open&per_page=100&page=' + page);
    if (!Array.isArray(pulls) || pulls.length > PAGE_SIZE) throw new Error('Could not verify the pending pull-request queue');
    for (const pull of pulls) {
      const bot = isBotPull(pull);
      if (seen.has(pull.number)) throw new Error('Duplicate pull request in queue lookup');
      seen.add(pull.number);
      if (bot) {
        if (pull.state !== 'open' || pull.base?.ref !== 'main') throw new Error('Could not verify a pending bot pull request');
        found.push(pull);
        if (found.length > CAPACITY) throw new Error('Bot queue exceeds its capacity');
      }
    }
    if (pulls.length < PAGE_SIZE) return found;
  }
  throw new Error('Pull-request queue exceeded the bounded lookup');
}

async function listRecentClosed(api, now) {
  const cutoff = now - HISTORY_MS, found = [], seen = new Set();
  let scanned = 0, lastUpdated = Infinity;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const pulls = await api('/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=' + page);
    if (!Array.isArray(pulls) || pulls.length > PAGE_SIZE) throw new Error('Could not verify recent closed pull requests');
    for (const pull of pulls) {
      const bot = isBotPull(pull);
      if (seen.has(pull.number)) throw new Error('Duplicate pull request in closed queue lookup');
      seen.add(pull.number); scanned++;
      const updated = timestamp(pull.updated_at, now, 'updated timestamp');
      if (updated > lastUpdated) throw new Error('Closed pull-request history is not ordered');
      lastUpdated = updated;
      if (pull.state !== 'closed') throw new Error('Invalid closed pull-request history');
      const closed = timestamp(pull.closed_at, now, 'closed timestamp');
      if (updated < closed) throw new Error('Invalid closed pull-request chronology');
      if (pull.merged_at !== null) {
        const merged = timestamp(pull.merged_at, now, 'merged timestamp');
        if (merged > closed) throw new Error('Invalid merged pull-request chronology');
      }
      if (bot && closed >= cutoff) {
        if (pull.base?.ref !== 'main') throw new Error('Could not verify a recent bot pull request');
        found.push(pull);
        if (found.length > MAX_RECENT_BOT_PULLS) throw new Error('Recent bot history exceeded the bounded lookup');
      }
    }
    // The API is explicitly sorted by updated time. Anything closed within the
    // window must also have been updated within it; older updates end the scan.
    if (pulls.length < PAGE_SIZE || lastUpdated < cutoff) {
      return {pulls: found, history: {days: HISTORY_DAYS, cutoff: new Date(cutoff).toISOString(), complete: true,
        maxPages: MAX_PAGES, pageSize: PAGE_SIZE, maxRecentBotPulls: MAX_RECENT_BOT_PULLS, scanned}};
    }
  }
  throw new Error('Recent closed history exceeded the bounded lookup');
}

async function classifyPull(api, pull) {
  const files = await api('/pulls/' + pull.number + '/files?per_page=100');
  // The bot can modify at most two existing files. A short page therefore is a
  // complete list; larger, empty, renamed, new or removed-file proposals stop it.
  if (!Array.isArray(files) || files.length < 1 || files.length > 2) throw new Error('Could not classify bot pull-request files');
  const paths = files.map(file => {
    if (!object(file) || typeof file.filename !== 'string' || file.status !== 'modified' ||
        (file.previous_filename !== undefined && file.previous_filename !== null)) throw new Error('Could not classify bot pull-request files');
    return file.filename;
  });
  if (new Set(paths).size !== paths.length) throw new Error('Duplicate bot pull-request files');
  const scopes = TASK_IDS.filter(taskId => paths.every(relative => TASKS[taskId].files.includes(relative)));
  if (scopes.length !== 1) throw new Error('Bot pull request has an unapproved or mixed scope');
  return {number: pull.number, url: pullUrl(pull.number), taskId: scopes[0], files: paths.sort()};
}

function taskPriorities(warnings) {
  return {consistency: warnings > 0 ? 100 : 55, analytics: 85, usability: 70};
}

async function inspectQueue(api, {now = Date.now(), focus = 'balanced', warnings = 0, changedPaths} = {}) {
  if (!Number.isFinite(now) || !FOCUSES.has(focus) || !Number.isSafeInteger(warnings) || warnings < 0) throw new Error('Invalid queue selection input');
  if (changedPaths !== undefined && (!Array.isArray(changedPaths) || !TASK_IDS.includes(focus) || changedPaths.length < 1 || changedPaths.some(file => !TASKS[focus].files.includes(file)))) throw new Error('Invalid proposed queue paths');
  const rawOpen = await listOpen(api);
  const open = await Promise.all(rawOpen.map(pull => classifyPull(api, pull)));
  const reservedScopes = new Set(), reservedFiles = new Set();
  for (const pull of open) {
    if (reservedScopes.has(pull.taskId) || pull.files.some(file => reservedFiles.has(file))) throw new Error('Existing bot proposals overlap');
    reservedScopes.add(pull.taskId); pull.files.forEach(file => reservedFiles.add(file));
  }
  const closed = await listRecentClosed(api, now);
  const recentClosed = await Promise.all(closed.pulls.map(async pull => ({...await classifyPull(api, pull),
    closedAt: pull.closed_at, mergedAt: pull.merged_at,
    outcome: pull.merged_at === null ? 'closed-unmerged' : 'merged',
    ...(pull.merged_at === null ? {cooldownUntil: new Date(Date.parse(pull.closed_at) + HISTORY_MS).toISOString()} : {}),
  })));
  const priorities = taskPriorities(warnings);
  const tasks = TASK_IDS.map(taskId => {
    const pending = open.filter(pull => pull.taskId === taskId || pull.files.some(file => TASKS[taskId].files.includes(file)));
    const rejected = recentClosed.filter(pull => pull.outcome === 'closed-unmerged' && pull.taskId === taskId && Date.parse(pull.cooldownUntil) > now);
    const status = pending.length ? 'awaiting-review' : rejected.length ? 'cooldown' : open.length >= CAPACITY ? 'capacity-reached' : 'available';
    const cooldownUntil = rejected.length ? new Date(Math.max(...rejected.map(pull => Date.parse(pull.cooldownUntil)))).toISOString() : null;
    const reason = pending.length ? 'An open bot proposal already reserves this scope or its files.' : rejected.length
      ? 'A proposal in this scope was closed without merging; wait seven days before proposing another.'
      : open.length >= CAPACITY ? 'Three bot proposals are already open.'
      : taskId === 'consistency' && warnings > 0 ? 'Audit warnings make clearer freshness and availability explanations the first priority.'
      : 'No open proposal or recent rejection blocks this approved scope.';
    return {taskId, title: TASKS[taskId].title, goal: TASKS[taskId].goal, files: [...TASKS[taskId].files],
      priority: priorities[taskId], status, reason, pullRequests: pending.map(pull => pull.url),
      ...(cooldownUntil ? {cooldownUntil, rejectedPullRequests: rejected.map(pull => pull.url)} : {})};
  }).sort((a, b) => b.priority - a.priority || TASK_IDS.indexOf(a.taskId) - TASK_IDS.indexOf(b.taskId));
  const chosen = tasks.find(task => task.status === 'available' && (focus === 'balanced' || focus === task.taskId));
  if (chosen) chosen.status = 'selected';
  if (chosen && changedPaths?.some(file => reservedFiles.has(file))) throw new Error('Proposed files overlap with an open bot proposal');
  const status = chosen ? 'ready' : tasks.some(task => task.status === 'cooldown' && (focus === 'balanced' || focus === task.taskId)) ? 'cooldown' : 'pending-review';
  const reason = chosen ? 'One available, nonoverlapping scope is selected for a tested draft attempt.'
    : focus !== 'balanced' ? tasks.find(task => task.taskId === focus).reason
    : 'All approved scopes are awaiting review or in a seven-day rejection cooldown. This run can produce a review only.';
  return {status, canDraft: Boolean(chosen), selectedTask: chosen?.taskId || null, reason,
    queue: {capacity: CAPACITY, scopeLimit: 1, rejectionCooldownDays: HISTORY_DAYS, open, recentClosed, history: closed.history,
      progress: {open: open.length, merged: recentClosed.filter(pull => pull.outcome === 'merged').length,
        closedUnmerged: recentClosed.filter(pull => pull.outcome === 'closed-unmerged').length}, tasks}};
}

function queueMarkdown(result) {
  const q = result.queue;
  const lines = ['# Gridiron improvement queue', '', '**' + String(result.status).toUpperCase() + '**', '', result.reason, '',
    'Requested focus: `' + result.requestedFocus + '`. Selected scope: `' + (result.selectedTask || 'none') + '`.', '',
    'This report is recomputed from GitHub pull requests on each run. Draft edits are reviewed before merging; reports do not publish website changes.', ''];
  if (!q) return lines.join('\n');
  lines.push('## Prioritized work', '', '| Scope | Priority | State | Next step |', '| --- | ---: | --- | --- |');
  for (const task of q.tasks) lines.push('| ' + task.title + ' | ' + task.priority + ' | ' + task.status + ' | ' + task.reason + ' |');
  lines.push('', '## Open proposals', '');
  if (!q.open.length) lines.push('No bot proposals are open.');
  for (const pull of q.open) lines.push('- [' + pull.taskId + ' proposal #' + pull.number + '](' + pull.url + '): ' + pull.files.map(file => '`' + file + '`').join(', '));
  lines.push('', '## Last seven days', '', '- Merged: **' + q.progress.merged + '**.',
    '- Closed without merging: **' + q.progress.closedUnmerged + '**. These pause their entire scope for seven days after closure.', '');
  for (const pull of q.recentClosed) lines.push('- [' + pull.taskId + ' proposal #' + pull.number + '](' + pull.url + '): ' + pull.outcome + ', closed ' + pull.closedAt + (pull.cooldownUntil ? '; eligible again ' + pull.cooldownUntil : '') + '.');
  lines.push('', 'History is complete for the seven-day window ending at ' + result.generatedAt + '. Lookup is limited to ' + q.history.maxPages + ' pages of ' + q.history.pageSize + ' closed pull requests and ' + q.history.maxRecentBotPulls + ' recent bot proposals. If completeness or classification cannot be confirmed, editing stops.', '',
    'The capacity is three open bot proposals, with one per approved scope and no shared files. A manual focus does not fall through to another scope. One eligible scope means at most one AI request and one draft attempt in this run.', '');
  return lines.join('\n');
}

module.exports = {REPOSITORY, BRANCH_PREFIX, CAPACITY, HISTORY_DAYS, HISTORY_MS, MAX_PAGES, MAX_RECENT_BOT_PULLS, TASKS, TASK_IDS,
  timestamp, isBotPull, listOpen, listRecentClosed, classifyPull, taskPriorities, inspectQueue, queueMarkdown};
