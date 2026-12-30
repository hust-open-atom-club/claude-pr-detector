// Only accept source paths. In particular, PR text, workflow YAML, Markdown,
// lockfiles and generated bundles are not style samples.
const source = /\.(?:[cm]?[jt]sx?|pyi?|go|rs|c|cc|cpp|cxx|h|hh|hpp|hxx|cs|java|kt|kts|swift|scala|php|rb|sh|bash|zsh|pl|lua|sql|dart|ex|exs|m|mm|zig|vue|svelte)$/i;
const excluded = /(?:^|\/)(?:vendor|node_modules|third[_-]party|dist|build|generated|__generated__|coverage|docs?)(?:\/|$)|\.(?:min|bundle|generated|g|pb|designer)\.[^.]+$|_pb2(?:_grpc)?\.py$/i;

export function isCandidate(file) {
  return ['added', 'modified', 'renamed'].includes(file.status) &&
    source.test(file.filename) && !excluded.test(file.filename) && file.additions > 0;
}

// A diff can start in the middle of a file. Track strings only across visible,
// contiguous JS/TS lines. Each interpolation has its own brace depth because
// its expression can contain both object literals and nested templates.
function javascriptStrings(partial) {
  const expressions = [];
  const controlParens = [];
  const regexp = /\/(?:\\.|[^/\\[]|\[(?:\\.|[^\]\\])*\])+\//y;
  const word = /[\w$]+/y;
  let quote = '', block = false;
  let previous = '', allowRegexp = true;

  // A statement (including a regex) can follow if (...), whereas a slash
  // after a call or grouped expression means division. Ignore trivia here.
  function token(value) {
    if (previous === '.' && /^\w/.test(value)) value = 'property';
    if (previous === 'for' && value === 'await') value = 'for';
    if (value === '(') controlParens.push(/^(?:if|while|for|with)$/.test(previous));
    if (value === ')') allowRegexp = controlParens.pop() ?? false;
    else allowRegexp = /^(?:return|throw|yield|await|case|typeof|void|delete|instanceof|in|of|else|do|[([{,:;=!?&|+*%~^<>-])$/.test(value);
    previous = value;
  }

  return function startsInString(line) {
    const inside = !!quote;
    // The first visible delimiter may close a template opened before the hunk,
    // e.g. the final line of a multiline call argument followed by a comment.
    if (partial && !inside && !block && !expressions.length && /^\s*`[)\]},;]+\s*$/.test(line)) return false;
    for (let i = 0; i < line.length; ++i) {
      const ch = line[i], next = line[i + 1];
      if (block) {
        if (ch === '*' && next === '/') { block = false; ++i; }
      } else if (quote) {
        if (ch === '\\') {
          if (++i === line.length || next === '\r') return inside; // Escaped newline.
        } else if (ch === quote) {
          quote = '';
          token('string');
        } else if (quote === '`' && ch === '$' && next === '{') {
          expressions.push(0);
          quote = '';
          token('{');
          ++i;
        }
      } else if (ch === '/' && next === '/') {
        break;
      } else if (ch === '/' && next === '*') {
        block = true;
        ++i;
      } else if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
      } else if (!/\s/.test(ch)) {
        word.lastIndex = i;
        const match = word.exec(line);
        if (match) {
          token(match[0]);
          i = word.lastIndex - 1;
          continue;
        }
        if (ch === '/' && allowRegexp) {
          regexp.lastIndex = i;
          if (regexp.test(line)) {
            i = regexp.lastIndex - 1;
            token('regexp');
            continue;
          }
        }
        const top = expressions.length - 1;
        if (top >= 0 && ch === '{') ++expressions[top];
        if (top >= 0 && ch === '}') {
          if (expressions[top]) --expressions[top];
          else {
            expressions.pop();
            quote = '`';
          }
        }
        token(ch);
      }
    }
    if (quote !== '`') quote = '';
    return inside;
  };
}

// GitHub returns unified hunks without file headers. Track both sides to
// distinguish a line starting with "++" from a header and detect partial data.
export function additions(file) {
  if (!file.patch || file.patch.length > 2_000_000) return null;
  const rows = [];
  const javascript = /\.[cm]?[jt]sx?$/i.test(file.filename);
  let startsInString;
  let oldLeft = 0, newLeft = 0, lineNo = 0, deleted = 0;
  for (const line of file.patch.split('\n')) {
    if (line.startsWith('@@')) {
      const match = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (!match || oldLeft || newLeft || Number(match[2]) < lineNo) return null;
      const start = Number(match[2]);
      if (javascript && start !== lineNo) startsInString = javascriptStrings(start > 1);
      oldLeft = Number(match[1] ?? 1);
      lineNo = start;
      newLeft = Number(match[3] ?? 1);
    } else if (line.startsWith('+')) {
      if (newLeft-- <= 0 || line.length > 8192) return null;
      const raw = line.slice(1);
      const row = { number: lineNo++, text: raw.trim() };
      if (startsInString?.(raw)) row.literal = true;
      rows.push(row);
    } else if (line.startsWith('-')) {
      if (oldLeft-- <= 0) return null;
      ++deleted;
    } else if (line.startsWith(' ')) {
      if (oldLeft-- <= 0 || newLeft-- <= 0) return null;
      // Unchanged lines supply lexical context only. Never emit or score them.
      startsInString?.(line.slice(1));
      ++lineNo;
    } else if (line !== '' && !line.startsWith('\\ No newline')) {
      return null;
    }
  }
  if (oldLeft || newLeft || deleted !== file.deletions || rows.length !== file.additions) return null;
  return rows;
}

export function generated(rows) {
  return rows.some(({ number, text, literal }) => !literal && number <= 10 &&
    /^(?:\/\/+|#|\/\*+|\*|--)\s*(?:@generated\b|code generated\b.*do not edit|auto[- ]?generated\b|this file (?:is|was) (?:automatically )?generated\b.*do not edit)/i.test(text));
}

// Recognize standalone comment lines, never an arbitrary string literal.
// A context gap ends a block because unchanged lines are outside our sample.
export function commentLines(filename, rows) {
  const hash = /\.(?:pyi?|rb|sh|bash|zsh|pl|exs?)$/i.test(filename);
  const dash = /\.(?:lua|sql)$/i.test(filename);
  const marker = hash ? /^#+\s*/ : dash ? /^--+\s*/ : /^\/\/+[!/]?\s*/;
  let block = false, previous = 0;
  return rows.map(({ number, text, literal }) => {
    if (literal || previous + 1 !== number) block = false;
    previous = number;
    if (literal) return { number, code: text };
    if (marker.test(text)) return { number, comment: text.replace(marker, '') };
    if (!hash && !dash && (block || text.startsWith('/*'))) {
      const end = text.indexOf('*/');
      block = end === -1;
      if (block || end === text.length - 2) {
        return { number, comment: text.replace(/^\/?\*+\s*/, '').replace(/\s*\*\/$/, '') };
      }
    }
    return { number, code: text };
  });
}
