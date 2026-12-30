import { readFileSync } from 'node:fs';
import { analyze } from './analyze.mjs';
import { collect, ScanError } from './github.mjs';
import { publish } from './report.mjs';

let report;
try {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const input = await collect(event, process.env);
  report = analyze(input, process.env['INPUT_STYLE-REFERENCE']);
} catch (error) {
  // Raw fetch or parse errors can include credentials or untrusted PR content.
  report = {
    coverage: 'unavailable',
    reason: error instanceof ScanError ? error.message : '读取或解析 PR 失败，未判定代码来源。',
  };
}
try {
  publish(report, process.env);
} catch {
  console.log('::warning::Claude PR 检测无法写入完整报告。');
}
