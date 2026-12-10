#!/usr/bin/env node
'use strict';
// Observe fixed public release metadata. Do not fetch datasets or execute source content.
const fs = require('node:fs');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const ROOT = path.resolve(__dirname, '..');
const LIMITS = Object.freeze({timeoutMs: 8000, maxBytes: 1024 * 1024, maxAssets: 1024, maxSummaryBytes: 2500});
const API = 'https://api.github.com/repos/nflverse/nflverse-data/releases/tags/';
const SOURCES = Object.freeze([
  {id: 'stats_player', title: 'nflverse weekly player statistics', documentation: 'https://nflreadr.nflverse.com/reference/load_player_stats.html', assetScope: 'selected-season'},
  {id: 'pbp', title: 'nflverse play-by-play', documentation: 'https://nflreadr.nflverse.com/reference/load_pbp.html', assetScope: 'selected-season'},
  {id: 'nextgen_stats', title: 'NFL Next Gen Stats through nflverse', documentation: 'https://nflreadr.nflverse.com/reference/load_nextgen_stats.html', assetScope: 'all-seasons'},
].map(item => Object.freeze({...item, metadataUrl: API + item.id, releaseUrl: 'https://github.com/nflverse/nflverse-data/releases/tag/' + item.id})));
const REFERENCES = Object.freeze({
  checkedAt: '2026-12-10',
  availability: 'https://nflreadr.nflverse.com/articles/nflverse_data_schedule.html',
  licensing: 'https://github.com/nflverse#licensing',
  licenseText: 'https://github.com/nflverse/nflverse-data/blob/main/LICENSE.md',
  license: 'CC-BY-4.0, subject to dataset-specific release terms',
  attribution: 'Attribute nflverse and the upstream provider where applicable; attribute NFL Next Gen Stats for NGS-derived work.',
  licenseLimit: 'Pinned documentation review, not live license verification. Check the relevant release terms before adopting or redistributing data. FTN has separate share-alike terms and is not monitored here.',
});
const LIMITATIONS = Object.freeze([
  'Metadata timestamps do not verify game coverage, data freshness, statistical accuracy, or predictive value.',
  'No prior observation was compared; this report does not establish that a source changed.',
  'No datasets were downloaded, licensed anew, ingested, executed, or used to change the site.',
  'Player statistics and play-by-play may receive later corrections. NGS covers qualifying players only; its all-season assets do not verify selected-season coverage.',
]);
const REASONS = Object.freeze({
  observed: 'Selected release metadata was observed; underlying data was not inspected.',
  timeout: 'The bounded metadata request timed out; this source is unverified.',
  request_failed: 'The metadata request failed; this source is unverified.',
  redirect_rejected: 'The response did not remain at the fixed metadata endpoint.',
  http_error: 'The metadata endpoint did not return HTTP 200; this source is unverified.',
  too_large: 'The metadata response exceeded the size limit; this source is unverified.',
  invalid_json: 'The metadata response was not valid JSON; this source is unverified.',
  invalid_metadata: 'The release metadata did not match the expected bounded schema.',
  expected_assets_missing: 'The release did not list any of the fixed expected assets; their availability is unverified.',
});
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
class MetadataError extends Error {
  constructor(code) { super(code); this.code = code; }
}
function fail(code) { throw new MetadataError(code); }
function expectedSeason(now = Date.now()) {
  const date = new Date(now);
  if (!Number.isFinite(date.valueOf())) throw new Error('Invalid research clock.');
  const season = date.getUTCFullYear() - (date.getUTCMonth() < 2 ? 1 : 0);
  if (season < 1999 || season > 9999) throw new Error('Research season is outside supported bounds.');
  return season;
}
function fixedSource(spec) {
  const fixed = SOURCES.find(item => item.id === spec?.id && item.metadataUrl === spec?.metadataUrl);
  if (!fixed) throw new Error('Metadata endpoint is not approved.');
  return fixed;
}
function expectedAssets(spec, season) {
  const fixed = fixedSource(spec);
  if (!Number.isSafeInteger(season) || season < 1999 || season > 9999) throw new Error('Invalid research season.');
  if (fixed.id === 'stats_player') return [`stats_player_week_${season}.csv`];
  if (fixed.id === 'pbp') return [`play_by_play_${season}.csv`];
  // Official nflreadr loads across seasons, then filters rows. The live release
  // stores its CSV assets compressed; names verified from release metadata.
  return ['ngs_passing.csv.gz', 'ngs_receiving.csv.gz', 'ngs_rushing.csv.gz'];
}
function timestamp(value, now, optional = false) {
  if (optional && value == null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) fail('invalid_metadata');
  const at = Date.parse(value);
  if (!Number.isFinite(at) || at > now + 300000) fail('invalid_metadata');
  const canonical = new Date(at).toISOString();
  if (canonical.slice(0, 19) !== value.slice(0, 19)) fail('invalid_metadata');
  return canonical;
}
function selectMetadata(payload, spec, now) {
  const fixed = fixedSource(spec), names = expectedAssets(fixed, expectedSeason(now));
  if (!object(payload) || payload.tag_name !== fixed.id || !Number.isSafeInteger(payload.id) || payload.id < 1 ||
      payload.draft !== false || payload.prerelease !== false || !Array.isArray(payload.assets) || payload.assets.length > LIMITS.maxAssets) fail('invalid_metadata');
  const releaseUpdatedAt = timestamp(payload.updated_at, now, true);
  const selected = new Map();
  for (const asset of payload.assets) {
    // Do not copy prose, URLs, user fields, or arbitrary asset names into reports.
    if (!object(asset) || !names.includes(asset.name)) continue;
    if (selected.has(asset.name) || asset.state !== 'uploaded' || !Number.isSafeInteger(asset.size) || asset.size < 0) fail('invalid_metadata');
    selected.set(asset.name, {name: asset.name, size: asset.size, updatedAt: timestamp(asset.updated_at, now)});
  }
  if (!selected.size) fail('expected_assets_missing');
  const assets = names.filter(name => selected.has(name)).map(name => selected.get(name));
  const metadata = {releaseId: payload.id, tag: fixed.id, releaseUpdatedAt, assetScope: fixed.assetScope, assets,
    missingExpectedAssets: names.filter(name => !selected.has(name))};
  return {...metadata, metadataDigest: createHash('sha256').update(JSON.stringify(metadata)).digest('hex')};
}
function cancel(body) {
  try { const promise = body?.cancel(); if (promise?.catch) promise.catch(() => {}); } catch { /* Bounded request result is retained. */ }
}
async function observeSource(spec, {fetchImpl = globalThis.fetch, now = Date.now(), timeoutMs = LIMITS.timeoutMs, maxBytes = LIMITS.maxBytes} = {}) {
  const fixed = fixedSource(spec);
  expectedSeason(now);
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > LIMITS.timeoutMs ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > LIMITS.maxBytes) throw new Error('Invalid metadata request bounds.');
  const observation = {id: fixed.id, metadataUrl: fixed.metadataUrl, observedAt: new Date(now).toISOString(),
    assetScope: fixed.assetScope, httpStatus: null, bytes: 0};
  const controller = new AbortController();
  let reader, timer, stopped = false;
  const deadline = new Promise((resolve, reject) => {
    timer = setTimeout(() => { stopped = true; controller.abort(); cancel(reader); reject(new MetadataError('timeout')); }, timeoutMs);
  });
  try {
    const metadata = await Promise.race([deadline, (async () => {
      const response = await fetchImpl(fixed.metadataUrl, {method: 'GET', redirect: 'error', credentials: 'omit', signal: controller.signal,
        headers: {Accept: 'application/vnd.github+json', 'User-Agent': 'GridironPulse-MetadataResearch/1', 'X-GitHub-Api-Version': '2022-11-28'}});
      if (stopped) { cancel(response?.body); fail('timeout'); }
      if (response.redirected || response.url && response.url !== fixed.metadataUrl) { cancel(response.body); fail('redirect_rejected'); }
      observation.httpStatus = Number.isSafeInteger(response.status) && response.status >= 100 && response.status <= 599 ? response.status : null;
      if (response.status !== 200) { cancel(response.body); fail('http_error'); }
      const contentType = response.headers?.get('content-type') || '';
      if (!/^application\/(?:json|vnd\.github\+json)(?:\s*;|$)/i.test(contentType)) { cancel(response.body); fail('invalid_json'); }
      const length = response.headers?.get('content-length');
      if (length && /^\d+$/.test(length) && Number(length) > maxBytes) { cancel(response.body); fail('too_large'); }
      if (!response.body || typeof response.body.getReader !== 'function') fail('invalid_json');
      reader = response.body.getReader();
      const chunks = [];
      for (;;) {
        if (stopped) fail('timeout');
        const {done, value} = await reader.read();
        if (done) break;
        observation.bytes += value.byteLength;
        if (observation.bytes > maxBytes) { cancel(reader); fail('too_large'); }
        chunks.push(Buffer.from(value));
      }
      let payload;
      try { payload = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks))); }
      catch { fail('invalid_json'); }
      return selectMetadata(payload, fixed, now);
    })()]);
    return {...observation, status: 'observed', reason: 'observed', detail: REASONS.observed, ...metadata};
  } catch (error) {
    const reason = stopped ? 'timeout' : error instanceof MetadataError && Object.hasOwn(REASONS, error.code) ? error.code : 'request_failed';
    return {...observation, status: 'unverified', reason, detail: REASONS[reason], assets: []};
  } finally {
    clearTimeout(timer);
    try { reader?.releaseLock(); } catch { /* A cancelled read may still be settling. */ }
  }
}
function sourceCommit(env = process.env) {
  if (/^[a-f\d]{40}$/i.test(env.GITHUB_SHA || '')) return env.GITHUB_SHA;
  const result = spawnSync('git', ['rev-parse', 'HEAD'], {cwd: ROOT, encoding: 'utf8', timeout: 5000, maxBuffer: 4096});
  const commit = result.status === 0 ? result.stdout.trim() : '';
  return /^[a-f\d]{40}$/i.test(commit) ? commit : null;
}
async function research({fetchImpl = globalThis.fetch, now = Date.now(), env = process.env, timeoutMs = LIMITS.timeoutMs, maxBytes = LIMITS.maxBytes} = {}) {
  const season = expectedSeason(now);
  // Three fixed public requests, each attempted once. There is no discovery loop.
  const sources = await Promise.all(SOURCES.map(spec => observeSource(spec, {fetchImpl, now, timeoutMs, maxBytes})));
  const counts = {observed: sources.filter(item => item.status === 'observed').length, unverified: sources.filter(item => item.status === 'unverified').length};
  return {schemaVersion: 1, generatedAt: new Date(now).toISOString(), sourceCommit: sourceCommit(env), mode: 'public-metadata-only',
    season, seasonBasis: 'UTC calendar year, using the previous NFL season in January and February.',
    comparison: 'not_performed', datasetsDownloaded: 0, counts, sources,
    references: {...REFERENCES}, documentation: SOURCES.map(({id, documentation, releaseUrl}) => ({id, documentation, releaseUrl})),
    limitations: [...LIMITATIONS]};
}
function compactSummary(report) {
  const summary = {schemaVersion: 1, generatedAt: report.generatedAt, sourceCommit: report.sourceCommit, mode: report.mode,
    season: report.season, comparison: 'not_performed', datasetsDownloaded: 0, counts: report.counts,
    sources: report.sources.map(item => ({id: item.id, status: item.status, reason: item.reason, httpStatus: item.httpStatus,
      assetScope: item.assetScope, releaseUpdatedAt: item.releaseUpdatedAt ?? null,
      assets: item.assets.map(({name, size, updatedAt}) => ({name, size, updatedAt})),
      missingExpectedAssets: item.missingExpectedAssets || []})),
    limits: 'Metadata only; no prior comparison, dataset inspection, current-season coverage verification, accuracy evaluation, or live license review.'};
  if (Buffer.byteLength(JSON.stringify(summary) + '\n') >= LIMITS.maxSummaryBytes) throw new Error('Research summary exceeds its size limit.');
  return summary;
}
const md = value => String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/[&<>|\[\]`*_\\]/g, char => `&#${char.charCodeAt(0)};`);
function reportMarkdown(report) {
  const lines = ['# Gridiron Pulse source metadata research', '',
    `Generated: ${report.generatedAt}. Source commit: ${report.sourceCommit || 'unverified'}.`, '',
    `Observed sources: **${report.counts.observed}**. Unverified sources: **${report.counts.unverified}**. Selected NFL season: **${report.season}**.`, '',
    'This run observes release metadata only. No earlier observation was compared, so no source-change claim is made.', '',
    '| Source | Result | HTTP | Selected asset metadata |', '| --- | --- | --- |'];
  for (const item of report.sources) {
    const assets = item.assets.map(asset => `${asset.name}: ${asset.updatedAt}, ${asset.size} bytes`).join('; ');
    lines.push(`| [${md(item.id)}](${item.metadataUrl}) | ${md(item.status)} | ${item.httpStatus || 'Unverified'} | ${md(assets || item.detail)} |`);
    if (item.missingExpectedAssets?.length) lines.push(`| ${md(item.id)} expected assets | Unverified availability | — | ${md(item.missingExpectedAssets.join(', '))} |`);
  }
  lines.push('', '## Interpretation limits', '', ...report.limitations.map(item => '- ' + item), '',
    'Selection uses the current UTC year, with the preceding NFL season selected in January and February. NGS uses fixed all-season files; their timestamps cannot establish selected-season coverage.', '',
    '## Pinned source and licensing notes', '',
    `Documentation checked ${REFERENCES.checkedAt}; these pages were not re-read by this metadata run.`, '',
    `License: ${REFERENCES.license}. ${REFERENCES.attribution}`, '', REFERENCES.licenseLimit, '',
    `[Licensing statement](${REFERENCES.licensing}) · [License text](${REFERENCES.licenseText}) · [Update schedule](${REFERENCES.availability})`, '',
    ...SOURCES.map(item => `- [${item.title}](${item.documentation})`));
  return lines.join('\n') + '\n';
}
function writeReports(report, outputDir) {
  const summary = compactSummary(report), directory = path.resolve(outputDir);
  fs.mkdirSync(directory, {recursive: true});
  const directoryStat = fs.lstatSync(directory);
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) throw new Error('Research output must be a real directory, not a symlink.');
  const files = [['research-report.json', JSON.stringify(report, null, 2) + '\n'], ['research-report.md', reportMarkdown(report)],
    ['research-summary.json', JSON.stringify(summary) + '\n']];
  for (const [name, text] of files) {
    const fd = fs.openSync(path.join(directory, name), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, 0o644);
    try { fs.writeFileSync(fd, text); } finally { fs.closeSync(fd); }
  }
  return {directory, summary};
}
async function main(args, {log = console.log, ...options} = {}) {
  let output = 'improvement-report';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--output-dir' && args[i + 1] && !args[i + 1].startsWith('--')) output = args[++i];
    else throw new Error('Usage: node scripts/improvement_research.cjs [--output-dir DIRECTORY]');
  }
  const report = await research(options), result = writeReports(report, output);
  log(JSON.stringify({counts: report.counts, comparison: report.comparison, datasetsDownloaded: 0, outputDirectory: result.directory}));
  // Public-source failures are evidence, not a reason to block unrelated checks.
  return {report, ...result};
}
module.exports = {SOURCES, LIMITS, expectedSeason, expectedAssets, selectMetadata, observeSource, sourceCommit, research, compactSummary, reportMarkdown, writeReports, main};
if (require.main === module) main(process.argv.slice(2)).catch(() => { console.error('Source metadata research could not complete or write its reports.'); process.exitCode = 1; });
