// Convert local JSONL snapshots of GitHub PRs into auditable numeric features.
// Only file patches enter the detector. Never pass commit messages or PR bodies.
import { readFileSync } from 'node:fs';
import { analyze } from '../src/analyze.mjs';
import { rules } from '../src/style.mjs';

const rows = new Map();
const fields = ['repo', 'pr', 'merge', 'date', 'class', 'model', 'toolEvidence', 'language',
  'eligibility', 'lines', ...rules.map(([key]) => key)];
for (const path of process.argv.slice(2)) {
  for (const line of readFileSync(path, 'utf8').trim().split('\n')) {
    const data = JSON.parse(line);
    const { repo, pr, merged, mergedAt, files, label, names, agent, bodyAgent } = data;
    const id = repo + '#' + pr;
    if (rows.has(id)) throw Error('Duplicate ' + id);
    if (!['cc', 'hist', 'recent', 'other', 'extraFable'].includes(label) || !/^[a-f0-9]{40}$/.test(merged) ||
        (['cc','extraFable'].includes(label) && !names?.length) ||
        (data.merge && data.merge !== merged) ||
        (label === 'hist' && mergedAt >= '2023-01-01')) throw Error('Unexpected label ' + id);
    const result = analyze({ files, commits: [] });
    const lang = new Map();
    for (const f of result.scanned) {
      const ext = f.file.split('.').at(-1).toLowerCase();
      const key = /^[mc]?[jt]sx?$/.test(ext) ? 'web' : ext;
      lang.set(key, (lang.get(key) ?? 0) + f.lines);
    }
    const dominant = [...lang.entries()].sort((a,b) => b[1] - a[1])[0]?.[0] ?? '-';
    const {style} = result;
    const eligibility = result.coverage !== 'complete' ? result.coverage :
      style.score === null ? 'small' : (result.mentions.length || result.evidence.length) ? 'marker' : 'use';
    const tool = agent ? (bodyAgent ? 'both' : 'merge') : bodyAgent ? 'body' : '-';
    const row = [repo, pr, merged, mergedAt, label, names?.join('+') || '-', tool, dominant,
      eligibility, style.lines, ...style.features.map(f => f.count)];
    if (row.some(value => !/^[a-z0-9_.+\/-]+$/i.test(value))) throw Error('Invalid row ' + id);
    rows.set(id, row.join(','));
  }
}
console.log(fields.join(','));
for (const row of [...rows.values()].sort()) console.log(row);
