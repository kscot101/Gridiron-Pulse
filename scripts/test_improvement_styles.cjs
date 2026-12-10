'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {test} = require('node:test');
const {PARSER_VERSION, checkStyles: checkStylesWithRoot} = require('./check_improvement_styles.cjs');
const ROOT = path.resolve(__dirname, '..');
const FILE = 'assets/pick-reasons.css';
const checkStyles = (candidate, options = {}) => checkStylesWithRoot(candidate, {root: ROOT, ...options});
const valid = (after = '.gp-pick-details summary { min-height: 44px; }', relative = FILE, before) => ({files: [{path: relative, before: before ?? (['assets/homepage-responsive.css', FILE].includes(relative) ? fs.readFileSync(path.join(ROOT, relative), 'utf8') : ''), after}]});
const row = (passed, relative = FILE) => [{id: 'css:' + relative, passed, kind: 'css'}];

function fakeParser(nodes = [], parseHook) {
  return {
    version: PARSER_VERSION,
    parse(source, options) {
      if (parseHook && options.onParseError) parseHook(source, options);
      return {type: 'StyleSheet', children: []};
    },
    walk(ast, visit) { visit(ast); for (const node of nodes) visit(node); },
    generate(node) { return node.text || ''; },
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

test('the checker never parses or executes candidate JavaScript and preserves its input', () => {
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
  }
  const source = fs.readFileSync(path.join(ROOT, FILE), 'utf8');
  const target = /(\.gp-pick-details\s+summary\s*\{[^}]*?\bmin-height\s*:\s*)(\d+(?:\.\d+)?)px\b/g;
  const matches = [...source.matchAll(target)];
  assert.equal(matches.length, 1, 'Expected one numeric summary min-height to exercise');
  const height = Number(matches[0][2]) + 2;
  const edited = source.replace(matches[0][0], matches[0][1] + height + 'px');
  assert.notEqual(edited, source, 'The real stylesheet check must exercise an actual edit');
  assert.equal(Number([...edited.matchAll(target)][0][2]), height);
  assert.deepEqual(checkStyles(valid(edited, FILE, source), {parser: realParser}), row(true));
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

function cascadeFixture(t, earlier = '', later = '', extra = '') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gridiron-css-order-'));
  t.after(() => fs.rmSync(root, {recursive: true, force: true}));
  fs.mkdirSync(path.join(root, 'assets'));
  fs.writeFileSync(path.join(root, 'assets/homepage-responsive.css'), earlier);
  fs.writeFileSync(path.join(root, FILE), later);
  fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><head>' +
    '<link rel="stylesheet" href="./assets/homepage-responsive.css?v=1">' +
    '<link rel="stylesheet" href="./assets/pick-reasons.css">' + extra + '</head>');
  return root;
}

test('CSS ordering requires a trusted root, an existing baseline, and one identifiable stylesheet load', {skip: !realParser}, t => {
  assert.deepEqual(checkStylesWithRoot(valid(), {parser: realParser}), row(false));
  const root = cascadeFixture(t, '', '');
  const candidate = valid('.a{padding:8px}', 'assets/homepage-responsive.css', '');
  for (const html of ['<head></head>', '<link rel="stylesheet" href="./assets/homepage-responsive.css"><link rel="stylesheet" href="./assets/homepage-responsive.css">',
    '<base href="https://example.invalid"><link rel="stylesheet" href="./assets/homepage-responsive.css">',
    '<link rel="stylesheet" href="./assets/homepage-responsive.css"><link rel="stylesheet" href="https://example.invalid/unknown.css">']) {
    fs.writeFileSync(path.join(root, 'index.html'), html);
    assert.deepEqual(checkStyles(candidate, {parser: realParser, root}), row(false, 'assets/homepage-responsive.css'));
  }
});

test('first live proposal regression: later pick-reasons.css defeats responsive media margin and padding', {skip: !realParser}, () => {
  const relative = 'assets/homepage-responsive.css', before = fs.readFileSync(path.join(ROOT, relative), 'utf8');
  const ending = before.lastIndexOf('}');
  const after = before.slice(0, ending) + '  .gp-pick-reason {\n    margin: 16px 0;\n    padding: 14px 12px;\n  }\n' + before.slice(ending);
  assert.deepEqual(checkStyles(valid(after, relative, before), {parser: realParser}), row(false, relative));
});

test('equivalent mobile spacing appended to its owning stylesheet is not shadowed', {skip: !realParser}, () => {
  const before = fs.readFileSync(path.join(ROOT, FILE), 'utf8');
  const after = before + '\n@media(max-width:600px){.gp-pick-reason{margin:16px 0;padding:14px 12px}}\n';
  assert.deepEqual(checkStyles(valid(after, FILE, before), {parser: realParser}), row(true));
});

test('new or changed declarations are checked while unchanged existing overrides and smoke comments pass', {skip: !realParser}, t => {
  const relative = 'assets/homepage-responsive.css', before = '.target{padding:4px;color:red}';
  const root = cascadeFixture(t, before, '.target{padding:8px}');
  assert.deepEqual(checkStyles(valid(before + '\n/* sandbox smoke */', relative, before), {parser: realParser, root}), row(true, relative));
  assert.deepEqual(checkStyles(valid('.target { padding: 4px; color: red; }', relative, before), {parser: realParser, root}), row(true, relative));
  assert.deepEqual(checkStyles(valid('.target{padding:4px;color:blue}', relative, before), {parser: realParser, root}), row(true, relative));
  assert.deepEqual(checkStyles(valid('.target{padding:12px;color:red}', relative, before), {parser: realParser, root}), row(false, relative));
});

test('importance is respected: normal later rules cannot defeat important changes, later important rules can', {skip: !realParser}, t => {
  const relative = 'assets/homepage-responsive.css';
  for (const [candidate, later, passes] of [
    ['.target{padding:12px!important}', '.target{padding:8px}', true],
    ['.target{padding:12px}', '.target{padding:8px!important}', false],
    ['.target{padding:12px!important}', '.target{padding:8px!important}', false],
    ['@media(max-width:600px){.target{padding:12px!important}}', '.target{padding:8px}', true],
  ]) {
    const root = cascadeFixture(t, '', later);
    assert.deepEqual(checkStyles(valid(candidate, relative, ''), {parser: realParser, root}), row(passes, relative));
  }
});

test('conditional later rules and different exact selectors are outside this limited override proof', {skip: !realParser}, t => {
  const relative = 'assets/homepage-responsive.css';
  for (const later of ['@media(max-width:900px){.target{padding:8px}}', '.parent .target{padding:8px}', '.target:hover{padding:8px}', '.target{margin:8px}']) {
    const root = cascadeFixture(t, '', later);
    assert.deepEqual(checkStyles(valid('.target{padding:12px}', relative, ''), {parser: realParser, root}), row(true, relative));
  }
});

test('later declarations in the same sheet and inline styles are included in document order', {skip: !realParser}, t => {
  const before = '.target{padding:8px}', relative = 'assets/homepage-responsive.css';
  const root = cascadeFixture(t, before, '');
  assert.deepEqual(checkStyles(valid('@media(max-width:600px){.target{padding:12px}}' + before, relative, before), {parser: realParser, root}), row(false, relative));
  assert.deepEqual(checkStyles(valid(before + '@media(max-width:600px){.target{padding:12px}}', relative, before), {parser: realParser, root}), row(true, relative));
  const inlineRoot = cascadeFixture(t, '', '', '<style>.target{padding:8px}</style>');
  assert.deepEqual(checkStyles(valid('.target{padding:12px}', relative, ''), {parser: realParser, root: inlineRoot}), row(false, relative));
});

test('when both stylesheets change, override context uses their proposed contents', {skip: !realParser}, t => {
  const relative = 'assets/homepage-responsive.css', later = '.target{padding:8px}';
  const root = cascadeFixture(t, '', later);
  const candidate = {files: [valid('.target{padding:12px}', relative, '').files[0], valid('.different{padding:8px}', FILE, later).files[0]]};
  assert.deepEqual(checkStyles(candidate, {parser: realParser, root}), [...row(true, relative), ...row(true)]);
});

test('existing later CSS is tolerant context, and invalid declarations do not prove an override', {skip: !realParser}, t => {
  const relative = 'assets/homepage-responsive.css';
  const root = cascadeFixture(t, '', '.unrelated{broken syntax;} .target{padding:invalid-value}');
  assert.deepEqual(checkStyles(valid('.target{padding:12px}', relative, ''), {parser: realParser, root}), row(true, relative));
});

test('unresolved imports in later trusted context fail closed without fetching them', {skip: !realParser}, t => {
  const relative = 'assets/homepage-responsive.css';
  const root = cascadeFixture(t, '', '@import "https://example.invalid/unknown.css";');
  assert.deepEqual(checkStyles(valid('.target{padding:12px}', relative, ''), {parser: realParser, root}), row(false, relative));
});

test('script strings and HTML comments cannot impersonate a later static stylesheet', {skip: !realParser}, t => {
  const relative = 'assets/homepage-responsive.css';
  const root = cascadeFixture(t, '', '', '<script>const text="<link rel=stylesheet href=missing.css>";</script><!-- <style>.target{padding:8px}</style> -->');
  assert.deepEqual(checkStyles(valid('.target{padding:12px}', relative, ''), {parser: realParser, root}), row(true, relative));
});
