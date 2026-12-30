import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { minimum } from './style.mjs';

const scope = { 'code-comment': '新增代码注释', commit: '提交信息', 'pr-only': 'PR 描述' };
const coverage = { complete: '已检查', partial: '检查不完整', skipped: '没有适用的代码改动', unavailable: '无法检查' };
const labels = { high: 'ERROR [HIGH]', medium: 'WARN [MEDIUM]', low: 'WARN [LOW]', info: 'INFO' };

function location(item) {
  if (item.file) return pathText(item.file) + ' L' + item.line;
  return item.sha ? '`' + item.sha.slice(0, 12) + '`' : 'PR 正文';
}

function identity(item) {
  if (item.agent === 'other') return '其他 Agent + ' + item.product;
  if (!item.agent && item.model) return item.product + '（工具未注明）';
  return item.product;
}

// Keep untrusted paths out of workflow commands. In summary tables, restrict
// Markdown syntax, control characters and bidirectional overrides.
function pathText(name) {
  return '<code>' + name.slice(0, 180).replace(/[^\p{L}\p{N}./_ -]/gu,
    ch => '&#' + ch.codePointAt(0) + ';') + '</code>';
}

export function render(report) {
  const out = ['## Claude PR 检测 · ' + coverage[report.coverage], ''];
  if (report.coverage === 'unavailable') return out.concat(report.reason).join('\n');
  const { scanned, skipped, missing, style, evidence, mentions, gaps } = report;
  const added = scanned.reduce((sum, file) => sum + file.additions, 0);
  out.push('**' + labels[report.level] + '** · 版本 `' + report.head.slice(0, 12) + '` · ' + scanned.length + ' 个源码文件 · ' +
    added + ' 行新增或替换内容 · 跳过 ' + skipped + ' 个文件', '');
  for (const gap of gaps) out.push('- ' + gap);
  if (missing.length) out.push('- ' + missing.length + ' 个文件的补丁缺失、过长或不完整，已排除。');
  for (const name of missing.slice(0, 10)) out.push('  - ' + pathText(name));
  out.push('', '### 1. Claude 署名与生成声明', '');
  if (evidence.length) {
    out.push('| 等级 | 来源 | 工具或模型 | 依据 | 位置 |', '| --- | --- | --- | --- | --- |');
    for (const e of evidence.slice(0, 25)) {
      out.push('| ' + [labels[e.level], scope[e.scope], identity(e), e.signal, location(e)].join(' | ') + ' |');
    }
    if (evidence.length > 25) out.push('', '共 ' + evidence.length + ' 条，表中显示前 25 条。');
    out.push('', '提交署名仅代表该提交的声明。PR 正文的署名可能只涉及描述本身。');
  } else {
    out.push(scanned.length ? '检查范围内未发现明确声明，来源未知。' : '无可分析的新增源码，未判断署名。');
  }

  out.push('', '### 2. Claude 代码风格相似度', '');
  if (style.score === null) {
    out.push('样本不足。有效代码 ' + style.lines + ' 行，至少需要 ' + minimum + ' 行。');
  } else {
    const verdict = style.match ? '达到风格复核阈值' : '未达到风格复核阈值';
    out.push('**' + style.score + '/100** · ' + verdict + '（' + style.threshold + ' 分） · ' + style.lines + ' 行有效代码', '',
      '| 风格特征 | 命中行数 | 得分 | 首次命中 |', '| --- | ---: | ---: | --- |');
    for (const f of style.features) {
      if (!f.max) continue;
      out.push('| ' + [f.label, f.count, f.points + '/' + f.max, f.example ? location(f.example) : '—'].join(' | ') + ' |');
    }
    const ref = style.reference;
    if (style.invalidReference) out.push('', '参考数据格式错误，已跳过频率估计。');
    else if (ref && ref.rate !== null) out.push('', '同一分数段中，独立标注为 Claude 参与的参考 PR 占 **' +
      (ref.rate * 100).toFixed(1) + '%**（' + ref.claude + '/' + ref.total + '）。');
    else if (ref) out.push('', '同一分数段只有 ' + ref.total + ' 个标注样本，少于 30 个，不估算频率。');
    out.push('', '相似度不能证明作者身份，也无法区分 Claude Code 和通过其他方式调用的 Claude 模型。');
  }
  if (mentions.length) {
    out.push('', '### 3. 关键词与 SDK 引用 · WARN [LOW]', '',
      '共 ' + mentions.length + ' 行，仅说明代码中有相关引用，不能据此认定使用了 Claude 生成代码。', '',
      '| 命中类型 | 位置 |', '| --- | --- |');
    for (const item of mentions.slice(0, 20)) out.push('| ' + item.signal + ' | ' + location(item) + ' |');
    if (mentions.length > 20) out.push('', '仅显示前 20 行，全部位置见 JSON。');
  }
  out.push('', '_仅供人工复核，不阻断合并。_');
  return out.join('\n');
}

function annotation(item, message) {
  const command = item.level === 'high' ? 'error' : 'warning';
  let props = 'title=' + labels[item.level] + ' Claude PR';
  if (item.file) {
    const escaped = item.file.replace(/[%\r\n:,]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
    props += ',file=' + escaped + ',line=' + item.line;
  }
  return '::' + command + ' ' + props + '::' + message;
}

export function publish(report, env, log = console.log) {
  const summary = render(report);
  if (report.coverage === 'unavailable' || report.coverage === 'partial') {
    log('::warning::Claude PR 检查不完整，详见运行摘要。');
  }
  // Keep annotation counts bounded. Preserve the first location at every
  // level and for each keyword/SDK category, even in a very large PR.
  const emitted = new Set();
  for (const item of report.evidence ?? []) {
    if (emitted.has(item.level)) continue;
    emitted.add(item.level);
    log(annotation(item, scope[item.scope] + '声明了 ' + identity(item) + '，请复核。'));
  }
  for (const item of report.mentions ?? []) {
    if (emitted.has(item.signal)) continue;
    emitted.add(item.signal);
    log(annotation(item, '仅命中 ' + item.signal + '，不代表由 Claude 生成。'));
  }
  if (report.style?.invalidReference) log('::warning::style-reference 格式无效。');
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, summary + '\n');
  const dir = mkdtempSync(join(env.RUNNER_TEMP || tmpdir(), 'claude-pr-'));
  const path = join(dir, 'report.json');
  writeFileSync(path, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  if (env.GITHUB_OUTPUT) {
    const values = {
      coverage: report.coverage, attribution: report.attribution ?? 'unknown',
      level: report.level ?? 'unknown', mentions: report.mentions?.length ?? 0,
      'style-match': report.style?.match ?? '',
      'style-score': report.style?.score ?? '', 'style-rate': report.style?.reference?.rate ?? '',
      'report-path': path,
    };
    for (const [key, value] of Object.entries(values)) appendFileSync(env.GITHUB_OUTPUT, key + '=' + value + '\n');
  }
  log('INFO · Claude PR · ' + coverage[report.coverage] + ' · 声明 ' + (report.evidence?.length ?? '—') +
    ' · 风格分 ' + (report.style?.score ?? '—'));
}
