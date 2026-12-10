'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const Q = require('./improvement_queue.cjs');
const NOW = Date.parse('2026-12-10T15:00:00.000Z');
const iso = offset => new Date(NOW + offset).toISOString();
const clone = value => structuredClone(value);
const paths = taskId => Q.TASKS[taskId].files.map(filename => ({filename, status: 'modified'}));
function pull(number, taskId, extra = {}) {
  return {number, state: 'open', draft: true, base: {ref: 'main'}, head: {ref: taskId ? 'bot/improvement-' + number + '-1' : 'feature/' + number, repo: {full_name: Q.REPOSITORY}}, ...extra};
}
function closed(number, taskId, extra = {}) {
  return pull(number, taskId, {state: 'closed', updated_at: iso(-1000), closed_at: iso(-1000), merged_at: null, ...extra});
}
function mock({openPages = [[]], closedPages = [[]], files = {}} = {}) {
  const calls = [];
  const api = async route => {
    calls.push(route);
    if (route.startsWith('/pulls?state=open&')) return clone(openPages[Number(route.match(/page=(\d+)$/)[1]) - 1] ?? []);
    if (route.startsWith('/pulls?state=closed&')) return clone(closedPages[Number(route.match(/page=(\d+)$/)[1]) - 1] ?? []);
    const match = /^\/pulls\/(\d+)\/files\?per_page=100$/.exec(route);
    if (match) {
      if (!Object.hasOwn(files, match[1])) throw new Error('Fixture file list missing');
      return clone(files[match[1]]);
    }
    assert.fail('Unexpected read route');
  };
  return {api, calls};
}
const inspect = (m, options = {}) => Q.inspectQueue(m.api, {now: NOW, warnings: 2, ...options});

test('legacy CSS draft reserves usability while balanced selection advances consistency', async () => {
  const m = mock({openPages: [[pull(22, 'usability', {title: 'analytics @everyone', body: '<!-- claim scope=analytics -->'})]], files: {22: paths('usability').slice(1)}});
  const result = await inspect(m);
  assert.equal(result.canDraft, true); assert.equal(result.selectedTask, 'consistency');
  assert.equal(result.queue.open[0].taskId, 'usability');
  assert.deepEqual(result.queue.open[0].files, ['assets/pick-reasons.css']);
  assert.equal(result.queue.tasks.find(task => task.taskId === 'usability').status, 'awaiting-review');
  assert.equal(result.queue.history.complete, true);
  assert.ok(!JSON.stringify(result).includes('@everyone'));
});

test('priority reflects warnings and all task descriptions come from fixed approved scopes', async () => {
  const warning = await inspect(mock());
  const clean = await inspect(mock(), {warnings: 0});
  assert.equal(warning.selectedTask, 'consistency'); assert.equal(clean.selectedTask, 'analytics');
  for (const task of warning.queue.tasks) {
    assert.equal(task.title, Q.TASKS[task.taskId].title); assert.equal(task.goal, Q.TASKS[task.taskId].goal);
  }
});

test('a second and then third independent scope remain eligible', async () => {
  for (const openTasks of [['usability'], ['usability', 'consistency']]) {
    const m = mock({openPages: [openTasks.map((taskId, i) => pull(i + 1, taskId))], files: Object.fromEntries(openTasks.map((taskId, i) => [i + 1, paths(taskId)]))});
    const r = await inspect(m);
    assert.equal(r.canDraft, true);
    assert.equal(r.selectedTask, openTasks.length === 1 ? 'consistency' : 'analytics');
  }
});

test('three open scopes stop additional drafts and a fourth record fails closed', async () => {
  const ids = Object.keys(Q.TASKS), open = ids.map((taskId, i) => pull(i + 1, taskId));
  const m = mock({openPages: [open], files: Object.fromEntries(ids.map((taskId, i) => [i + 1, paths(taskId)]))});
  const r = await inspect(m);
  assert.equal(r.canDraft, false); assert.equal(r.selectedTask, null); assert.equal(r.queue.progress.open, 3);
  const tooMany = mock({openPages: [[...open, pull(4, 'analytics')]]});
  await assert.rejects(inspect(tooMany), /capacity/);
  assert.equal(tooMany.calls.length, 1);
});

test('explicit occupied focus never silently falls through to another scope', async () => {
  for (const draft of [true, false]) {
    const m = mock({openPages: [[pull(22, 'usability', {draft})]], files: {22: paths('usability')}});
    const r = await inspect(m, {focus: 'usability'});
    assert.equal(r.canDraft, false); assert.equal(r.selectedTask, null); assert.equal(r.status, 'pending-review');
  }
});

test('one-per-scope also blocks two different files from the same scope', async () => {
  const m = mock({openPages: [[pull(1, 'usability'), pull(2, 'usability')]],
    files: {1: paths('usability').slice(0, 1), 2: paths('usability').slice(1)}});
  await assert.rejects(inspect(m), /overlap/);
});

test('ordinary and foreign-repository branches do not occupy a bot scope', async () => {
  const foreign = pull(2, 'usability', {head: {ref: 'bot/improvement-fork', repo: {full_name: 'someone/fork'}}});
  const m = mock({openPages: [[pull(1), foreign]]});
  const r = await inspect(m);
  assert.equal(r.canDraft, true); assert.equal(r.queue.open.length, 0);
  assert.equal(m.calls.filter(route => route.includes('/files?')).length, 0);
});

test('incomplete or unknown pending file scopes fail closed', async () => {
  for (const files of [[], null, paths('consistency').concat(paths('analytics')), Array(3).fill(paths('analytics')[0]),
    [{filename: 'assets/pick-reasons.css', status: 'added'}], [{filename: '../secret', status: 'modified'}],
    [{filename: 'assets/pick-reasons.css', status: 'renamed', previous_filename: 'assets/pick-reasons.js'}],
    [paths('analytics')[0], paths('analytics')[0]], [{filename: 'assets/pick-reasons.css', status: 'modified', previous_filename: 'index.html'}]]) {
    const m = mock({openPages: [[pull(22, 'usability')]], files: {22: files}});
    await assert.rejects(inspect(m), /files|scope/);
  }
});

test('deleted repository, wrong base, invalid state and malformed pending records fail closed', async () => {
  for (const item of [null, {number: 1}, pull(0, 'analytics'), pull(22, 'usability', {state: 'closed'}),
    pull(22, 'usability', {base: {ref: 'other'}}), pull(22, 'usability', {head: {ref: 'bot/improvement-22', repo: null}})]) {
    const m = mock({openPages: [[item]]});
    await assert.rejects(inspect(m), /queue|pull.request|repository/);
  }
});

test('open pagination is complete and bounded without accepting duplicate records', async () => {
  const page = offset => Array.from({length: 100}, (_, i) => pull(offset + i + 1));
  const m = mock({openPages: [page(0), [pull(201, 'analytics')]], files: {201: paths('analytics')}});
  const r = await inspect(m); assert.equal(r.queue.open[0].number, 201);
  for (const openPages of [[page(0), page(100), page(200)], [[pull(1), pull(1)]], [Array(101).fill(pull(1))]]) {
    await assert.rejects(inspect(mock({openPages})), /bounded|queue|Duplicate/);
  }
  await assert.rejects(Q.listOpen(async () => ({items: []})), /queue/);
});

test('recent rejection pauses its scope for seven days while other scopes can progress', async () => {
  const m = mock({closedPages: [[closed(17, 'consistency')]], files: {17: paths('consistency')}});
  const r = await inspect(m);
  assert.equal(r.selectedTask, 'analytics');
  const consistency = r.queue.tasks.find(task => task.taskId === 'consistency');
  assert.equal(consistency.status, 'cooldown');
  assert.equal(consistency.cooldownUntil, iso(Q.HISTORY_MS - 1000));
  assert.deepEqual(r.queue.progress, {open: 0, merged: 0, closedUnmerged: 1});
  const requested = await inspect(m, {focus: 'consistency'});
  assert.equal(requested.selectedTask, null); assert.equal(requested.status, 'cooldown');
});

test('merged proposals appear in seven-day progress without rejecting their scope', async () => {
  const m = mock({closedPages: [[closed(19, 'consistency', {merged_at: iso(-1000)})]], files: {19: paths('consistency')}});
  const r = await inspect(m);
  assert.equal(r.selectedTask, 'consistency');
  assert.deepEqual(r.queue.progress, {open: 0, merged: 1, closedUnmerged: 0});
  assert.equal(r.queue.recentClosed[0].outcome, 'merged');
  assert.equal(r.queue.recentClosed[0].cooldownUntil, undefined);
});

test('expired rejections leave the scope eligible and do not require a file-list read', async () => {
  const old = iso(-Q.HISTORY_MS - 1);
  const m = mock({closedPages: [[closed(17, 'consistency', {updated_at: old, closed_at: old})]]});
  const r = await inspect(m);
  assert.equal(r.selectedTask, 'consistency'); assert.equal(r.queue.recentClosed.length, 0);
  assert.equal(m.calls.filter(route => route.includes('/files?')).length, 0);
});

test('several rejected proposals extend scope cooldown through the latest closure', async () => {
  const recent = closed(18, 'analytics'), earlier = closed(17, 'analytics', {updated_at: iso(-86400000), closed_at: iso(-86400000)});
  const m = mock({closedPages: [[recent, earlier]], files: {18: paths('analytics'), 17: paths('analytics')}});
  const r = await inspect(m, {focus: 'analytics'});
  assert.equal(r.canDraft, false);
  assert.equal(r.queue.tasks.find(task => task.taskId === 'analytics').cooldownUntil, iso(Q.HISTORY_MS - 1000));
  assert.equal(r.queue.progress.closedUnmerged, 2);
});

test('closed history stops only when its bounded complete window can be established', async () => {
  const full = offset => Array.from({length: 100}, (_, i) => closed(offset + i + 1));
  const paged = mock({closedPages: [full(0), [closed(201, 'analytics')]], files: {201: paths('analytics')}});
  assert.equal((await inspect(paged)).queue.history.scanned, 101);
  await assert.rejects(inspect(mock({closedPages: [full(0), full(100), full(200)]})), /bounded/);
  const old = iso(-Q.HISTORY_MS - 1);
  const oldPage = full(0).map(item => ({...item, updated_at: old, closed_at: old}));
  const m = mock({closedPages: [oldPage]});
  const r = await inspect(m); assert.equal(r.queue.history.complete, true); assert.equal(r.queue.history.scanned, 100);
  assert.equal(m.calls.filter(route => route.startsWith('/pulls?state=closed')).length, 1);
});

test('unordered, inconsistent, ambiguous and future history stops editing', async () => {
  for (const closedPages of [[closed(1), closed(2, undefined, {updated_at: iso(-500), closed_at: iso(-500)})],
    [closed(1, 'analytics', {updated_at: 'bad'})], [closed(1, 'analytics', {closed_at: iso(300001), updated_at: iso(300001)})],
    [closed(1, 'analytics', {updated_at: iso(-2000)})], [closed(1, 'analytics', {merged_at: iso(-500)})],
    [closed(1, 'analytics', {merged_at: undefined})], [closed(1, 'analytics', {state: 'open'})],
    [closed(1), closed(1)], Array(101).fill(closed(1))]) {
    await assert.rejects(inspect(mock({closedPages: [closedPages]})), /history|timestamp|chronology|Duplicate|closed/);
  }
});

test('too many recent bot records or an unclassifiable rejection fails closed', async () => {
  const many = Array.from({length: Q.MAX_RECENT_BOT_PULLS + 1}, (_, i) => closed(i + 1, 'analytics'));
  await assert.rejects(inspect(mock({closedPages: [many]})), /bounded/);
  await assert.rejects(inspect(mock({closedPages: [[closed(22, 'analytics')]], files: {22: [{filename: 'index.html', status: 'modified'}]}})), /scope/);
});

test('invalid focus, clock, warning count and proposed file scope make no calls', async () => {
  for (const change of [{focus: 'arbitrary'}, {now: Infinity}, {warnings: -1}, {warnings: 1.1},
    {focus: 'usability', changedPaths: ['assets/homepage-feed.js']}, {changedPaths: []}]) {
    const m = mock(); await assert.rejects(inspect(m, change), /input|paths/); assert.equal(m.calls.length, 0);
  }
});

test('queue report carries fixed goals, review links and honest history limits', async () => {
  const m = mock({openPages: [[pull(22, 'usability', {title: '@everyone malicious'})]],
    closedPages: [[closed(17, 'analytics')]], files: {22: paths('usability'), 17: paths('analytics')}});
  const result = {...await inspect(m), generatedAt: iso(0), requestedFocus: 'balanced'};
  const md = Q.queueMarkdown(result);
  assert.match(md, /pull\/22/); assert.match(md, /pull\/17/); assert.match(md, /seven days/); assert.match(md, /three open bot proposals/);
  assert.match(md, /3 pages of 100/); assert.match(md, /Closed without merging: \*\*1\*\*/);
  assert.ok(!md.includes('@everyone')); assert.ok(!md.includes('malicious'));
});
