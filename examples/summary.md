> 示例使用虚构的 PR 数据，展示三档告警和样本风格分。

## Claude PR 检测 · 已检查

**ERROR [HIGH]** · 版本 `0123456789ab` · 1 个源码文件 · 22 行新增或替换内容 · 跳过 0 个文件


### 1. Claude 署名与生成声明

| 等级 | 来源 | 工具或模型 | 依据 | 位置 |
| --- | --- | --- | --- | --- |
| ERROR [HIGH] | 新增代码注释 | Claude Code (Opus) | 生成声明 | <code>src/example.ts</code> L1 |
| WARN [MEDIUM] | 提交信息 | 其他 Agent + Claude Fable | assisted-by | `ffffffffffff` |
| WARN [LOW] | PR 描述 | Claude Code | 生成声明 | PR 正文 |

提交署名仅代表该提交的声明。PR 正文的署名可能只涉及描述本身。

### 2. Claude 代码风格相似度

**26/100** · 未达到风格复核阈值（51 分） · 20 行有效代码

| 风格特征 | 命中行数 | 得分 | 首次命中 |
| --- | ---: | ---: | --- |
| 多词描述性标识符 | 1 | 3/14 | <code>src/example.ts</code> L4 |
| 较长的说明性注释 | 1 | 23/64 | <code>src/example.ts</code> L3 |
| 注释中的行内代码或破折号 | 0 | 0/22 | — |

相似度不能证明作者身份，也无法区分 Claude Code 和通过其他方式调用的 Claude 模型。

### 3. 关键词与 SDK 引用 · WARN [LOW]

共 1 行，仅说明代码中有相关引用，不能据此认定使用了 Claude 生成代码。

| 命中类型 | 位置 |
| --- | --- |
| Anthropic SDK | <code>src/example.ts</code> L2 |

_仅供人工复核，不阻断合并。_
