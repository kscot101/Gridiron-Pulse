'use strict';

const fs = require('node:fs');
const path = require('node:path');

// The controller injects css-tree from a pinned, absolute trusted installation.
// Never resolve packages, configuration, JavaScript or imports from the candidate.
const PARSER_VERSION = '3.2.1';
const CSS_PATHS = new Set(['assets/homepage-responsive.css', 'assets/pick-reasons.css']);
const SOURCE_PATHS = new Set([...CSS_PATHS, 'assets/homepage-feed.js', 'assets/pick-reasons.js']);
const BLOCKED_FUNCTIONS = new Set(['url', 'src', 'image', 'image-set', '-webkit-image-set', 'expression']);
const BLOCKED_PROPERTIES = new Set(['behavior', '-ms-behavior', '-moz-binding']);
const reject = () => { throw new Error('CSS validation rejected the stylesheet.'); };

function identifier(value) {
  if (typeof value !== 'string') reject();
  // CSS identifiers may escape characters or hex code points. Inspect their
  // decoded spelling so e.g. e\78pression and @\69mport cannot evade checks.
  return value.replace(/\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\r\n\f])?|([^\r\n\f]))/gi, (_, hex, literal) => {
    if (!hex) return literal;
    const code = Number.parseInt(hex, 16);
    return String.fromCodePoint(code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? 0xfffd : code);
  }).toLowerCase();
}

function balancedSource(source) {
  // CSS parsers can recover missing closing delimiters at EOF without reporting
  // an error. Reject that recovery; comments, strings and escapes are respected.
  const stack = [], closes = {')': '(', ']': '[', '}': '{'};
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      if (end < 0) return false;
      i = end + 1;
    } else if (char === '"' || char === "'") {
      let closed = false;
      while (++i < source.length) {
        if (source[i] === '\\') {
          i++;
          if (source[i] === '\r' && source[i + 1] === '\n') i++;
        } else if (source[i] === char) { closed = true; break; }
        else if (/[\r\n\f]/.test(source[i])) return false;
      }
      if (!closed) return false;
    } else if (char === '\\') {
      if (++i >= source.length || /[\r\n\f]/.test(source[i])) return false;
    } else if ('([{'.includes(char)) stack.push(char);
    else if (Object.hasOwn(closes, char) && stack.pop() !== closes[char]) return false;
  }
  return stack.length === 0;
}

function readTrusted(root, relative, limit = 262144) {
  if (!/^[a-zA-Z0-9._/-]+$/.test(relative) || relative.split('/').some(part => !part || part === '.' || part === '..')) reject();
  let filename = root;
  const parts = relative.split('/');
  for (let i = 0; i < parts.length; i++) {
    filename = path.join(filename, parts[i]);
    const stat = fs.lstatSync(filename);
    if (stat.isSymbolicLink() || (i < parts.length - 1 ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1 || stat.size > limit)) reject();
  }
  if (!fs.realpathSync(filename).startsWith(root + path.sep)) reject();
  const text = new TextDecoder('utf-8', {fatal: true}).decode(fs.readFileSync(filename));
  if (text.includes('\0') || Buffer.byteLength(text) > limit) reject();
  return text;
}

function attributes(source) {
  const values = Object.create(null);
  const attribute = /\s*([A-Za-z_:][-A-Za-z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/y;
  let offset = 0;
  while (source.slice(offset).trim() && source.slice(offset).trim() !== '/') {
    attribute.lastIndex = offset;
    const match = attribute.exec(source);
    if (!match || Object.hasOwn(values, match[1].toLowerCase())) reject();
    values[match[1].toLowerCase()] = match[2] ?? match[3] ?? match[4] ?? '';
    offset = attribute.lastIndex;
  }
  return values;
}

function stylesheetOrder(root) {
  if (typeof root !== 'string' || !root || fs.lstatSync(path.resolve(root)).isSymbolicLink()) reject();
  const trustedRoot = fs.realpathSync(root), html = readTrusted(trustedRoot, 'index.html', 2 * 1024 * 1024), result = [];
  // Parse only static style/link order. Script bodies and HTML comments are inert
  // input here; no DOM, script execution, package loading, or fetch is involved.
  const tags = /<!--[\s\S]*?-->|<(script|style|link|base|template|noscript)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  let match;
  while ((match = tags.exec(html))) {
    if (!match[1]) continue;
    const name = match[1].toLowerCase();
    if (['base', 'template', 'noscript'].includes(name)) reject();
    let content;
    if (name === 'script' || name === 'style') {
      const close = new RegExp('</' + name + '\\s*>', 'gi'); close.lastIndex = tags.lastIndex;
      const end = close.exec(html); if (!end) reject();
      content = html.slice(tags.lastIndex, end.index); tags.lastIndex = close.lastIndex;
      if (name === 'script') continue;
    }
    const attr = attributes(match[2]);
    if (Object.hasOwn(attr, 'disabled') || (attr.type && attr.type.toLowerCase() !== 'text/css')) continue;
    const unconditional = !attr.media || attr.media.trim().toLowerCase() === 'all';
    if (name === 'link') {
      const rel = (attr.rel || '').toLowerCase().split(/\s+/);
      if (!rel.includes('stylesheet')) continue;
      if (rel.includes('alternate') || !attr.href) reject();
      const relative = attr.href.split(/[?#]/, 1)[0].replace(/^\.\//, '');
      if (!relative.endsWith('.css')) reject();
      result.push({path: relative, content: readTrusted(trustedRoot, relative), unconditional});
    } else result.push({path: null, content, unconditional});
    if (result.length > 64 || Buffer.byteLength(result[result.length - 1].content) > 262144) reject();
  }
  return result;
}

function declarations(ast, parser) {
  const result = [];
  function visit(children, context = []) {
    if (!children || typeof children.forEach !== 'function') reject();
    children.forEach(node => {
      if (node.type === 'Atrule' && node.block) {
        // These conditions do not change selector specificity or layer order.
        if (['media', 'supports', 'container'].includes(identifier(node.name))) {
          visit(node.block.children, [...context, identifier(node.name) + ':' + (node.prelude ? parser.generate(node.prelude) : '')]);
        }
      } else if (node.type === 'Rule' && node.prelude?.type === 'SelectorList' && node.block?.children) {
        const selectors = []; node.prelude.children.forEach(selector => selectors.push(parser.generate(selector)));
        selectors.sort();
        node.block.children.forEach(declaration => {
          if (declaration.type !== 'Declaration' || declaration.value?.type === 'Raw') return;
          const property = declaration.property.startsWith('--') ? declaration.property : identifier(declaration.property);
          let usable = true;
          // A malformed/unsupported declaration in an existing trusted sheet is
          // not proof of an override. Do not reject that whole context sheet.
          if (parser.lexer && !property.startsWith('--')) {
            try { usable = !parser.lexer.matchProperty(property, declaration.value).error; } catch { usable = false; }
          }
          result.push({selectors, context, property, value: parser.generate(declaration.value), important: !!declaration.important, usable, order: result.length});
        });
      }
    });
  }
  visit(ast.children);
  return result;
}

const declarationKey = item => JSON.stringify([item.context, item.selectors, item.property, item.value, item.important]);

function rejectShadowedChanges(file, ast, sheets, changed, parser) {
  const indexes = sheets.map((sheet, index) => sheet.path === file.path ? index : -1).filter(index => index !== -1);
  if (indexes.length !== 1 || typeof file.before !== 'string') reject();
  const index = indexes[0];
  const parseContext = source => {
    const context = parser.parse(source, {context: 'stylesheet', positions: false, parseAtrulePrelude: true, parseRulePrelude: true, parseValue: true, parseCustomProperty: true});
    if (context.type !== 'StyleSheet' || !context.children) reject();
    context.children.forEach(node => { if (node.type === 'Atrule' && identifier(node.name) === 'import') reject(); });
    return context; // Imported stylesheet order cannot be resolved without more input.
  };
  const previous = declarations(parseContext(file.before), parser), next = declarations(ast, parser), counts = new Map();
  for (const item of previous) counts.set(declarationKey(item), (counts.get(declarationKey(item)) || 0) + 1);
  const additions = next.filter(item => {
    const key = declarationKey(item), count = counts.get(key) || 0;
    if (count) { counts.set(key, count - 1); return false; }
    return true;
  });
  if (!additions.length) return; // Comment-only/formatting edits and existing overrides remain valid.
  const later = [];
  for (let order = index; order < sheets.length; order++) {
    const sheet = sheets[order];
    if (!sheet.unconditional) continue;
    const rows = order === index ? next : declarations(parseContext(changed.get(sheet.path)?.after ?? sheet.content), parser);
    for (const item of rows) if (!item.context.length && item.usable) later.push({...item, sheet: order});
  }
  for (const addition of additions) {
    // This is deliberately a same-selector/property check, not a full cascade,
    // layout engine, shorthand expansion, or visual-quality evaluation.
    if (addition.selectors.length && addition.selectors.every(selector => later.some(item =>
      (item.sheet > index || item.order > addition.order) && item.selectors.includes(selector) &&
      item.property === addition.property && (item.important || !addition.important)))) reject();
  }
}

function checkStyles(validated, {parser, root} = {}) {
  // Origin cannot be inferred from a JavaScript object. The trusted controller
  // owns module loading; this check enforces the pinned public parser contract.
  if (!parser || parser.version !== PARSER_VERSION || typeof parser.parse !== 'function' || typeof parser.walk !== 'function' || typeof parser.generate !== 'function') {
    throw new Error('The pinned trusted CSS parser is required.');
  }
  if (!validated || !Array.isArray(validated.files) || validated.files.length > 2) throw new Error('Invalid CSS validation input.');
  const seen = new Set();
  for (const file of validated.files) {
    if (!file || !SOURCE_PATHS.has(file.path) || seen.has(file.path) || typeof file.after !== 'string' || Buffer.byteLength(file.after, 'utf8') > 262144) {
      throw new Error('Invalid CSS validation input.');
    }
    seen.add(file.path);
  }
  let sheets;
  const changed = new Map(validated.files.map(file => [file.path, file]));
  return validated.files.filter(file => CSS_PATHS.has(file.path)).map(file => {
    let passed = false;
    try {
      if (!balancedSource(file.after)) reject();
      const ast = parser.parse(file.after, {
        context: 'stylesheet', positions: false,
        parseAtrulePrelude: true, parseRulePrelude: true,
        parseValue: true, parseCustomProperty: true,
        onParseError: reject,
      });
      if (!ast || ast.type !== 'StyleSheet') reject();
      parser.walk(ast, node => {
        if (!node || typeof node.type !== 'string') reject();
        // All resource references are excluded, including relative or data URLs.
        // image-set()/image()/src() can fetch a String without a Url AST node.
        if (node.type === 'Raw' || node.type === 'Url') reject();
        if (node.type === 'Atrule' && identifier(node.name) === 'import') reject();
        if (node.type === 'Function' && BLOCKED_FUNCTIONS.has(identifier(node.name))) reject();
        if (node.type === 'Declaration' && BLOCKED_PROPERTIES.has(identifier(node.property))) reject();
      });
      sheets ||= stylesheetOrder(root);
      rejectShadowedChanges(file, ast, sheets, changed, parser);
      passed = true;
    } catch {
      // Parser diagnostics can contain candidate CSS. Return only fixed fields.
    }
    return {id: 'css:' + file.path, passed, kind: 'css'};
  });
}

module.exports = {PARSER_VERSION, checkStyles};
