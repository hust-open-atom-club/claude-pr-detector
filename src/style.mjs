// A transparent experimental index. Each feature saturates so that repeating
// one pattern (for example, error checks throughout a Go file) cannot dominate.
export const minimum = 20;
// Reproduced by node calibration/evaluate.mjs --check. Retain zero-weight
// counters for benchmark compatibility and future recalibration.
export const threshold = 51;
export const rules = [
  // counter, description, frequency at saturation, maximum contribution
  ['rationale', '解释设计原因或边界条件的注释', 0.05, 0],
  ['sections', '分步骤或分章节的注释', 0.04, 0],
  ['docs', '接口契约或参数说明', 0.06, 0],
  ['guards', '条件分支中的提前退出', 0.09, 0],
  ['errors', '带上下文的错误构造或传播', 0.06, 0],
  ['naming', '多词描述性标识符', 0.24, 14],
  ['prose', '较长的说明性注释', 0.14, 64],
  ['markup', '注释中的行内代码或破折号', 0.03, 22],
  ['branches', '条件分支', 0.14, 0],
];

export function counters() {
  return Object.fromEntries([['lines', 0], ...rules.map(([id]) => [id, 0])]);
}

export function measure(rows, example) {
  const c = counters();
  let guardLine = -1;
  for (const { number, comment, code } of rows) {
    const hit = id => { ++c[id]; example(id, number); };
    if (comment !== undefined) {
      if ((comment.match(/\p{L}+/gu)?.length ?? 0) >= 5 || /\p{Script=Han}{8}/u.test(comment)) hit('prose');
      if (/\x60[^\x60]+\x60|—/.test(comment)) hit('markup');
      if (/\b(?:because|otherwise|avoid|prevent|ensure|so that|edge case|in case|workaround|instead of)\b|避免|防止|否则|确保|以免|边界情况/i.test(comment)) hit('rationale');
      else if (/^(?:step\s+\d+|\d+[.)]\s|第.{1,4}步|[-=]{3,}\s*\S|(?:setup|validate|prepare|cleanup|初始化|校验|清理)[:：])/i.test(comment)) hit('sections');
      else if (/^(?:@(?:param|returns?|throws?|raises?|example)\b|(?:args|returns|raises|参数|返回值|异常)[:：]|# (?:errors|examples?|safety)\b)/i.test(comment)) hit('docs');
      continue;
    }
    if (!code || !/[\p{L}\p{N}_]/u.test(code)) continue;
    ++c.lines;
    const condition = /^(?:if|unless|guard)\b/.test(code);
    if (condition || /^(?:else if|elif|switch|match|case)\b/.test(code)) hit('branches');
    const exit = /\b(?:return|throw|raise|continue|break|bail!|exit)\b/.test(code);
    if (exit && (condition || number === guardLine + 1)) hit('guards');
    guardLine = condition ? number : -1;
    if (/\b(?:throw\s+new\s+\w*(?:Error|Exception)|raise\s+\w+.*\sfrom\s|fmt\.Errorf|errors\.Wrapf?|[A-Za-z_]\w*\.with_context|new\s+Error)\b/.test(code)) hit('errors');
    // Count a line once, independent of how often it repeats the identifier.
    const names = code.match(/[a-zA-Z_][a-zA-Z_0-9]*/g) ?? [];
    if (names.some(name => name.length >= 14 && /[a-z]/.test(name) &&
        name.split(/_+|(?<=[a-z])(?=[A-Z])/).filter(Boolean).length >= 3)) hit('naming');
  }
  return c;
}

// Optional empirical frequency in the matching score band. Counts must come
// from independently labeled examples, never inferred from this PR's trailers.
export function referenceRate(score, reference) {
  if (!reference || score === null) return null;
  const bins = JSON.parse(reference);
  if (!Array.isArray(bins) || bins.length !== 4 ||
      !bins.every(pair => Array.isArray(pair) && pair.length === 2 &&
        pair.every(n => Number.isSafeInteger(n) && n >= 0) && pair[0] <= pair[1])) {
    throw new Error('invalid style-reference');
  }
  const [claude, total] = bins[Math.min(3, Math.floor(score / 25))];
  return { claude, total, rate: total < 30 ? null : claude / total };
}

export function assess(sample, reference, examples) {
  const enough = sample.lines >= minimum;
  const features = rules.map(([id, label, density, max]) => ({
    id, label, count: sample[id], max, example: examples[id],
    points: enough ? Math.round(max * Math.min(1, sample[id] / (sample.lines * density))) : null,
  }));
  const score = enough ? features.reduce((sum, f) => sum + f.points, 0) : null;
  const style = { lines: sample.lines, score, threshold, match: enough ? score >= threshold : null,
    features, reference: null };
  try {
    style.reference = referenceRate(score, reference);
  } catch {
    style.invalidReference = true;
  }
  return style;
}
