// Refit using the development repositories only, then evaluate on unseen projects.
import { readFileSync } from 'node:fs';
import { rules } from '../src/style.mjs';

const holdout = new Set(['astral-sh/ruff', 'vercel/next.js', 'huggingface/transformers']);
const old = [22,12,13,18,15,20,0,0,0];
const [header, ...lines] = readFileSync(new URL('./samples.csv', import.meta.url), 'utf8').trim().split(/\r?\n/);
const fields = header.split(',');
const rows = lines.map(line => {
  const cells = line.split(',');
  const d = Object.fromEntries(fields.map((key,i) => [key, cells[i]]));
  const x = rules.map(([id, , density]) => Math.min(1, Number(d[id]) / (Number(d.lines) * density)));
  return { ...d, x, y: Number(['cc','extraFable'].includes(d.class)) };
});
const eligible = rows.filter(d => d.eligibility === 'use');
const labeled = eligible.filter(d => ['cc', 'hist'].includes(d.class));
const train = labeled.filter(d => !holdout.has(d.repo));
const test = labeled.filter(d => holdout.has(d.repo));
const sum = a => a.reduce((s,n) => s+n, 0);
const dot = (x,w) => sum(x.map((v,j) => v*w[j]));
const score = (d,w) => sum(d.x.map((v,j) => Math.round(v*w[j])));

// Projected gradient descent with L2 penalty. Give every repository and
// class the same total weight. The intercept is not a style feature.
function fit(data) {
  const counts = new Map();
  const key = d => d.repo + '/' + d.class;
  for (const d of data) counts.set(key(d), (counts.get(key(d)) ?? 0) + 1);
  const weights = data.map(d => 1 / (counts.size * counts.get(key(d))));
  let w = rules.map(() => 0), b = 0;
  for (let round = 0; round < 1500; ++round) {
    const grad = w.map(v => v * 0.025);
    let bias = 0;
    for (const [i,d] of data.entries()) {
      const residual = (1/(1+Math.exp(-b-dot(d.x,w))) - d.y) * weights[i];
      bias += residual;
      d.x.forEach((v,j) => { grad[j] += residual * v; });
    }
    w = w.map((v,j) => Math.max(0,v-grad[j]));
    b -= bias;
  }
  if (!sum(w)) throw Error('No positive signals');
  const raw = w.map(v => 100*v/sum(w));
  const integer = raw.map(Math.floor);
  const order = raw.map((v,j) => ({j, rest:v-integer[j]})).sort((a,b) => b.rest-a.rest);
  for (const {j} of order.slice(0,100-sum(integer))) integer[j]++;
  return integer;
}

function stats(data,w,threshold) {
  const pos = data.filter(d => d.y).map(d => score(d,w));
  const neg = data.filter(d => !d.y).map(d => score(d,w));
  const tp = pos.filter(s => s>=threshold).length, fn = pos.length-tp;
  const fp = neg.filter(s => s>=threshold).length, tn = neg.length-fp;
  const fpr = fp/neg.length, fnr = fn/pos.length;
  const auc = sum(pos.map(s => sum(neg.map(t => s===t ? 0.5 : Number(s>t))))) / (pos.length*neg.length);
  return {threshold,tp,fp,tn,fn,fpr,fnr,balanced:1-(fpr+fnr)/2,auc};
}

// PR review budget: at most 20% of historical controls in development.
// Optimize balanced accuracy under that budget. Break ties by lower FPR.
function tune(w) {
  const scores = Array.from({length:101},(_,i)=>stats(train,w,i+1));
  return scores.filter(s=>s.fpr<=0.20).sort((a,b)=>b.balanced-a.balanced || a.fpr-b.fpr || a.threshold-b.threshold)[0];
}

const w = fit(train);
const baseline = tune(old), calibrated = tune(w);
const threshold = calibrated.threshold;
const model = { weights: Object.fromEntries(rules.map(([id],i)=>[id,w[i]])), threshold };
const summary = { model, baseline, calibrated };
if (process.argv.includes('--train-only')) console.log(JSON.stringify(summary, null, 2));
if (!process.argv.includes('--train-only')) {
  const results = { ...summary };
  const record = (name, data) => {
    results[name] = {before:stats(data,old,baseline.threshold), after:stats(data,w,threshold)};
  };
  record('holdout',test);
  for (const repo of holdout) record(repo,test.filter(d=>d.repo===repo));
  for (const name of ['opus','fable','sonnet','tool']) {
    record(name,test.filter(d=> d.y && (name==='tool' ? d.toolEvidence!=='-' : d.model.split('+').includes(name))));
  }
  // Pair in ascending size order within the same repo and language, at
  // most 2x different in effective line counts, without replacement.
  const paired = [];
  const available = new Set(test.filter(d=>!d.y));
  for (const p of test.filter(d=>d.y).sort((a,b)=>a.lines-b.lines)) {
    const distance = n => Math.abs(Math.log2(n.lines/p.lines));
    const candidate = [...available].filter(n => n.repo===p.repo && n.language===p.language && distance(n)<=1)
      .sort((a,b)=>distance(a)-distance(b))[0];
    if (candidate) { paired.push(p,candidate); available.delete(candidate); }
  }
  record('matched',paired);
  // Recent PRs do not have verified negative labels. Only report the
  // proportion reaching the threshold, never call it a false positive rate.
  results.additional = {};
  for (const group of ['recent','other','extraFable']) {
    const data = eligible.filter(d => d.class === group);
    results.additional[group] = {
      n:data.length, before:data.filter(d=>score(d,old)>=baseline.threshold).length,
      after:data.filter(d=>score(d,w)>=threshold).length,
    };
  }
  console.log(JSON.stringify(results, (k,v)=> typeof v==='number'?+v.toFixed(5):v, 2));
  if (process.argv.includes('--check')) {
    const { threshold: live, assess } = await import('../src/style.mjs');
    if (live !== threshold || rules.some((rule,j) => rule[3] !== w[j])) throw Error('Runtime weights differ from calibration');
    if (new Set(rows.map(d=>d.merge)).size !== rows.length) throw Error('Duplicate merge in sample');
    for (const d of eligible) {
      const counts = Object.fromEntries(['lines', ...rules.map(([id])=>id)].map(key=>[key, Number(d[key])]));
      const actual = assess(counts, '', {});
      if (actual.score !== score(d,w) || actual.match !== (actual.score >= threshold)) {
        throw Error('Scoring mismatch for ' + d.repo + '#' + d.pr);
      }
    }
  }
}
