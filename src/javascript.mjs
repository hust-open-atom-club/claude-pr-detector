// Track lexical context across the visible new side of one contiguous patch.
// Only classify the start of each line. Never evaluate PR code.
export function javascriptStrings({ partial, jsx }) {
  const braces = [], controlParens = [], elements = [];
  const regexp = /\/(?:\\.|[^/\\[]|\[(?:\\.|[^\]\\])*\])+\//y;
  const word = /[\w$]+/y;
  // Exclude generic arrows such as <T,> or <T extends Foo> in TSX.
  const tag = /<(?:>|[A-Za-z_$][\w$.:-]*(?=[\s/>]|$)(?!\s*(?:,|extends\b|=)))/y;
  const prefix = /^(?:return|throw|yield|await|case|typeof|void|delete|instanceof|in|of|else|do|[([{,:;=!?&|+*%~^<>/-])$/;
  let quote = '', blockComment = false;
  let mode = 'code', previous = '', allowRegexp = true;

  // Control headers and statement blocks can be followed by a regex statement.
  // Calls, parenthesized values and object literals can be followed by division.
  function token(value) {
    if (previous === '.' && /^\w/.test(value)) value = 'property';
    if (previous === 'for' && value === 'await') value = 'for';
    if (value === '(') controlParens.push(/^(?:if|while|for|with)$/.test(previous));
    if (value === '{') {
      const statement = !allowRegexp || /^(?:$|;|\)|else|do|try|finally|catch|=>)$/.test(previous) ||
        (previous === '{' && braces.at(-1) === 'block') || previous === 'end-block';
      braces.push(statement ? 'block' : 'object');
    }
    if (value === '}') {
      const parent = braces.pop();
      if (parent === 'template') quote = '`';
      if (parent === 'text' || parent === 'tag') mode = parent;
      if (parent === 'block') value = 'end-block';
    }
    if (value === ')') allowRegexp = controlParens.pop() ?? false;
    else allowRegexp = value === 'end-block' || value === '=>' || prefix.test(value);
    previous = value;
  }

  // Template interpolations and JSX containers temporarily re-enter JS.
  // Their closing brace must restore the correct surrounding literal.
  function expression(parent) {
    braces.push(parent);
    mode = 'code';
    quote = '';
    previous = 'expression';
    allowRegexp = true;
  }

  return function startsInString(line) {
    const inside = !!quote || mode === 'text';
    // A partial hunk can begin with the tail of a multiline call argument.
    if (partial && !inside && !blockComment && !braces.length && /^\s*`[)\]},;]+\s*$/.test(line)) return false;
    for (let i = 0; i < line.length; ++i) {
      const ch = line[i], next = line[i + 1];
      if (blockComment) {
        if (ch === '*' && next === '/') { blockComment = false; ++i; }
        continue;
      }
      if (quote) {
        if (mode === 'code' && ch === '\\') {
          if (++i === line.length || next === '\r') return inside; // Escaped newline.
        } else if (ch === quote) {
          quote = '';
          if (mode === 'code') token('string');
        } else if (quote === '`' && ch === '$' && next === '{') {
          expression('template');
          ++i;
        }
        continue;
      }
      // Between JSX attributes, unlike rendered child text, JS comments
      // are valid. Ignore any quotes or angle brackets in those comments.
      if (mode !== 'text' && ch === '/' && next === '/') break;
      if (mode !== 'text' && ch === '/' && next === '*') {
        blockComment = true;
        ++i;
        continue;
      }
      if (mode === 'tag') {
        if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '{') expression('tag');
        else if (ch === '>') mode = 'text';
        else if (ch === '/' && next === '>') {
          mode = elements.pop();
          if (mode === 'code') token('element');
          ++i;
        }
        continue;
      }
      if (mode === 'text') {
        if (ch === '{') expression('text');
        else if (ch === '<' && next === '/') {
          mode = elements.pop();
          if (mode === 'code') token('element');
          const end = line.indexOf('>', i + 2);
          i = end < 0 ? line.length : end;
        } else if (ch === '<') {
          elements.push('text');
          mode = 'tag';
        }
        continue;
      }

      if (/\s/.test(ch)) continue;
      if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
        continue;
      }
      if (ch === '<' && jsx && allowRegexp) {
        tag.lastIndex = i;
        if (tag.test(line)) {
          elements.push('code');
          mode = 'tag';
          continue;
        }
      }
      if (ch === '/' && allowRegexp) {
        regexp.lastIndex = i;
        if (regexp.test(line)) {
          i = regexp.lastIndex - 1;
          token('regexp');
          continue;
        }
      }
      word.lastIndex = i;
      const match = word.exec(line);
      if (match) {
        token(match[0]);
        i = word.lastIndex - 1;
      } else if (ch === '=' && next === '>') {
        token('=>');
        ++i;
      } else {
        token(ch);
      }
    }
    if (mode === 'code' && quote !== '`') quote = '';
    return inside;
  };
}
