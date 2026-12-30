import { additions, commentLines, generated, isCandidate } from './diff.mjs';
import { declaration, metadata, pair, reference } from './attribution.mjs';
import { assess, counters, measure } from './style.mjs';

export function analyze({ files, commits, body, head, gaps = [] }, calibration) {
  const sample = counters();
  const examples = {};
  const evidence = [];
  const mentions = [];
  const scanned = [];
  const missing = [];
  let skipped = 0;
  for (const file of files) {
    if (!isCandidate(file)) {
      ++skipped;
      continue;
    }
    const rows = additions(file);
    if (!rows) {
      missing.push(file.filename);
      continue;
    }
    if (generated(rows)) {
      ++skipped;
      continue;
    }
    const styleRows = [];
    let previous;
    for (const row of commentLines(file.filename, rows)) {
      const claim = row.comment ? declaration(row.comment.trim()) : null;
      if (claim) {
        const merged = previous?.line === row.number - 1 && (pair(previous, claim) || pair(claim, previous));
        if (merged) evidence.pop();
        previous = { scope: 'code-comment', file: file.filename,
          line: merged ? previous.line : row.number, ...(merged || claim) };
        evidence.push(previous);
      } else {
        const signal = reference(row.code ?? row.comment);
        if (signal) mentions.push({ file: file.filename, line: row.number, signal, level: 'low' });
        styleRows.push(row);
      }
    }
    const counts = measure(styleRows, (id, line) => {
      examples[id] ??= { file: file.filename, line };
    });
    for (const key of Object.keys(sample)) sample[key] += counts[key];
    scanned.push({ file: file.filename, additions: rows.length, lines: counts.lines });
  }
  // PR metadata is descriptive only. Do not attribute an unchanged line to
  // a commit or assume every commit changed a particular file.
  if (scanned.length) evidence.push(...metadata(body, commits));
  const partial = gaps.length > 0 || missing.length > 0;
  const attribution = evidence[0]?.scope ?? (partial || !scanned.length ? 'unknown' : 'none');
  const rank = { low: 1, medium: 2, high: 3 };
  evidence.sort((a, b) => rank[b.level] - rank[a.level]);
  const level = evidence[0]?.level ?? (mentions.length ? 'low' : 'info');
  return {
    head, coverage: partial ? 'partial' : scanned.length ? 'complete' : 'skipped',
    scanned, skipped, missing, gaps,
    attribution, level, evidence, mentions, style: assess(sample, calibration, examples),
  };
}
