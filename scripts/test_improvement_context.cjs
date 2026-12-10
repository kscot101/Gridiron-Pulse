'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {evidenceContext} = require('./improvement_context.cjs');
const SHA = 'a'.repeat(40), NOW = Date.parse('2026-12-10T15:00:00Z');
function fixture() {
  const reportDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-context-'));
  const base = {schemaVersion: 1, sourceCommit: SHA, generatedAt: new Date(NOW).toISOString(), status: 'measured'};
  const write = (name, value) => fs.writeFileSync(path.join(reportDir, name), JSON.stringify(value));
  return {reportDir, base, write, clean: () => fs.rmSync(reportDir, {recursive: true, force: true}), run: () => evidenceContext({reportDir, sourceCommit: SHA, now: NOW})};
}
test('missing optional reports are explicitly unavailable', () => {
  const f = fixture(); try { const result = f.run(); assert.equal(result.analyticsLab.status, 'unavailable'); assert.equal(result.sourceMetadata.status, 'unavailable'); assert.equal(result.proposalQueue.status, 'unavailable'); } finally { f.clean(); }
});
test('fresh independent evidence retains its measurement limitations', () => {
  const f = fixture(); try {
    f.write('analytics-summary.json', {...f.base, limitation: 'Stored timestamps are not independent proof of pregame capture.', paired: [{n: 4, deltaMae: 2}]});
    f.write('research-summary.json', {...f.base, status: 'unverified', limitation: 'Metadata is not current-week data coverage.'});
    const result = f.run(); assert.equal(result.analyticsLab.paired[0].n, 4); assert.match(result.analyticsLab.limitation, /not independent/); assert.equal(result.sourceMetadata.status, 'unverified');
  } finally { f.clean(); }
});
test('stale future malformed and wrong-checkout artifacts fail before model preparation', () => {
  for (const change of [{generatedAt: '2026-12-10T12:00:00Z'}, {generatedAt: '2026-12-10T15:06:00Z'}, {sourceCommit: 'b'.repeat(40)}, {generatedAt: '2026-12-10'}, {schemaVersion: 2}]) {
    const f = fixture(); try { f.write('analytics-summary.json', {...f.base, ...change}); assert.throws(f.run); } finally { f.clean(); }
  }
});
test('oversized evidence and symlinks cannot enter the model packet', () => {
  const f = fixture(); try {
    f.write('analytics-summary.json', {...f.base, text: 'x'.repeat(3072)}); assert.throws(f.run);
    fs.rmSync(path.join(f.reportDir, 'analytics-summary.json')); f.write('source.json', f.base);
    fs.symlinkSync(path.join(f.reportDir, 'source.json'), path.join(f.reportDir, 'analytics-summary.json')); assert.throws(f.run);
  } finally { f.clean(); }
});
test('queue evidence removes PR titles bodies arbitrary URLs and unbounded history', () => {
  const f = fixture(); try {
    f.write('queue.json', {schemaVersion: 2, generatedAt: f.base.generatedAt, baseCommit: SHA, canDraft: true, selectedTask: 'analytics',
      queue: {capacity: 3, open: [{number: 22, taskId: 'usability', url: 'https://untrusted.example', title: 'UNTRUSTED_TITLE', body: 'UNTRUSTED_BODY'}],
        tasks: ['consistency', 'analytics', 'usability'].map(taskId => ({taskId, status: taskId === 'analytics' ? 'selected' : taskId === 'usability' ? 'awaiting-review' : 'available', priority: 50, reason: 'UNTRUSTED_REASON'})),
        progress: {open: 1, merged: 2, closedUnmerged: 1}, history: {complete: true}}});
    const result = f.run().proposalQueue;
    assert.equal(result.selectedTask, 'analytics'); assert.equal(result.recentSevenDayProgress.merged, 2);
    assert.equal(result.open[0].url, 'https://github.com/kscot101/Gridiron-Pulse/pull/22');
    assert.ok(!JSON.stringify(result).includes('UNTRUSTED')); assert.ok(!JSON.stringify(result).includes('untrusted.example'));
  } finally { f.clean(); }
});
