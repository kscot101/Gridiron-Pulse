'use strict';
// Read bounded evidence artifacts, never executable instructions or model URLs.
const fs = require('node:fs');
const path = require('node:path');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const TASKS = new Set(['consistency', 'analytics', 'usability']);
const SHA = /^[a-f0-9]{40}$/;

function readArtifact(directory, name, limit) {
  const root = fs.realpathSync(directory), file = path.join(root, name);
  if (!fs.existsSync(file)) return null;
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > limit ||
      !fs.realpathSync(file).startsWith(root + path.sep)) throw new Error('context_path_or_size');
  const text = new TextDecoder('utf-8', {fatal: true}).decode(fs.readFileSync(file));
  if (text.includes('\0')) throw new Error('context_text');
  const value = JSON.parse(text);
  if (!object(value)) throw new Error('context_schema');
  return value;
}

function verifyEnvelope(value, schemaVersion, sourceCommit, now, commitField = 'sourceCommit') {
  const at = Date.parse(value.generatedAt), stamp = value.generatedAt;
  if (value.schemaVersion !== schemaVersion || !SHA.test(sourceCommit || '') || value[commitField] !== sourceCommit ||
      typeof stamp !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(stamp) ||
      !Number.isFinite(at) || new Date(at).toISOString() !== (stamp.length === 20 ? stamp.slice(0, -1) + '.000Z' : stamp) ||
      now - at > 7200000 || at - now > 300000) throw new Error('context_stale_or_mismatched');
}

function summary(directory, name, limit, sourceCommit, now) {
  const value = readArtifact(directory, name, limit);
  if (!value) return {status: 'unavailable', reason: 'This run did not supply this evidence artifact.'};
  verifyEnvelope(value, 1, sourceCommit, now);
  return value;
}

function queueContext(directory, sourceCommit, now) {
  const value = readArtifact(directory, 'queue.json', 128 * 1024);
  if (!value) return {status: 'unavailable', reason: 'The proposal queue was not inspected in this run.'};
  verifyEnvelope(value, 2, sourceCommit, now, 'baseCommit');
  if (typeof value.canDraft !== 'boolean' || !(value.selectedTask === null || TASKS.has(value.selectedTask))) throw new Error('context_queue');
  const q = value.queue;
  if (!q) return {status: 'blocked', canDraft: false, selectedTask: null, reason: 'Queue or baseline verification did not complete.'};
  if (q.capacity !== 3 || !Array.isArray(q.open) || q.open.length > 3 || !Array.isArray(q.tasks) || q.tasks.length !== 3 ||
      new Set(q.tasks.map(task => task.taskId)).size !== 3) throw new Error('context_queue');
  const open = q.open.map(pr => {
    if (!Number.isSafeInteger(pr.number) || pr.number < 1 || !TASKS.has(pr.taskId)) throw new Error('context_queue');
    return {number: pr.number, taskId: pr.taskId, url: 'https://github.com/kscot101/Gridiron-Pulse/pull/' + pr.number};
  });
  const tasks = q.tasks.map(task => {
    if (!TASKS.has(task.taskId) || !['selected', 'available', 'awaiting-review', 'cooldown', 'capacity-reached'].includes(task.status) ||
        !Number.isSafeInteger(task.priority)) throw new Error('context_queue');
    return {taskId: task.taskId, status: task.status, priority: task.priority};
  });
  const progress = {};
  for (const key of ['open', 'merged', 'closedUnmerged']) {
    if (!Number.isSafeInteger(q.progress?.[key]) || q.progress[key] < 0) throw new Error('context_queue');
    progress[key] = q.progress[key];
  }
  const selected = tasks.filter(task => task.status === 'selected');
  if (q.history?.complete !== true || progress.open !== open.length || new Set(open.map(pr => pr.number)).size !== open.length ||
      new Set(open.map(pr => pr.taskId)).size !== open.length || open.some(pr => tasks.find(task => task.taskId === pr.taskId).status !== 'awaiting-review') ||
      (value.canDraft ? open.length >= 3 || selected.length !== 1 || selected[0].taskId !== value.selectedTask || open.some(pr => pr.taskId === value.selectedTask)
        : value.selectedTask !== null || selected.length !== 0)) throw new Error('context_queue');
  return {generatedAt: value.generatedAt, canDraft: value.canDraft, selectedTask: value.selectedTask,
    capacity: 3, open, tasks, recentSevenDayProgress: progress, historyComplete: q.history?.complete === true,
    limitation: 'Open drafts are proposed changes, not live improvements. Closed unmerged scopes wait seven days. Only the selected scope may be edited.'};
}

function evidenceContext({reportDir, sourceCommit, now = Date.now(), analytics = true, research = true, queue = true}) {
  return {
    ...(analytics ? {analyticsLab: summary(reportDir, 'analytics-summary.json', 3072, sourceCommit, now)} : {}),
    ...(research ? {sourceMetadata: summary(reportDir, 'research-summary.json', 2560, sourceCommit, now)} : {}),
    ...(queue ? {proposalQueue: queueContext(reportDir, sourceCommit, now)} : {}),
  };
}

module.exports = {evidenceContext, verifyEnvelope};
