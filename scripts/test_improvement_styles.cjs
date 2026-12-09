'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {test} = require('node:test');
const {PARSER_VERSION, checkStyles} = require('./check_improvement_styles.cjs');
const ROOT = path.resolve(__dirname, '..');
const FILE = 'assets/pick-reasons.css';
const valid = (after = '.gp-pick-details summary { min-height: 44px; }', relative = FILE) => ({files: [{path: relative, after}]});
const row = (passed, relative = FILE) => [{id: 'css:' + relative, passed, kind: 'css'}];

function fakeParser(nodes = [], parseHook) {
  return {
    version: PARSER_VERSION,
    parse(source, options) {
      if (parseHook) parseHook(source, options);
      return {type: 'StyleSheet'};
    },
    walk(ast, visit) { visit(ast); for (const node of nodes) visit(node); },
  };
}

test('trusted CSS parser is mandatory and pinned to the documented version', () => {
  for (const parser of [undefined, {}, {version: '3.2.0', parse() {}, walk() {}}, {version: PARSER_VERSION, parse() {}}, {version: PARSER_VERSION, walk() {}}]) {
    assert.throws(() => checkStyles(valid(), {parser}), {message: 'The pinned trusted CSS parser is required.'});
  }
  assert.deepEqual(checkStyles(valid(), {parser: fakeParser()}), row(true));
});

test('CSS is parsed with full value parsing and a throwing recovery callback', () => {
  let calls = 0;
  const parser = fakeParser([], (source, options) => {
    calls++; assert.equal(source, valid().files[0].after);
    assert.equal(options.context, 'stylesheet'); assert.equal(options.positions, false);
    assert.equal(options.parseValue, true); assert.equal(options.parseCustomProperty, true);
    assert.equal(options.parseAtrulePrelude, true); assert.equal(options.parseRulePrelude, true);
    assert.throws(() => options.onParseError(new Error('PRIVATE CANDIDATE TEXT')), {message: 'CSS validation rejected the stylesheet.'});
  });
  assert.deepEqual(checkStyles(valid(), {parser}), row(true)); assert.equal(calls, 1);
});

test('the checker parses only changed approved CSS files and never JavaScript', () => {
  let calls = 0;
  const candidate = {files: [{path: 'assets/pick-reasons.js', after: 'throw new Error("must never execute");'}, ...valid().files]};
  const parser = fakeParser([], () => { calls++; });
  const before = JSON.stringify(candidate);
  assert.deepEqual(checkStyles(candidate, {parser}), row(true));
  assert.equal(calls, 1); assert.equal(JSON.stringify(candidate), before);
  assert.deepEqual(checkStyles({files: [{path: 'assets/homepage-feed.js', after: 'INVALID JAVASCRIPT'}]}, {parser}), []);
  assert.equal(calls, 1);
});

test('invalid or unexpected inputs cannot create diagnostic names from candidate strings', () => {
  for (const candidate of [null, {}, {files: null}, valid('a{}', '../private.css'), valid('a{}', 'PRIVATE CANDIDATE TEXT.css'), valid(null), {files: [...valid().files, ...valid().files]}, valid('x'.repeat(262145))]) {
    assert.throws(() => checkStyles(candidate, {parser: fakeParser()}), {message: 'Invalid CSS validation input.'});
  }
});

test('imports, resource nodes and escaped spellings fail closed', () => {
  const nodes = [
    {type: 'Url', value: 'https://example.invalid/style.png'},
    {type: 'Url', value: './local.png'},
    {type: 'Url', value: 'data:image/png;base64,unused'},
    {type: 'Atrule', name: 'import'}, {type: 'Atrule', name: 'IMPORT'}, {type: 'Atrule', name: '\\69mport'},
    {type: 'Function', name: 'url'}, {type: 'Function', name: 'u\\72l'},
    {type: 'Function', name: 'image-set'}, {type: 'Function', name: '-webkit-image-set'},
    {type: 'Function', name: 'image'}, {type: 'Function', name: 'src'},
  ];
  for (const node of nodes) assert.deepEqual(checkStyles(valid(), {parser: fakeParser([node])}), row(false), JSON.stringify(node));
});

test('legacy executable declarations/functions and Raw fallback nodes are rejected', () => {
  const nodes = [
    {type: 'Function', name: 'expression'}, {type: 'Function', name: 'EXPRESSION'}, {type: 'Function', name: 'e\\78pression'},
    {type: 'Declaration', property: '-moz-binding'}, {type: 'Declaration', property: '-MOZ-BINDING'}, {type: 'Declaration', property: '-moz-b\\69nding'},
    {type: 'Declaration', property: 'behavior'}, {type: 'Declaration', property: '-ms-behavior'},
    {type: 'Raw', value: 'PRIVATE CANDIDATE TEXT'},
  ];
  for (const node of nodes) assert.deepEqual(checkStyles(valid(), {parser: fakeParser([node])}), row(false), JSON.stringify(node));
});

test('normal rules, selectors, custom property values and safe functions are allowed', () => {
  const parser = fakeParser([
    {type: 'Atrule', name: 'media'}, {type: 'Rule'}, {type: 'SelectorList'},
    {type: 'Declaration', property: '--gap'}, {type: 'Declaration', property: 'min-height'},
    {type: 'Function', name: 'var'}, {type: 'Function', name: 'calc'}, {type: 'Function', name: 'clamp'},
    {type: 'String', value: 'url(https://example.invalid/) is explanatory text'},
  ]);
  assert.deepEqual(checkStyles(valid(), {parser}), row(true));
});

test('parser errors, recovery warnings and unexpected AST values expose no candidate diagnostics', () => {
  const parsers = [
    fakeParser([], () => { throw new Error('PRIVATE CANDIDATE TEXT'); }),
    fakeParser([], (_, options) => options.onParseError(new Error('PRIVATE CANDIDATE TEXT'))),
    {...fakeParser(), walk() { throw new Error('PRIVATE CANDIDATE TEXT'); }},
    {...fakeParser(), parse() { return {type: 'Raw', value: 'PRIVATE CANDIDATE TEXT'}; }},
    fakeParser([null]),
  ];
  for (const parser of parsers) {
    const result = checkStyles(valid(), {parser}); assert.deepEqual(result, row(false));
    assert.ok(!JSON.stringify(result).includes('PRIVATE'));
  }
});

test('unclosed or mismatched syntax is rejected even if a tolerant parser would recover', () => {
  for (const source of ['a { color: red;', 'a { width: calc(1px + 2px; }', 'a[title="value"] { color: red; ]', 'a { color: red; } /* unfinished', 'a { content: "unfinished; }', 'a { content: "bad\nline"; }', 'a { color: red; }\\']) {
    let calls = 0;
    assert.deepEqual(checkStyles(valid(source), {parser: fakeParser([], () => { calls++; })}), row(false), source);
    assert.equal(calls, 0);
  }
});

test('balanced-source check respects comments, quoted delimiters, escapes and media queries', () => {
  for (const source of [
    '/* { ignored */ a[title="}"] { content: "["; }',
    'a { content: "escaped \\" } ("; }',
    '.name\\{ { padding: 2px; }',
    'a { content: "continued\\\nline"; }',
    '@media (max-width: 600px) { a { width: calc(100% - 2px); } }',
  ]) assert.deepEqual(checkStyles(valid(source), {parser: fakeParser()}), row(true), source);
});

test('each changed stylesheet receives its own fixed result', () => {
  const candidate = {files: [{path: 'assets/homepage-responsive.css', after: 'a { color: red;' }, ...valid().files]};
  assert.deepEqual(checkStyles(candidate, {parser: fakeParser()}), [...row(false, 'assets/homepage-responsive.css'), ...row(true)]);
});

// CI installs this outside the candidate and supplies its absolute module path.
// No automatic dependency installation or candidate-relative fallback occurs.
let realParser;
const modulePath = process.env.GRIDIRON_CSS_TREE_PATH;
if (modulePath) {
  assert.ok(path.isAbsolute(modulePath), 'GRIDIRON_CSS_TREE_PATH must be absolute');
  const resolved = fs.realpathSync(modulePath);
  assert.ok(!resolved.startsWith(fs.realpathSync(ROOT) + path.sep), 'CSS parser must be installed outside the repository');
  realParser = require(resolved);
  assert.equal(realParser.version, PARSER_VERSION);
}

test('real pinned parser accepts both approved existing stylesheets and a small spacing edit', {skip: !realParser}, () => {
  for (const relative of ['assets/homepage-responsive.css', 'assets/pick-reasons.css']) {
    const source = fs.readFileSync(path.join(ROOT, relative), 'utf8');
    assert.deepEqual(checkStyles(valid(source, relative), {parser: realParser}), row(true, relative));
    const edited = source.replace('min-height:28px', 'min-height:44px');
    assert.deepEqual(checkStyles(valid(edited, relative), {parser: realParser}), row(true, relative));
  }
});

test('real pinned parser rejects malformed CSS, resource loading and legacy executable CSS', {skip: !realParser}, () => {
  for (const source of [
    '.a { color red; }', '.a { color: red; } }', '.a { color: red;',
    '@import "https://example.invalid/style.css";', '@\\69mport "https://example.invalid/style.css";',
    '.a { background: url(https://example.invalid/a.png); }', '.a { background: u\\72l("https://example.invalid/a.png"); }',
    '.a { --remote: url(https://example.invalid/a.png); background: var(--remote); }',
    '.a { background: image-set("https://example.invalid/a.png" 1x); }',
    '.a { width: expression(alert(1)); }', '.a { width: e\\78pression(alert(1)); }',
    '.a { -moz-binding: none; }', '.a { -moz-b\\69nding: none; }', '.a { behavior: unused; }',
  ]) assert.deepEqual(checkStyles(valid(source), {parser: realParser}), row(false), source);
});
