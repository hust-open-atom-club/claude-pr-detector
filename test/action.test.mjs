import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collect } from '../src/github.mjs';
import { analyze } from '../src/analyze.mjs';

const head = 'a'.repeat(40);
const state = { number: 5, head: { sha: head }, base: { sha: 'b'.repeat(40) },
  body: 'Generated with Claude Code', changed_files: 1, commits: 1 };
const event = { pull_request: state };
const env = { INPUT_TOKEN: 'fake-token', GITHUB_REPOSITORY: 'example/demo', GITHUB_API_URL: 'https://example.org/api/v3' };
const source = { filename: 'main.go', status: 'modified', additions: 1, deletions: 1,
  patch: '@@ -7 +7 @@\n-old\n+new'};
const commit = { sha: head, commit: { message: 'update\n\nCo-authored-by: Claude <noreply@anthropic.com>' } };
const response = input => Response.json(input);

test('reads only the intended PR via GET, paginates both lists, and rechecks the revision', async () => {
  const paths = [];
  const result = await collect(event, env, async (url, opts) => {
    const base = 'https://example.org/api/v3/repos/example/demo/pulls/5';
    assert.ok(url.startsWith(base));
    assert.equal(opts.redirect, 'error');
    assert.equal(opts.method ?? 'GET', 'GET');
    assert.equal(opts.headers.Authorization, 'Bearer fake-token');
    const path = url.slice(base.length);
    paths.push(path);
    if (!path) return response({ ...state, changed_files: 101, commits: 101 });
    const second = path.endsWith('page=2');
    if (path.startsWith('/files')) return response(second ? [source] :
      Array.from({ length: 100 }, (_, i) => ({ ...source, filename: i + '.md' })));
    return response(second ? [commit] :
      Array.from({ length: 100 }, (_, i) => ({ sha: String(i), commit: { message: 'other' } })));
  });
  assert.deepEqual(paths, ['', '/files?per_page=100&page=1', '/files?per_page=100&page=2',
    '/commits?per_page=100&page=1', '/commits?per_page=100&page=2', '']);
  assert.equal(analyze(result).coverage, 'complete');
  assert.equal(analyze(result).attribution, 'commit');
});

test('docs-only PR skips commit lookup and attribution', async () => {
  const result = await collect(event, env, async url => {
    assert.ok(!url.includes('/commits'));
    return response(url.includes('/files') ? [{ ...source, filename: 'docs.md' }] : state);
  });
  assert.equal(analyze(result).coverage, 'skipped');
});

test('API limits and incomplete listings never produce a clean result', async () => {
  const result = await collect(event, env, async url => {
    if (url.includes('/files')) return response([source]);
    if (url.includes('/commits')) {
      const page = Number(new URL(url).searchParams.get('page'));
      assert.ok(page <= 3);
      return response(Array.from({ length: page === 3 ? 50 : 100 },
        (_, i) => ({ sha: String(page * 100 + i), commit: { message: 'clean' } })));
    }
    return response({ ...state, commits: 251, changed_files: 3100 });
  });
  assert.equal(result.gaps.length, 2);
  assert.equal(analyze(result).attribution, 'pr-only');
  assert.equal(analyze(result).coverage, 'partial');
});

test('API commit failure retains diff coverage and marks the report partial', async () => {
  const result = await collect(event, env, async url => {
    if (url.includes('/commits')) return new Response('denied', { status: 403 });
    return response(url.includes('/files') ? [source] : state);
  });
  assert.equal(analyze(result).coverage, 'partial');
  assert.equal(analyze(result).style.lines, 1);
});

test('head and base updates discard the stale result', async () => {
  for (const side of ['head', 'base']) {
    let n = 0;
    await assert.rejects(collect(event, env, async url => {
      if (url.includes('/files')) return response([source]);
      if (url.includes('/commits')) return response([commit]);
      return response(n++ ? { ...state, [side]: { sha: 'c'.repeat(40) } } : state);
    }), /PR 版本已变化/);
  }
});

test('invalid event or missing token never sends a request', async () => {
  const unused = () => assert.fail('unexpected network call');
  await assert.rejects(collect({}, env, unused), /pull_request/);
  await assert.rejects(collect(event, { ...env, INPUT_TOKEN: '' }, unused), /token/);
});

function execute(t, ok, message = commit.commit.message, extra, body = state.body) {
  const dir = mkdtempSync(join(tmpdir(), 'claude-pr-test-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const eventPath = join(dir, 'event.json');
  const summary = join(dir, 'summary');
  const outputs = join(dir, 'outputs');
  const mock = join(dir, 'mock.mjs');
  writeFileSync(eventPath, JSON.stringify(event));
  const file = extra ?? { ...source, additions: 20, deletions: 0,
    patch: '@@ -0,0 +1,20 @@\n' + Array(20).fill('+if x { return }').join('\n') };
  writeFileSync(mock, ok ?
    'globalThis.fetch = async url => Response.json(url.includes("/files") ? ' + JSON.stringify([file]) +
    ' : url.includes("/commits") ? ' + JSON.stringify([{...commit, commit:{message}}]) + ' : ' + JSON.stringify({ ...state, body }) + ');' :
    'globalThis.fetch = async () => { throw Error("fake-token hidden") };');
  const main = fileURLToPath(new URL('../src/main.mjs', import.meta.url));
  const child = spawnSync(process.execPath, ['--import', mock, main], {
    cwd: dir, encoding: 'utf8', env: { ...env, GITHUB_EVENT_PATH: eventPath,
      'INPUT_STYLE-REFERENCE': '[[6,30],[0,0],[0,0],[0,0]]',
      GITHUB_OUTPUT: outputs, GITHUB_STEP_SUMMARY: summary, RUNNER_TEMP: dir },
  });
  assert.equal(child.status, 0, child.stderr);
  const values = Object.fromEntries(readFileSync(outputs, 'utf8').trim().split('\n').map(l => l.split('=')));
  const markdown = readFileSync(summary, 'utf8');
  const json = JSON.parse(readFileSync(values['report-path'], 'utf8'));
  assert.doesNotMatch(JSON.stringify([child.stdout, child.stderr, values, markdown, json]), /fake-token/);
  return { values, markdown, json, log: child.stdout };
}

test('actual entrypoint warns and exits successfully even with an explicit signature', t => {
  const { values, markdown, json, log } = execute(t, true);
  assert.equal(values.coverage, 'complete');
  assert.equal(values.attribution, 'commit');
  assert.equal(values['style-score'], '0');
  assert.equal(values['style-match'], 'false');
  assert.equal(values['style-rate'], '0.2');
  assert.equal(json.evidence.length, 2);
  assert.match(markdown, /20\.0%/);
  assert.equal(values.level, 'low');
  assert.match(log, /::warning title=WARN \[LOW\]/);
});

test('ERROR annotations do not fail the process or set an unsuccessful exit code', t => {
  const { values, log, markdown } = execute(t, true, 'Generated using Claude Code (Fable 5)');
  assert.equal(values.level, 'high');
  assert.match(log, /::error title=ERROR \[HIGH\]/);
  assert.match(markdown, /Claude Code \(Fable\)/);
});

test('other agents using Opus emit a medium warning, independent of a Claude Code PR footer', t => {
  const { values, log } = execute(t, true, 'Assisted-by: Editor (claude-opus-4-6)');
  assert.equal(values.level, 'medium');
  assert.match(log, /::warning title=WARN \[MEDIUM\]/);
  assert.doesNotMatch(log, /::error/);
});

test('weak references annotate changed lines with escaped path properties', t => {
  const { values, log, json } = execute(t, true, 'fix', {
    ...source, filename: 'x,y%\n::error::foo.py', patch: '@@ -7 +7 @@\n-old\n+import anthropic',
  });
  assert.equal(values.mentions, '1');
  assert.equal(json.mentions[0].line, 7);
  assert.match(log, /file=x%2Cy%25%0A%3A%3Aerror%3A%3Afoo.py,line=7::仅命中 Anthropic SDK/);
  assert.doesNotMatch(log, /::error/);
});

test('template fixture emits only a keyword warning on its added line', t => {
  const { values, log, json } = execute(t, true, 'add fixture', {
    filename: 'example.ts', status: 'added', additions: 3, deletions: 0,
    patch: '@@ -0,0 +1,3 @@\n+const fixture = `\n+// Generated with Claude Code using Opus\n+`;',
  }, '');
  assert.equal(values.attribution, 'none');
  assert.equal(values.level, 'low');
  assert.deepEqual(json.evidence, []);
  assert.match(log, /::warning .*file=example\.ts,line=2::仅命中 Claude Code 关键词/);
  assert.doesNotMatch(log, /::error/);
});

test('actual entrypoint reports unavailable on API failure without blocking', t => {
  const { values, log } = execute(t, false);
  assert.equal(values.coverage, 'unavailable');
  assert.equal(values.attribution, 'unknown');
  assert.equal(values['style-score'], '');
  assert.match(log, /::warning::/);
});
