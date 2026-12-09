'use strict';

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

function checkStyles(validated, {parser} = {}) {
  // Origin cannot be inferred from a JavaScript object. The trusted controller
  // owns module loading; this check enforces the pinned public parser contract.
  if (!parser || parser.version !== PARSER_VERSION || typeof parser.parse !== 'function' || typeof parser.walk !== 'function') {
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
      passed = true;
    } catch {
      // Parser diagnostics can contain candidate CSS. Return only fixed fields.
    }
    return {id: 'css:' + file.path, passed, kind: 'css'};
  });
}

module.exports = {PARSER_VERSION, checkStyles};
