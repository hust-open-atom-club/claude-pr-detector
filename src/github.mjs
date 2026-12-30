import { isCandidate } from './diff.mjs';

export class ScanError extends Error {}

// Only use the runner's API endpoint. Ignore URLs and repository coordinates
// supplied inside the pull request, including all fork-controlled links.
export async function collect(event, env, request = fetch) {
  const pr = event.pull_request;
  const repo = env.GITHUB_REPOSITORY;
  const token = env.INPUT_TOKEN;
  if (!pr || !Number.isSafeInteger(pr.number) || pr.number < 1 ||
      !/^[\w.-]+\/[\w.-]+$/.test(repo) || !token) {
    throw new ScanError('需要 pull_request 事件和可读取 PR 的 GitHub token。');
  }
  const api = new URL(env.GITHUB_API_URL || 'https://api.github.com');
  if (api.protocol !== 'https:') throw new ScanError('GitHub API 必须使用 HTTPS。');
  const endpoint = api.href.replace(/\/$/, '') + '/repos/' + repo + '/pulls/' + pr.number;
  const deadline = AbortSignal.timeout(100_000);
  async function get(path) {
    const response = await request(endpoint + path, {
      headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token },
      redirect: 'error', signal: AbortSignal.any([deadline, AbortSignal.timeout(20_000)]),
    });
    if (!response.ok) throw new ScanError('GitHub API 读取失败，HTTP ' + response.status + '。');
    return response.json();
  }

  // Both API lists refer to the current PR, not a revision pinned by SHA.
  // Discard the result if the PR moved while its pages were being read.
  async function snapshot() {
    const state = await get('');
    if (!/^[a-f0-9]{40,64}$/.test(state.head.sha) ||
        state.head.sha !== pr.head.sha || state.base.sha !== pr.base.sha) {
      throw new ScanError('PR 版本已变化，已放弃本次结果。请查看最新运行。');
    }
    return state;
  }
  const state = await snapshot();
  const gaps = [];
  async function list(resource, expected, limit, key) {
    if (!Number.isSafeInteger(expected) || expected < 0) throw new ScanError('无法确认 PR 的检查范围。');
    const unique = new Map();
    for (let page = 1; page <= Math.ceil(Math.min(expected, limit) / 100); ++page) {
      const items = await get('/' + resource + '?per_page=100&page=' + page);
      if (!Array.isArray(items)) throw new ScanError('GitHub API 返回的列表无效。');
      for (const item of items) unique.set(item[key], item);
      if (items.length < 100) break;
    }
    if (unique.size !== expected || expected > limit) {
      const label = resource === 'files' ? '文件列表' : '提交列表';
      gaps.push(label + '仅返回 ' + unique.size + '/' + expected + ' 项。');
    }
    return [...unique.values()];
  }
  const files = await list('files', state.changed_files, 3000, 'filename');
  let commits = [];
  if (files.some(isCandidate)) {
    try {
      commits = await list('commits', state.commits, 250, 'sha');
    } catch {
      gaps.push('提交列表读取失败，署名检查不完整。');
    }
  }
  const latest = await snapshot();
  return { head: state.head.sha, body: latest.body, files, commits, gaps };
}
