# Research Agent Reader

[English](README.md) | 简体中文

Research Agent Reader 是一款桌面端 Obsidian 插件，面向以原文证据为基础的科研文献阅读与个人知识沉淀：整理文献、在多种 Markdown 与 PDF 布局中阅读、以不改写原文的方式做批注与摘录，并按需借助 AI 完成理解与笔记整理。

## 可下载的桌面试用版

下载 [0.94.2 的三个安装文件](https://github.com/lljh2777-cyber/research-agent-reader/releases/tag/0.94.2)，按[安装说明](#安装方式)启用。这是桌面端受限试用版，重点验证了重开论文后恢复正文与阅读分支。验收范围与已知问题见 [0.94.2 发布说明](docs/releases/0.94.2.md)。插件尚未上架 Obsidian 社区插件目录。

当前界面以简体中文为主，计划在首个稳定社区版之前补齐英文界面。

## 核心能力

**以下功能说明、快速上手与目录示例以开发版为准。** 近 13 周阅读热力图、跨主题复习、主题历史索引、多文献比较、自定义文献和笔记目录需要[从源码构建安装](#源码构建安装)。开发版的插件版本号也可能显示为 `0.94.2`。详见[变更记录](CHANGELOG.md)与[开发路线](docs/development-roadmap.md)。

- **工作台与阅读习惯**：首页通过「继续阅读」卡直接恢复上次文献与阅读位置；近 13 周本地「阅读时间」热力图记录专注时长，并汇总文献库、主题学习与待处理入口。
- **文献库与入库**：一篇论文对应一条记录，兼容仅书目登记（DOI / PMID / PMCID / 支持的期刊链接）、本地 PDF、PMC / Unpaywall 全文获取、JATS XML、MinerU 原文包以及 Paper Clipper 剪藏目录；支持人工阅读状态、主要笔记与关联代码仓库。
- **多形态文献阅读器**：支持专注的单栏编辑式阅读，也可切换为中英双栏（含可靠段落联动滚动）、Markdown + PDF 双栏或正文 + 配图/图注双栏；每篇文献独立记住上次打开的文件、栏宽布局与精确滚动/页码位置。详见 [手动双栏阅读](docs/manual-split-reading.md)。
- **无侵入批注与五色摘录**：在 Markdown 或 PDF 中划选文字后，可通过扇形色盘快速标记五色摘录、撰写个人批注，或按需发起 AI 原句解释与连续追问。批注与摘录保存在独立的 `<原文件名>.annotations.md`（或 `wiki/annotations/`）中，不改写论文原文，并在界面中严格区分原文、摘录、个人备注与 AI 生成内容。详见 [批注颜色说明](docs/annotation-colors.md)。
- **主题学习**：在独立导图工作台围绕概念、问题或一组论文展开学习，支持「左右并排」与「节点下方」两种问答展示方式；可随时在「自由讨论」「选定文献」「整个知识库」之间切换资料范围并沿当前分支继续追问，所有引用均可回跳至原文段落、PDF 页码或笔记。

## 快速上手

1. 在 Obsidian 桌面端（`1.11.4+`）按[安装说明](#安装方式)启用插件。使用开发功能前先确认安装来源。
2. 在「文献库」选择「添加文献」，输入 DOI、PMID、PMCID、支持的链接、本地 PDF 绝对路径或论文标题。标题可手工登记，标识查询需联网。
3. 从文献库打开文献，首次默认单栏，之后优先恢复上次的阅读方式。也可直接打开库内 Markdown 或 PDF。右键「选择阅读方式…」可配对另一份文件，或直接查看当前 Markdown 的正文、配图和图注。
4. 划选文字即可上色摘录或添加个人批注。阅读和本地批注可离线使用，无需 AI 账号。AI 解释和主题学习可在 **设置 → Research Agent Reader** 配置 Direct API。独立文字解释也可使用本机 CLI，详见[设置说明](docs/settings.md)。

开发版可用[两篇同名练习论文](docs/trial-acceptance.md)试走摘录、比较、复习和保存笔记。生成回答需要模型，模型调用可能收费。仅命中书目无法判断论文结论，引用编号只表示能找到对应片段。更新插件前请另行[备份并核对学习记录](docs/storage-restore-check.md)。

## 知识库目录组织

插件直接在当前打开的 Obsidian 库中工作，由用户自行指定文献与笔记目录。以下为一种兼容 Paper Clipper 的典型组织方式：

```text
papers/                            # 文献根目录（可自定义）
  <论文目录>/
    paper.md                       # 英文原文 Markdown
    paper.zh-CN.md                 # 中文译文（可选）
    paper.md.annotations.md        # 英文原文的批注与摘录
    paper.zh-CN.md.annotations.md  # 中文译文的批注与摘录
    images/                        # 原文与译文共用的配图
    <原文件名>.pdf                 # 同目录下的 PDF（可选）
wiki/                              # 个人知识笔记
```

文献库会在所选文献目录及其子目录中查找普通 Markdown 和 PDF。默认目录为 `papers/`，`papers/index.md` 是默认文献索引。托管 PDF、JATS 和 MinerU 原文包继续使用各自的目录结构和校验规则。文献目录内的个人批注保存在原文旁，个人编写的 Wiki 笔记也可使用行内批注链接。

知识检索会读取所选笔记目录下的 `sources/`、`methods/` 等正式分类，也能查找已有的 `wiki/` 笔记。阅读回答中的来源路径指向库内实际文件。

`papers/`、`wiki/` 与 `Clippings/` 视为彼此隔离的内容根，请勿跨根建立双向链接或 Markdown 链接。内置的知识库体检主要审计 `wiki/` 与顶层 Markdown，对 `papers/` 和 `Clippings/` 仅执行轻量的跨根边界检查。

<details>
<summary>已核验 MinerU 原文包目录结构（可选）</summary>

```text
papers/<citekey>/
├─ article.md
├─ mineru-result.json
├─ images/
└─ _extraction/
   ├─ manifest.json
   ├─ validation.json
   ├─ viewer-index.json
   ├─ visual-repair.json
   ├─ visual-candidates.json   # 有界复核清单，永不自动应用
   └─ source.pdf               # 可选，用于 PDF 局部裁切重建
```

原生 MinerU 入库会在原子暂存目录中生成版本化辅助文件，并在 `manifest.json` 中记录文件大小与 SHA-256 哈希以校验包完整性（并非出版商加密签名）。旧版无辅助文件的原文包会在内存中重建视图，出现不一致时安全回退至原始资源。

</details>

## 可选与进阶能力

所有外部模型服务、本地 CLI 与扩展工具包均为可选项。

| 能力模块 | 说明 | 详细文档 |
| --- | --- | --- |
| **设置与模型连接** | 常用入口、功能分类、全局搜索、Direct API 配置，以及原生/Tavily 联网检索。 | [设置说明](docs/settings.md) |
| **本机 CLI 批注后端** | 调用本机已安装的 CodeBuddy、Qoder CLI CN 或 OpenCode 指定模型执行独立文字解释。 | [本机 CLI 批注](docs/cli-annotation-backends.md) |
| **交互深读与阅读助手** | 面向 PDF、MinerU 与 JATS 的路线规划、主支线讨论、工具调用轨迹与结构化操作卡。 | [交互深读](docs/interactive-reading.md) · [阅读助手](docs/reading-assistant.md) |
| **混合语义检索** | 可选本地向量索引，接入 SiliconFlow BGE 混合检索与重排。 | [知识库检索与索引](docs/semantic-retrieval.md) |
| **知识整理与草稿** | 预览优先的摘录补充、人工修订历史以及受控的新知识页创建流程。 | [学习内容整理与修订](docs/knowledge-curation.md) |
| **代码阅读** | 面向 Python / R 文件及小型项目的交互阅读，支持源码行号定位与独立学习笔记。 | [代码阅读](docs/code-reading.md) |
| **Research Vault Toolkit** | 可选外部工作流工具包，支持批量深读、知识库检查与 OKF 导出（仅在显式配置或目录同时包含 `AGENTS.md` 与 `tool-library/scripts/run_vault_action.py` 时启用）。 | [可选工具包说明](docs/companion-toolkit.md) |

关于当前精简后的产品主线与交互约定，请参阅 [精简开发约定](docs/reader-simplification.md)。

## 运行要求

- **Obsidian 桌面端 `1.11.4` 及以上版本**。由于依赖 Node.js API 且支持启动用户显式配置的本机进程，暂不支持移动端。
- 核心阅读、文献库管理与本地批注**不需要 AI 账号、Python 或任何外部工具包**。
- 通过可选的 Agent 入库操作新建文章 Wiki 笔记时，系统 PATH 中需要有独立的 Node.js 可执行文件。
- 插件不会自行下载、安装或更新任何外部脚本、CLI 工具、模型或依赖；缺少可选工具时仅提示不可用，不影响阅读器与内置体检正常运行。

## 安装方式

### Release 安装（0.94.2 桌面端受限试用版）

1. 从 [Release 0.94.2](https://github.com/lljh2777-cyber/research-agent-reader/releases/tag/0.94.2) 下载 `main.js`、`manifest.json`、`styles.css`。
2. 将三个文件放入 `<vault>/.obsidian/plugins/research-agent-reader/`。如已在 Obsidian 中自定义配置目录，请将 `.obsidian` 换成实际目录名。
3. 在 Obsidian 的 **设置 → 第三方插件** 中启用 **Research Agent Reader**。更新已有安装时，先禁用插件、替换这三个文件后再重新启用。

### Beta 安装（BRAT）

安装社区插件 **BRAT**，添加仓库 `https://github.com/lljh2777-cyber/research-agent-reader` 并选择已发布版本。BRAT 跟随发布标签，不会安装开发分支的源码。Release 标签与 `manifest.json` 版本号严格一致（不带 `v` 前缀）。

### 源码构建安装

```powershell
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
```

只将 `main.js`、`manifest.json`、`styles.css` 复制到独立测试库的 `<测试库>/.obsidian/plugins/research-agent-reader/`，然后在 Obsidian 中启用。

### 反馈问题

请附上安装来源和构建标识。在 **设置 → Research Agent Reader** 中搜索「构建标识」，点击「复制构建标识」即可获得版本、构建类型、可用的 Git 提交号与构建指纹。已发布的 `0.94.2` 没有此按钮，请填写版本号和下载链接或 BRAT 标签。请勿附上私人文件、本机路径或凭据。

## 隐私、权限与信任边界

Research Agent Reader **不包含任何客户端遥测（telemetry）**，也不加载广告。

仅在用户显式配置或主动触发对应功能时，插件才会执行以下操作：

- 读写当前打开的 Obsidian 库中的文件；
- 读取用户手动指定的库外项目目录（全新安装时不会自动推断父目录）；
- 启动用户显式配置的本机进程（`Codex CLI`、`Claude Code`、`OpenCode`、`CodeBuddy`、`Qoder CLI CN`、`MinerU`、`Python`、`R` 或 `Obsidian CLI`），沿用其已有认证；私有的临时启动描述文件或独立 OpenCode 缓存会保留在本地而不会自动删除；
- 手动刷新模型目录时，向 CodeBuddy / Qoder CLI CN / OpenCode 查询可用模型列表及 Qoder CN 账号额度（不发送库内文本或 AI 任务）；
- 向已配置的模型服务商发送选中的提示词、检索片段、显式附加的图片，或用于文献身份预检的 PDF 首页有界文本（本地 PDF 预检不发送绝对路径）；
- 仅在用户明确确认后，将所选文档上传至已配置的 MinerU 服务进行转换；
- 通过论文标识查询公开的 Europe PMC / Crossref 书目信息，并经直连 HTTPS 下载 PMC 或 Unpaywall 发现的开放 PDF（不附带 Cookie、API Key 或模型调用，下载目标与重定向均经过公网地址校验；启用 Unpaywall 时会发送 DOI 与用户填写的联系邮箱）；
- 在本地 `data.json` 保存有界任务记录，并在 `.obsidian/plugins/research-agent-reader/task-output/dashboard-runs/` 保存已完成任务的完整输出（可通过「清除已完成任务」清理）。

Direct API 密钥与可选的 MinerU Token 通过 **Obsidian SecretStorage** 引用，`data.json` 中仅保存密钥名称而非明文。请在使用前自行审阅所启用外部服务的条款与隐私政策。漏洞报告与详细信任边界见 [SECURITY.md](SECURITY.md)。

## 本地开发

```powershell
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm test
pnpm verify:public
```

- `main.js` 为构建产物，不纳入版本控制。
- 新测试入口登记在 [tests/test-manifest.cjs](tests/test-manifest.cjs)。`pnpm test:manifest` 检查漏登、失效和重复项。`pnpm test:offline` 运行内存测试，`pnpm test` 还会运行实盘、进程和本机回环测试。宿主、联网、可能收费、长基准、升级与专项实盘测试单列，运行条件见清单及[发布检查说明](docs/release-checklist.md)。
- 如需在本地启用私有 MinerU 回归样本，可在运行 `pnpm test` 前设置 `$env:AGENT_DASHBOARD_FIXTURE_WORKSPACE = "D:\path\to\research-workspace"`。
- 运行 Obsidian CLI 诊断前请设置 `OBSIDIAN_VAULT_NAME`（可选 `OBSIDIAN_CLI_PATH`），随后执行 `pnpm obsidian:qa`。
- 执行 `pnpm test-vault:prepare` 可生成包含当前构建插件与公开测试样本的临时验证库（详见 [公开发布检查清单](docs/release-checklist.md)）。
- 检索基准测试可执行 `pnpm test:retrieval-benchmark`（详见 [检索基准说明](docs/retrieval-benchmark.md)）。

## 许可协议

MIT 协议，详见 [LICENSE](LICENSE)。第三方集成与开发工具声明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
