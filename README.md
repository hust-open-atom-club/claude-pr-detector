# Claude PR Detector

本项目旨在配合 [MITNC-1.1（MIT + No Capture）](https://github.com/the-shop/mitnc/tree/v1.1) 使用，帮助维护者在审查 PR 时了解 Claude Code 和 Anthropic 模型的参与情况。告警等级是项目的审查规则。使用某个模型本身不能证明违反许可条款，工具也无法判断服务商如何留存或使用代码。

在 GitHub Actions 运行摘要中分开显示 Claude 署名、代码风格和关键词引用。检测目标限定为 Claude Code 与 Anthropic 的 Claude 系列模型。仅提示人工复核，所有检测等级都以成功状态退出。

## 安装

**已有项目**可直接将安装包解压到目标仓库根目录。手动安装时，将本项目的 `action.yml` 和 `src/` 复制到目标仓库的 `.github/actions/claude-pr-detector/`，将 [工作流示例](examples/claude-pr.yml) 复制为 `.github/workflows/claude-pr.yml`。

工作流从 PR 的基线提交加载检测器。首次安装合入目标分支后，后续 PR 即可检测。打开 PR 的 **Checks → Claude PR Detector** 查看注解，在对应运行的 **Summary** 查看完整报告。现有工作流不会收到自动评论，Action 不改标签，也不提交审查意见。

**直接引用本仓库**时，无需 checkout。将下面的 `COMMIT_SHA` 替换为经过审查的完整提交 SHA。

```yaml
name: Claude PR Detector
on:
  pull_request:
    types: [opened, reopened, synchronize, edited, ready_for_review]
permissions:
  pull-requests: read
jobs:
  claude-pr:
    runs-on: ubuntu-latest
    continue-on-error: true
    steps:
      - uses: hust-open-atom-club/claude-pr-detector@COMMIT_SHA
        id: claude
```

## 日志等级

| 运行日志 | GitHub 注解 | 依据 |
| --- | --- | --- |
| `ERROR [HIGH]` | error | 在同一处声明中明确关联 Claude Code 与 Fable 或 Opus |
| `WARN [MEDIUM]` | warning | 其他 Agent 使用 Fable 或 Opus，或只声明了这两类模型，工具未注明 |
| `WARN [LOW]` | warning | Claude Code 搭配其他模型或未标明模型，或其他 Claude 署名 |
| `WARN [LOW]` | warning | 新增行仅出现 Claude、Claude Code、模型标识符或 Anthropic SDK，单列为引用 |
| `INFO` | 无 | 没有相关声明或引用，风格分仅供参考 |

例子均为模拟输入。

| 输入 | 等级 |
| --- | --- |
| `Assisted-by: Claude Code (Claude Fable 5)` | HIGH |
| `Generated with Claude Code using claude-opus-4-6` | HIGH |
| `Assisted-by: Editor (Claude Opus 4.6)` | MEDIUM |
| `Co-Authored-By: Claude Opus 4.6 <noreply@anthropic.com>` | MEDIUM，未明确工具 |
| `AI-Tool: Claude Code` 后紧跟 `AI-Model: claude-sonnet-4-6` | LOW |
| `from anthropic import Anthropic` 或 `const id = "claude-opus-4-6"` | LOW，仅引用 |

同一提交、PR 正文或同一文件连续新增注释中的成对工具和模型字段可以关联。也识别 Claude Code 页脚和相隔一个空行的共同作者署名，以及同一提交的 `claude[bot]` 身份和模型字段。不同提交、不同文件、PR 正文与提交互不拼接。模型字符串、普通关键词、SDK 引用和风格分永远不会升级署名告警。

注解按等级或引用类别保留首次命中，避免大量重复日志。摘要分别列出最多 25 条声明和 20 条引用，JSON 保留全部记录。错误注解只表达优先级。示例作业还配置了 `continue-on-error: true`，请保持为非必需检查。

## 范围与限制

- 通过 GitHub REST API 读取 PR 文件补丁和提交列表。只分析新增行和替换后的新行。跳过删除行、纯重命名、文档、锁文件、常见生成文件与第三方目录。重命名同时修改的文件只分析新增部分。文件类型与排除规则见 [diff.mjs](src/diff.mjs)。
- 对 JavaScript 和 TypeScript，补丁中可见的上下文仅帮助识别字符串边界，不计分、不发出告警。模板字符串和 JSX/TSX 渲染文本里的示例署名仅按关键词引用处理。[词法扫描](src/javascript.mjs) 只跟踪补丁内的可见内容，遇到复杂语法或起始符在补丁范围之外时仍可能误判。
- 在存在适用源码改动时，另读 PR 正文和本 PR 的提交署名作为元数据。它们只表示相应范围的声明，无法证明某一行代码的来源。仅改文档的 PR 跳过检测。可能漏掉自定义、删除或刻意隐藏的署名。
- 不执行 PR 代码，不向模型服务发送代码，无需 Anthropic API key。安装包工作流额外申请 `contents: read` 来读取基线检测器。使用 Node.js 24 和内置模块，无需安装 npm 包。
- GitHub 列表有 3,000 个文件和 250 个提交的上限。遇到截断、缺少补丁、补丁超过 200 万字符或单行超过 8,192 字符，会标记 `partial`，仅统计完整补丁。版本变化或无法读取 PR 时标记 `unavailable`，不会当作未命中。
- 日志与摘要不输出源码、会话链接或原始提交说明。文件名、行号和提交缩写用于定位。JSON 位于当前 runner 的临时目录，默认不上传。

## 风格分与参考频率

[风格检测](src/style.mjs) 只分析新增和替换后的代码行。使用 6 个项目的 PR 拟合权重后，说明性注释占 64 分，注释中的行内代码或破折号占 22 分，多词标识符占 14 分。有效代码少于 20 行时不打分。达到 51 分时单独提示人工复核，风格分不改变日志等级。

在未参与拟合的 Ruff、Next.js 和 Transformers 上，风格规则对 80 个历史对照误报 15 个（18.75%），对 87 个有 Claude 署名的 PR 漏报 37 个（42.53%）。近期未发现署名的 51 个 PR 中也有 32 个达到阈值。这些样本的真实来源未知。**风格分不能确认作者、工具、具体模型或许可违规。** 详见[校准报告与样本](calibration/README.md)和[报告示例](examples/summary.md)。

若有独立标注的同类 PR，可用可选输入 `style-reference` 传入四个区间的样本统计。区间依次为 0–24、25–49、50–74、75–100。每组为 `[已确认 Claude 参与的 PR 数, 标注总数]`。当前区间至少 30 个样本时，另报该区间的实测占比。默认不提供参考数据，也不推算单个 PR 的生成概率。

## Outputs

| 名称 | 含义 |
| --- | --- |
| `level` | 最高告警等级，取值为 `high`、`medium`、`low`、`info` 或 `unknown` |
| `attribution` | 声明范围，按 `code-comment`、`commit`、`pr-only` 优先顺序返回。无声明为 `none`，无法判断为 `unknown` |
| `mentions` | 仅关键词或 SDK 引用的行数 |
| `style-score` | 0–100 的风格分，样本不足时为空 |
| `style-match` | 风格分是否达到复核阈值，样本不足时为空 |
| `style-rate` | 可选的分段实测占比，0–1，缺少样本时为空 |
| `coverage` | `complete`、`partial`、`skipped` 或 `unavailable`。应优先检查此字段 |
| `report-path` | 本次运行生成的 JSON 报告绝对路径 |

## 开发与验证

```sh
node --test
node calibration/evaluate.mjs --check
```

本地测试使用构造的补丁和模拟的 API 响应，权重复算使用真实 PR 的特征计数，均无需联网。仓库的[测试工作流](.github/workflows/test.yml) 在推送和 PR 中验证本次改动。

本仓库的[独立 PR 检查](.github/workflows/claude-pr.yml)直接使用 [GitHub Marketplace 发布的 Claude PR Detector](https://github.com/marketplace/actions/claude-pr-detector)，固定到发布版本对应的完整提交 SHA。新建、重新打开、推送新提交、编辑 PR 或将草稿转为待审时，检测作业只申请 `pull-requests: read`，无需检出 PR 代码。

在 PR 的 **Checks → Claude PR Detector / Scan PR for Claude** 查看注解，在运行摘要中查看署名、风格分和关键词引用。检测结果不阻断合并。新版本发布后，更新工作流中的 SHA 和版本注释即可切换版本。

## License

Copyright (c) 2026 HUST OpenAtom Club

本项目采用 [MIT + No Capture License（MITNC-1.1）](LICENSE)，标识符为 `LicenseRef-MITNC-1.1`。这是源码可用许可，未获 OSI 开源认证。请以随项目分发的许可证全文为准。

## References

本项目独立实现检测逻辑。下列两个工具用于参考设计思路，没有复制其代码、配置表或模型权重。

- [whowrote](https://github.com/daniel63194/whowrote) 提供了从 PR 和提交声明识别 AI 参与的思路。
- [vibecheck](https://github.com/o-k-a-y/vibecheck) 提供了按风格特征拆分展示代码检测结果的思路。

相关文档包括 [Claude Code 的署名设置](https://code.claude.com/docs/en/settings-reference#attribution)、[GitHub PR 接口](https://docs.github.com/en/rest/pulls/pulls) 和 [GitHub Actions 工作流命令](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-commands)。
