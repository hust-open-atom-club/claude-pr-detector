// Only named tools and model families are returned. Never emit raw
// user-provided messages, model names or session links as workflow commands.
const family = /^(?:v?\d{1,4}(?:[.-]\d{1,4}){0,3}[ ._/-]+)?(opus|sonnet|haiku|fable|mythos)\b/i;
const tool = /^claude[ _-]?code\b/i;
const marker = /^(?:🤖\s*)?(?:(?:this (?:code|file|pull request|pr) (?:was |is )?)?(?:co-)?(?:generated|written|coded|implemented|developed|created|assisted) (?:with|by|using)\s+|(?:本(?:文件|代码|次提交|次改动)\s*)?(?:由|使用)\s*(?=[^\n]*(?:生成|编写|实现)))/i;
const trailer = /^(co-authored-by|assisted-by|generated-by|written-by|ai-assisted-by|ai-tool|ai-model|made-with|agent|model):\s*(.+)$/i;
const provider = /^(?:anthropic['’]s?\s+|(?:us\.|eu\.|global\.)?anthropic[.:/ ]+)/i;

function modelName(value) {
  const rest = value.replace(provider, '').replace(/^claude[ .:/_-]+/i, '');
  const name = family.exec(rest)?.[1].toLowerCase();
  return name ? name[0].toUpperCase() + name.slice(1) : null;
}

function record(agent, model, signal) {
  const priority = model === 'Opus' || model === 'Fable';
  const level = priority ? (agent === 'Claude Code' ? 'high' : 'medium') : 'low';
  const product = agent === 'Claude Code' ? (model ? agent + ' (' + model + ')' : agent)
    : model ? 'Claude ' + model : 'Claude';
  return { agent, model, product, signal, level };
}

// A tool and its model must be connected by a declaration. Never search the
// rest of a sentence for a separate model name or join unrelated PR evidence.
const connector = /^[\s:(（\[+/,_-]+(?:(?:using|with|via|powered by|model|模型|使用|搭配)[\s:=（(]+){0,2}/i;

export function declaration(text) {
  if (text.length > 1024 || /^(?:>|[-*]\s*\[[ xX]\])/.test(text)) return null;
  if (/^Claude-Session:\s*https:\/\/(?:www\.)?claude\.ai\/(?:code|session)\/[a-z0-9_-]+/i.test(text)) {
    return record('Claude Code', null, 'Claude-Session');
  }
  const tag = trailer.exec(text);
  const verb = marker.exec(text);
  if (!tag && !verb) return null;
  const kind = tag?.[1].toLowerCase() ?? '生成声明';
  const value = (tag ? tag[2] : text.slice(verb[0].length))
    .replace(/^\[([^\]]+)\]\([^)]*\)/, '$1').replace(provider, '').trim();
  const match = tool.exec(value);
  if (match) {
    const rest = value.slice(match[0].length).replace(connector, '');
    const result = record('Claude Code', modelName(rest), kind);
    // A qualified tool line, e.g. "Claude Code (another model)", cannot
    // borrow a model from an adjacent line.
    result.bareTool = /^[.。!]*$/.test(rest);
    return result;
  }
  const named = modelName(value);
  if (named) return record(null, named, kind);
  // "Claude" is also a person's name. Require the official address for a
  // plain co-author, and do not accept unrelated names or API references.
  if (/^claude\s*<(?:noreply|claude)@anthropic\.com>$/i.test(value)) return record(null, null, kind);
  if (kind === 'co-authored-by') return null;
  if (/^claude(?:$|[ .:_/-]\d|[：:，。.,!)]|\s*(?:生成|编写|实现))/i.test(value)) return record(null, null, kind);
  // A non-Claude agent is relevant only when it declares a Claude model.
  const client = /^[\w.-]{1,64}(?:[ ](?:agent|cli|code|copilot))?(?=[\s:(（\[+/,_-])/i.exec(value);
  if (!client || /^claude\b/i.test(value)) return null;
  const rest = value.slice(client[0].length).replace(connector, '');
  const model = modelName(rest);
  return model ? record('other', model, kind) : null;
}

// Adjacent, structured fields can describe a single tool/model pair.
// Do not infer associations across separate commits, files or prose.
export function pair(left, right) {
  if (!left || !right || !/^(?:ai-model|model|co-authored-by)$/.test(right.signal) ||
      !right.model || right.agent || left.model || left.agent !== 'Claude Code' ||
      !(left.bareTool || /^(?:Claude-Session|claude\[bot\])$/.test(left.signal))) return null;
  return record(left.agent, right.model, left.signal + ' + ' + right.signal);
}

export function disclosures(text, scope, sha) {
  const found = [];
  let fence = '', hidden = false, last = -2;
  const lines = (text ?? '').split('\n');
  for (const [index, raw] of lines.entries()) {
    if (/^(?: {4}|\t)/.test(raw) && !hidden) continue;
    const line = raw.trim();
    if (fence) {
      if (line.startsWith(fence)) fence = '';
      continue;
    }
    if (hidden || line.includes('<!--')) {
      hidden = !line.includes('-->');
      continue;
    }
    if (/^(?:~{3}|[\x60]{3})/.test(line)) {
      fence = line.slice(0, 3);
      continue;
    }
    const item = declaration(line);
    if (!item) continue;
    const prev = found.at(-1);
    const footer = prev?.bareTool && item.signal === 'co-authored-by' &&
      last === index - 2 && !lines[index - 1].trim();
    const merged = (last === index - 1 || footer) && (pair(prev, item) || pair(item, prev));
    if (merged) found.pop();
    found.push({ scope, sha, ...(merged || item) });
    last = index;
  }
  return found;
}

export function metadata(body, commits) {
  return [
    ...commits.flatMap(({ sha, commit, author }) => {
      const items = disclosures(commit.message, 'commit', sha);
      if (author?.type === 'Bot' && author.login === 'claude[bot]') {
        const bot = record('Claude Code', null, 'claude[bot]');
        const matched = items.findIndex(item => pair(bot, item));
        if (matched < 0) items.push({ scope: 'commit', sha, ...bot });
        else items[matched] = { scope: 'commit', sha, ...pair(bot, items[matched]) };
      }
      return items;
    }),
    ...disclosures(body, 'pr-only'),
  ];
}

// References in a diff never imply authorship, even when they name Opus.
export function reference(text) {
  if (/(?:@anthropic-ai\/(?:sdk|claude-[\w-]*sdk)|anthropics\/anthropic-sdk|anthropic[-_]sdk|\b(?:import|from)\s+anthropic\b|\bcom\.anthropic\b|\b(?:new\s+)?Anthropic(?:\.Anthropic)?\s*\()/i.test(text)) {
    return 'Anthropic SDK';
  }
  if (/(?:^|[^a-z0-9])claude[ _-]?code(?![a-z0-9])/i.test(text)) return 'Claude Code 关键词';
  if (/(?:^|[^a-z0-9])claude(?![a-z0-9])/i.test(text)) return 'Claude 关键词';
  return null;
}
