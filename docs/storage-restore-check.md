# 换机前的存储核对

先暂停编辑与同步，准备一个位于源库和代码仓库之外的私有目录。下面的路径仅供示例，请替换为实际库路径、插件相对路径和未使用的输出名称。清单含文件名和路径，演练副本还含个人笔记、对话、模型回答及任务输出，请勿上传或提交。脚本只读取源库，不切换存储位置，不覆盖已有输出。

## 先查缺失项

```powershell
pnpm storage:inventory --vault 'D:\MyVault' --plugin-dir '.obsidian/plugins/research-agent-reader' --output 'E:\Private\scan-01.json'
```

查看 `unavailable` 中的来源记录 `from`、字段 `field`、目标 `target` 和状态 `status`。另查 `issues`，确认没有扫描超限、未完成写入、目录链接或无法识别的记录。

- `missing` 表示没有找到目标。保留历史，找回对应文件后再用新的输出名称复查。
- `external-not-inspected` 表示外部代码、旧工具目录等未检查，需单独备份和核对。
- `planned-not-created` 是尚未落地的计划写入，列在 `references`，不计入缺失项。
- `OUTPUT_WITHOUT_HISTORY` 表示找不到对应历史的插件输出文件。它会保留在原处，演练不会自动复制，需单独核对。

核对范围包括主题起始选段、选材、各次回答引用和本地对比补查，书目主笔记与关联 PDF，带读、整理、草稿和生成页面，旧对话附件、引用、长回答文件，以及任务输出和交付物。脚本还会枚举库内可见目录中的原文伴随批注，在当前笔记根及兼容目录 `wiki` 下检查批注、回答摘录和带有会话标识的学习导出。旧版批注只按已知格式提取来源路径，不保证锚点仍然有效。

## 在隔离副本演练

```powershell
pnpm storage:rehearse --vault 'D:\MyVault' --plugin-dir '.obsidian/plugins/research-agent-reader' --output-dir 'E:\Private\copy-01' --include-history
node scripts/storage-rehearsal.cjs --verify 'E:\Private\copy-01'
```

默认复制候选存储记录和回答摘录。`--include-history` 另外保留可识别的批注和学习导出、旧对话及任务的选定字段、所引用的插件内长回答与任务输出文件。不会整份复制 `data.json`，设置、密钥配置和运行配置均不在历史字段清单内。原始回答及任务输出本身仍可能含有敏感内容。

查看 `result.json` 中的 `copied` 和 `freshProcessReadEquivalent`，再核对 `recovery-report.json` 中的缺失目标、无效记录、任务与旧对话输出问题。遇到不安全路径或未提交记录时，演练会停在清单阶段。仅缺少来源时仍可保留历史副本。扫描及演练退出码 2 表示有待核对项，1 表示执行失败。离线 `--verify` 只读取副本，核对清单、文件摘要、记录和历史输出，不重新访问原库。

副本读回一致只说明已复制的部分可复查。原文、PDF、外部代码、模型配置、延后处理的存储目录和其他库文件仍需另行备份。文件存在也无法证明原文内容未变。请保留源库，本工具没有原位迁移或整库还原功能。
