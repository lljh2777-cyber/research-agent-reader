"use strict";
// Exercise the plugin's actual deep-reading callback, retrievers and evidence validation in memory.
const assert = require("node:assert/strict");
const { loadReading } = require("./reading-test-helpers");

class TFile {
	constructor(path, title, doi, text) {
		this.path = path;
		this.basename = path.split("/").at(-1).slice(0, -3);
		this.extension = "md";
		this.stat = { mtime: 1, size: text.length };
		this.frontmatter = { title, doi };
		this.text = text;
	}
}
class Base {}
class FileSystemAdapter { getBasePath() { return process.cwd(); } }
const obsidian = {
	Plugin: Base, ItemView: Base, Component: Base, Modal: Base, SuggestModal: Base, FuzzySuggestModal: Base,
	PluginSettingTab: Base, FileSystemAdapter, TFile, normalizePath: path => path,
};
const ranked = [];
let offline = false;
class Models {
	async embed(inputs) {
		if (offline) throw new Error("offline");
		return inputs.map(() => new Float32Array([1]));
	}
	async rerank(_query, inputs) {
		ranked.push(...inputs);
		if (offline) throw new Error("offline");
		return inputs.map((_, index) => ({ index, score: 1 }));
	}
}
const { default: Plugin } = loadReading("plugin.ts", {
	obsidian, electron: {},
	"./reading/workspace": { ReadingWorkspaceService: Base },
	"./views/library-management": { ensureLibraryFolder: async () => {} },
	"./retrieval/models": { BgeModels: Models },
	"./retrieval/store": { FileVectorStorage: class { async read() { return null; } async write() {} } },
});

async function main() {
	const alpha = new TFile("wiki/sources/Alpha.md", "Alpha", "10.1234/alpha", "Survey enrolled ninety participants.");
	const beta = new TFile("wiki/sources/Beta.md", "Beta", "10.1234/beta", "Survey calibration on fifty children.");
	const files = [alpha, beta], reads = [];
	const file = path => files.find(f => f.path === path);
	const plugin = new Plugin();
	plugin.manifest = { dir: "mock" };
	plugin.settings = { knowledgeRetrievalMode: "lexical" };
	plugin.app = {
		metadataCache: { getFileCache: f => ({ frontmatter: f.frontmatter }) },
		vault: { adapter: new FileSystemAdapter(), getMarkdownFiles: () => files, getFileByPath: file,
			getAbstractFileByPath: file, cachedRead: async f => { reads.push(f.path); return f.text; } },
	};
	const search = plugin.getReadingEngine().vaultSearch;
	const article = { kind: "article", path: "papers/Alpha/article.md", title: "Alpha" };
	const signal = new AbortController().signal;
	const ask = (question, query = "survey", source = article) => search(query, { question, source, signal });
	const paths = result => result.evidence.map(e => e.path).sort();

	const mismatch = await ask("本文采用了什么校准方法？", "calibration");
	assert.deepEqual(paths(mismatch), [], "the only keyword hit belongs to another paper");
	assert.ok(mismatch.warnings.length);
	assert.ok(!reads.includes(beta.path), "current-paper lookup must not read unrelated note bodies");
	await plugin.getKnowledgeService().update();
	assert.equal(plugin.knowledgeService.status.state, "ready");
	beta.frontmatter.title = alpha.frontmatter.title;
	for (const mode of ["lexical", "rerank", "hybrid"]) {
		plugin.settings.knowledgeRetrievalMode = mode;
		ranked.length = 0;
		reads.length = 0;
		for (const question of ["本文的样本量？", "作者比较了哪些组？", "What does this paper report?"]) {
			assert.deepEqual(paths(await ask(question)), [alpha.path], mode + " resolves by key before title");
		}
		assert.ok(!reads.includes(beta.path));
		if (mode !== "lexical") assert.ok(ranked.length && ranked.every(input => !input.includes("children")));
		for (const title of ["Alpha", "Missing"]) {
			const result = await ask("这篇论文有多少人？", "survey", { kind: "pdf", path: "study.pdf", title });
			assert.deepEqual(paths(result), [], mode + " missing or ambiguous title");
			assert.ok(result.warnings.length);
		}
		for (const question of [
			"只依据本文，不要引用其他论文", "本文采用了什么方法？不与其他文献对比。", "样本量是多少？不要引用其他论文。",
			"仅限当前论文的结果", "Use only this paper, not other studies.", "Report results without using other studies.",
		]) {
			assert.deepEqual(paths(await ask(question)), [alpha.path], mode + " a negative comparison must never widen scope");
		}
		assert.deepEqual(paths(await ask("仅限本文，请勿引用 10.1234/beta")), [], "a conflicting identifier cannot lift a restriction");
		assert.deepEqual(paths(await ask("10.1234/beta 本文使用何方法？")), [beta.path]);
		assert.deepEqual(paths(await ask("10.1234/missing")), []);
		assert.deepEqual(paths(await ask("比较本文和其他论文的样本量")), [alpha.path, beta.path]);
		assert.deepEqual(paths(await ask("不要遗漏其他变量。比较本文和其他论文的样本量")), [alpha.path, beta.path]);
		if (mode !== "lexical") {
			offline = true;
			const fallback = await ask("本研究有多少人？");
			assert.deepEqual(paths(fallback), [alpha.path]);
			assert.ok(fallback.warnings.some(w => w.includes("回退")));
			offline = false;
		}
	}
	plugin.settings.knowledgeRetrievalMode = "lexical";
	const structured = { kind: "structured", path: "papers/Alpha--jats--sample/article.md", title: "Alpha",
		structured: { manifest: { citekey: "Alpha", identity: { identifiers: { doi: "10.1234/beta" } } } } };
	assert.deepEqual(paths(await ask("本文研究了什么？", "survey", structured)), [beta.path], "a conflicting DOI vetoes a matching key");
	structured.structured.manifest.identity.identifiers.doi = "10.1234/missing";
	assert.deepEqual(paths(await ask("本文研究了什么？", "survey", structured)), []);
	beta.frontmatter.title = "Beta";
	assert.deepEqual(paths(await ask("这篇论文有多少人？", "survey", { kind: "pdf", path: "study.pdf", title: "alpha" })), [alpha.path]);
	plugin.saveSettings = async () => {};
	await plugin.configureLibraryDirectories({ papers: "文献", notes: "研究/笔记" });
	const local = new TFile("研究/笔记/sources/Alpha.md", "Alpha", "10.1234/other", "Survey data");
	files.push(local);
	assert.deepEqual(paths(await ask("本文研究了什么？")), [], "same key in configured and legacy roots is ambiguous");
	files.shift();
	assert.deepEqual(paths(await ask("本文研究了什么？")), [local.path]);
	local.frontmatter.type = "topic-learning-record";
	assert.deepEqual(paths(await ask("本文研究了什么？")), [], "learning records cannot be cited as the current paper");
	plugin.knowledgeService.dispose();
	console.log("READING_EVIDENCE_SCOPE_OK");
}
main().catch(error => { console.error(error); process.exitCode = 1; });
