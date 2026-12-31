import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(scriptDir, "..");
const args = process.argv.slice(2);
const outputIndex = args.indexOf("--output");
const explicitOutput = outputIndex >= 0 ? String(args[outputIndex + 1] || "").trim() : "";
if (outputIndex >= 0 && !explicitOutput) {
	throw new Error("--output requires an explicit empty or disposable Vault path.");
}

const vaultRoot = explicitOutput
	? path.resolve(explicitOutput)
	: fs.mkdtempSync(path.join(os.tmpdir(), "research-agent-reader-test-vault-"));
const pluginInstallRoot = path.join(vaultRoot, ".obsidian", "plugins", "research-agent-reader");
const artifacts = ["main.js", "manifest.json", "styles.css"];
for (const artifact of artifacts) {
	if (!fs.statSync(path.join(pluginRoot, artifact), { throwIfNoEntry: false })?.isFile()) {
		throw new Error("Missing " + artifact + ". Run pnpm build before preparing a test Vault.");
	}
}
if (fs.lstatSync(vaultRoot, { throwIfNoEntry: false })?.isSymbolicLink()) {
	throw new Error("Choose a new or empty ordinary Vault directory.");
}
fs.mkdirSync(vaultRoot, { recursive: true });
if (fs.readdirSync(vaultRoot).length) throw new Error("Choose a new or empty Vault directory: " + vaultRoot);
// Claim the configuration directory before writing, including on concurrent runs.
fs.mkdirSync(path.join(vaultRoot, ".obsidian"));
fs.mkdirSync(pluginInstallRoot, { recursive: true });

function writeUtf8(relativePath, content) {
	const target = path.join(vaultRoot, ...relativePath.split("/"));
	fs.mkdirSync(path.dirname(target), { recursive: true });
	fs.writeFileSync(target, content, { encoding: "utf8", flag: "wx" });
}

for (const artifact of artifacts) {
	fs.copyFileSync(path.join(pluginRoot, artifact), path.join(pluginInstallRoot, artifact), fs.constants.COPYFILE_EXCL);
}

writeUtf8(".obsidian/community-plugins.json", `${JSON.stringify(["research-agent-reader"], null, 2)}\n`);
writeUtf8(".obsidian/app.json", `${JSON.stringify({ showUnsupportedFiles: true }, null, 2)}\n`);
const trialPapers = ["甲.md", "乙.md"];
for (const name of trialPapers) {
	writeUtf8("papers/" + name, fs.readFileSync(path.join(pluginRoot, "tests", "fixtures", "reader-trial", name), "utf8"));
}
writeUtf8("试用任务.md", `# 阅读与复核练习

使用本测试库的两份虚构材料。请记录第一次尝试的结果和需要帮助的地方。

1. 打开 papers/甲.md，摘录结果中带数字的一句，写下自己对适用条件的理解。确认原文没有改变。
2. 把 papers/甲.md 和 papers/乙.md 放在一起提问。比较两篇论文的样本、阅读环境与准确率结果。能否判断一周后的效果？核对引文，标出还想再看的回答。
3. 次日重新打开插件，找回标记的那一轮，保存为 Markdown 笔记。关闭后从这个主题找回笔记。

生成回答会把所选片段和问题交给模型，可能产生费用。只使用获准的测试配置，保持联网补充关闭。没有可用模型时只保存问题，另记未完成的步骤。
`);
writeUtf8("README - Research Agent Reader QA.md", `# Research Agent Reader clean-Vault QA

This disposable Vault was generated from the standalone repository. It contains no Research Vault Toolkit, Python configuration, Agent CLI configuration, or private paper data.

For a first-use session, start with 试用任务.md before reading the instructions below. The two papers are synthetic and have the same title.

## Manual smoke flow

1. Open this folder as a Vault in Obsidian Desktop.
2. Enable community plugins, then enable **Research Agent Reader**.
3. Open \`Clippings/Web Clipper sample.md\`; it should remain a normal Markdown tab. Use its file context menu or More options → 选择阅读方式… → 正文＋图片与图注 to open the research reader explicitly.
4. Confirm that the left pane contains body text without the image or caption.
5. Confirm that the right pane shows the image, inferred label \`Fig. 1\`, and its caption.
6. Open \`papers/Plain Markdown paper.md\`; it should also remain a normal tab until you explicitly choose a reading mode.
7. Select a sentence in the reading pane: a floating 批注 chip should appear next to the selection (the pane header also has a 批注 button). Open it, type a short note, and save without an AI backend. Confirm the new note is saved in \`papers/Plain Markdown paper.md.annotations.md\` beside the unchanged source. Regular Wiki editing keeps its existing inline annotation behavior; a hotkey can be assigned to 批注所选文字.
8. Run **Knowledge base health check**; it should work without Python or a toolkit path.
9. Open Research Agent Reader settings. Core features should be described as available and the optional toolkit as unconfigured.
10. Open an AI explanation without a configured backend. Confirm the plugin explains which backend needs configuration and you can still save a personal note.
11. Right-click \`Manual/English sample.md\` → 选择阅读方式… → 英文＋中文 Markdown (one option). In the directory tree confirm the current language is 英文原文, expand Manual and select \`中文样本.md\`, then open the pair. Search must retain folder ancestry; clearing search restores the tree. Also start from the Chinese file and confirm left English / right Chinese. Confirm each pane has file name, annotation and one-shot sync controls. The pair has no translation metadata: synchronization must say reading progress, and Chinese AI contrast must stop before any provider call.
12. Click the 交换左右位置 icon between the file names. Confirm titles and contents exchange sides, source language and reading positions stay attached to each document, and swapping again returns the original order. Toggle linked scrolling, resize the divider, save independent excerpts and reload the plugin. Confirm both selected paths, displayed order and saved state return; canceling a file replacement must retain the pair. Add a local PDF if you also want to exercise Markdown＋PDF; this generated fixture does not include one.
13. With linking off, click each sample's [1] citation and footnote return link. Only that pane may scroll; the file bar, linkage controls and both pane headers must stay visible. Repeat after swapping the panes. The references are synthetic navigation fixtures, not scientific evidence.

Do not use this generated Vault for real notes.
`);
writeUtf8("Clippings/Web Clipper sample.md", `---
title: "Web Clipper sample"
source: "https://example.com/research-paper"
---
# Web Clipper sample

This paragraph remains in the left reading pane.

![](assets/figure.png)

Genes looped to metastasis-specific enhancers are associated with disease progression. This caption intentionally has no figure number so the reader must infer Fig. 1.

The article body continues after the figure caption.
`);
writeUtf8("papers/Plain Markdown paper.md", `---
title: "Plain Markdown paper"
---
# Plain Markdown paper

Ordinary Markdown can be opened explicitly in the reader, without configuring a folder.

This fixture intentionally contains no cross-root links.
`);
writeUtf8("Manual/English sample.md", `# Manual reading sample

A manual reading pair keeps both source files unchanged.[^1]

Matching reading progress does not verify scientific conclusions or translation accuracy.

[^1]: Synthetic reference for navigation QA.
`);
writeUtf8("Manual/中文样本.md", `# 手动阅读样本

手动配对阅读保持两份来源文件不变。[^1]

相同阅读进度不代表科学结论或翻译准确性已经核验。

[^1]: 导航验收用合成引用。
`);
writeUtf8("wiki/index.md", `---
type: moc
---
# Test knowledge index

This page exists so the built-in health check has an authored Wiki scope.
`);
const tinyPng = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR42mNkYPj/n4GBgYGJAQoAHgQCAZB7rLkAAAAASUVORK5CYII=",
	"base64",
);
const imagePath = path.join(vaultRoot, "Clippings", "assets", "figure.png");
fs.mkdirSync(path.dirname(imagePath), { recursive: true });
fs.writeFileSync(imagePath, tinyPng, { flag: "wx" });

const requiredFiles = [
	".obsidian/plugins/research-agent-reader/main.js",
	".obsidian/plugins/research-agent-reader/manifest.json",
	".obsidian/plugins/research-agent-reader/styles.css",
	"Clippings/Web Clipper sample.md",
	"Manual/English sample.md",
	"Manual/中文样本.md",
	"papers/Plain Markdown paper.md",
	"wiki/index.md",
	"试用任务.md",
	...trialPapers.map(name => "papers/" + name),
];
for (const relativePath of requiredFiles) {
	if (!fs.existsSync(path.join(vaultRoot, ...relativePath.split("/")))) {
		throw new Error(`Test Vault is incomplete: ${relativePath}`);
	}
}

process.stdout.write(`${JSON.stringify({
	vaultRoot,
	pluginInstallRoot,
	requiredFiles,
	launchedObsidian: false,
}, null, 2)}\n`);
