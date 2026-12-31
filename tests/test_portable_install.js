"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const Module = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");

const repo = path.resolve(__dirname, "..");
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "reader-portable-"));
const prepare = path.join(repo, "scripts", "prepare-test-vault.mjs");
const assets = ["main.js", "manifest.json", "styles.css"];
const surveyPdf = fs.readFileSync(path.join(__dirname, "fixtures", "portable-field-survey.pdf"));

function write(root, relative, content) {
	const file = path.join(root, relative);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, content, { flag: "wx" });
}

test("the production build resolves its entry and output from the repository", () => {
	const run = spawnSync(process.execPath, [path.join(repo, "esbuild.config.mjs")], { cwd: sandbox, encoding: "utf8" });
	assert.equal(run.status, 0, run.stderr);
	assert.ok(fs.statSync(path.join(repo, "main.js")).size > 0);
	assert.equal(fs.existsSync(path.join(sandbox, "main.js")), false);
});

test("the clean-vault command accepts a new or empty path from another working directory", () => {
	for (const name of ["全新 [A]/Notes & Papers", "already empty"]) {
		const vault = path.join(sandbox, name);
		if (name === "already empty") fs.mkdirSync(vault);
		const run = spawnSync(process.execPath, [prepare, "--output", name], { cwd: sandbox, encoding: "utf8" });
		assert.equal(run.status, 0, run.stderr);
		const { vaultRoot, pluginInstallRoot } = JSON.parse(run.stdout);
		assert.equal(fs.realpathSync(vaultRoot), fs.realpathSync(vault));
		assert.equal(pluginInstallRoot, path.join(vaultRoot, ".obsidian", "plugins", "research-agent-reader"));
		assert.deepEqual(fs.readdirSync(pluginInstallRoot).sort(), assets.slice().sort());
		for (const asset of assets) {
			assert.deepEqual(fs.readFileSync(path.join(pluginInstallRoot, asset)), fs.readFileSync(path.join(repo, asset)));
		}
	}
});

test("the clean-vault command refuses occupied destinations before changing any contents", () => {
	const vault = path.join(sandbox, "already in use");
	const settings = ".obsidian/community-plugins.json", note = "wiki/index.md";
	write(vault, settings, '["another-plugin"]');
	write(vault, note, "# Existing index");
	const run = spawnSync(process.execPath, [prepare, "--output", vault], { cwd: sandbox, encoding: "utf8" });
	assert.notEqual(run.status, 0);
	assert.match(run.stderr, /empty/i);
	assert.equal(fs.readFileSync(path.join(vault, settings), "utf8"), '["another-plugin"]');
	assert.equal(fs.readFileSync(path.join(vault, note), "utf8"), "# Existing index");
	assert.deepEqual(fs.readdirSync(vault).sort(), [".obsidian", "wiki"]);
	assert.deepEqual(fs.readdirSync(path.join(vault, ".obsidian")), ["community-plugins.json"]);
});

// Only Obsidian and its CodeMirror modules come from the host. The installation
// has no node_modules, repository files, settings, toolkit or paper collection.
function install(name) {
	const root = path.join(sandbox, name), configDir = ".研究 settings";
	const relative = path.posix.join(configDir, "plugins", "research-agent-reader");
	const directory = path.join(root, relative);
	fs.mkdirSync(directory, { recursive: true });
	for (const asset of assets) fs.copyFileSync(path.join(repo, asset), path.join(directory, asset), fs.constants.COPYFILE_EXCL);
	class FileSystemAdapter { getBasePath() { return root; } }
	class Base {}
	const obsidian = {
		Plugin: Base, Component: Base, ItemView: Base, Modal: Base, PluginSettingTab: Base,
		TFile: class {}, FileSystemAdapter, normalizePath: value => value, parseYaml: JSON.parse,
	};
	const entry = path.join(directory, "main.js"), installed = new Module(entry, module);
	installed.require = id => {
		if (id === "obsidian") return obsidian;
		if (id === "electron") return {};
		if (Module.isBuiltin(id) || ["@codemirror/state", "@codemirror/view"].includes(id)) return require(id);
		throw Error("Undeclared runtime dependency: " + id);
	};
	installed.load(entry);
	const plugin = new installed.exports();
	plugin.manifest = { ...JSON.parse(fs.readFileSync(path.join(directory, "manifest.json"), "utf8")), dir: relative };
	plugin.app = { vault: { adapter: new FileSystemAdapter(), configDir, getMarkdownFiles: () => [] }, metadataCache: { resolvedLinks: {} } };
	return { root, plugin, directory, TFile: obsidian.TFile };
}

test("the installed bundle opens an empty library and uses the active Obsidian configuration directory", async () => {
	const { plugin, root, directory } = install("Empty vault");
	await plugin.loadSettings();
	const empty = await plugin.inspectPaperLibrary();
	assert.equal(empty.complete, true);
	assert.deepEqual(empty.papers, []);
	assert.equal(plugin.settings.toolkitRoot, "");
	assert.deepEqual(plugin.settings.providerProfiles, []);
	assert.equal(fs.existsSync(path.join(directory, "data.json")), true);
	delete plugin.manifest.dir;
	assert.equal(plugin.readingPluginDirectory(), directory);
	write(directory, "reading-sessions/interrupted.json", "{");
	assert.deepEqual((await plugin.inspectPaperLibrary()).readIssues.map(issue => issue.path), ["reading-sessions/interrupted.json"]);
	assert.equal(fs.existsSync(path.join(root, ".obsidian")), false);
});

test("the installed library discovers ordinary papers without a pre-existing configuration", async () => {
	const { root, plugin } = install("Default 资料");
	const md = "papers/Field trip/article.md", pdf = "papers/Coast [2].PDF";
	write(root, md, "# Coastal survey\nA plain Markdown paper.");
	write(root, pdf, surveyPdf);
	await plugin.loadSettings();
	const result = await plugin.inspectPaperLibrary();
	assert.deepEqual(result.readIssues, []);
	const sources = result.papers.flatMap(paper => paper.objects.map(object => object.source));
	assert.deepEqual(sources.map(source => [source.path, source.format, source.verification.state]).sort(), [
		[pdf, "pdf", "verified"], [md, "markdown", "verified"],
	].sort());
});

test("directory selection finds nested papers and reports a bad sibling by filename", async () => {
	const { root, plugin } = install("Custom 资料");
	const dirs = { papers: "Library & 文献/Field studies", notes: "My notes" };
	const folder = dirs.papers + "/Été 2026/Coast [West]";
	const md = folder + "/原始记录 (B).md", pdf = folder + "/z-tide.pdf", bad = folder + "/a-incomplete.pdf";
	write(root, md, "# Different manuscript");
	write(root, pdf, surveyPdf);
	write(root, bad, "unfinished download");
	write(root, "Unselected/Outside.md", "# Personal");
	await plugin.loadSettings();
	await plugin.configureLibraryDirectories(dirs);
	const result = await plugin.inspectPaperLibrary();
	assert.deepEqual(result.papers.flatMap(paper => paper.objects.map(object => object.id)).sort(), [md, pdf].sort());
	assert.deepEqual(result.readIssues.map(issue => issue.path), [bad]);
	assert.equal(result.complete, false);
	const persisted = JSON.parse(fs.readFileSync(path.join(plugin.readingPluginDirectory(), "data.json"), "utf8"));
	assert.deepEqual(persisted.settings.libraryDirectories, dirs);
});

test("configured knowledge notes supply verified reading evidence without admitting other vault files", async () => {
	const { root, plugin, TFile } = install("Independent knowledge notes");
	const notes = "海岸 Notes", source = notes + "/sources/expedition.md", other = "Private/sources/expedition.md";
	const legacy = "wiki/methods/survey.md", sidecar = source + ".annotations.md";
	const files = [source, other, legacy, sidecar].map(name => {
		write(root, name, "# Survey\nTidal salinity gradients are strongest in the estuary.\n");
		return Object.assign(new TFile(), {
			path: name, name: path.posix.basename(name), basename: path.posix.basename(name, ".md"),
			extension: "md", stat: fs.statSync(path.join(root, name)),
		});
	});
	Object.assign(plugin.app.vault, {
		getMarkdownFiles: () => files, getAbstractFileByPath: name => files.find(file => file.path === name),
		getFileByPath: name => files.find(file => file.path === name) ?? null,
		cachedRead: file => fs.promises.readFile(path.join(root, file.path), "utf8"),
	});
	plugin.app.metadataCache.getFileCache = file => ({ frontmatter: file.path === source ? { doi: "10.1234/estuary" } : {} });
	await plugin.loadSettings();
	await plugin.configureLibraryDirectories({ papers: "Local publications", notes });
	plugin.settings.knowledgeRetrievalMode = "lexical";
	const scoped = await plugin.searchKnowledge("estuary", { identityQuery: "10.1234/estuary" });
	assert.deepEqual(scoped.scope, [source]);
	assert.deepEqual(scoped.hits.map(hit => hit.path), [source]);
	const hit = scoped.hits[0];
	const packet = await plugin.readVaultEvidencePacket({ knowledge_passages: [hit, { ...hit, path: other }, { ...hit, path: sidecar }] });
	assert.deepEqual(packet.map(item => item.path), [source]);
	assert.match(packet[0].content, /Tidal salinity gradients/);
	assert.deepEqual(await plugin.readVaultEvidencePacket({ knowledge_passages: [{ ...hit, hash: "0".repeat(64) }] }), []);
	plugin.getReadingWorkspace();
	const evidence = await plugin.readingEngine.vaultSearch("estuary");
	assert.deepEqual(evidence.evidence.map(item => item.path).sort(), [source, legacy].sort());
	plugin.settings.knowledgeRetrievalMode = "rerank";
	plugin.searchKnowledge = async (_query, options) => { assert.deepEqual(options.paperPaths, [source]); return scoped; };
	const current = await plugin.readingEngine.vaultSearch("estuary", {
		question: "本文如何测量盐度？", source: { path: "papers/expedition/article.md", title: "Field expedition" }, signal: new AbortController().signal,
	});
	assert.deepEqual(current.evidence.map(item => item.path), [source]);
});

for (const entry of ["knowledge search", "deep reading lexical search"]) {
	test(entry + " cites only the requested DOI from the configured notes directory", async () => {
		const { root, plugin, TFile } = install(entry);
		const notes = "独立笔记", doi = "10.99999/qzrv.dxk731", control = "10.99999/qzrv.dxk732", missing = "10.99999/qzrv.dxk733";
		const targetPath = notes + "/sources/field-record.md", controlPath = notes + "/sources/control-record.md";
		const targetQuote = "The copper tracer arrived after thirty-seven minutes.";
		const controlQuote = "The copper tracer arrived after ninety-one minutes.";
		const cases = [
			[targetPath, "https://doi.org/" + doi.toUpperCase(), targetQuote],
			[controlPath, control, controlQuote],
			["Outside/sources/field-record.md", doi, "The copper tracer arrived after nine hundred minutes."],
		];
		const files = cases.map(([name, id, quote]) => {
			const frontmatter = { title: "Coastal tracer study", doi: id };
			write(root, name, "---\ntitle: Coastal tracer study\ndoi: " + id + "\n---\n# Observations\n" + quote + "\n");
			return Object.assign(new TFile(), { path: name, basename: path.posix.basename(name, ".md"), extension: "md", stat: fs.statSync(path.join(root, name)), frontmatter });
		});
		Object.assign(plugin.app.vault, {
			getMarkdownFiles: () => files, getAbstractFileByPath: name => files.find(file => file.path === name),
			getFileByPath: name => files.find(file => file.path === name) ?? null,
			cachedRead: file => fs.promises.readFile(path.join(root, file.path), "utf8"),
		});
		plugin.app.metadataCache.getFileCache = file => ({ frontmatter: file.frontmatter });
		await plugin.loadSettings();
		await plugin.configureLibraryDirectories({ papers: "文献原件", notes });
		plugin.settings.knowledgeRetrievalMode = "lexical";
		plugin.getReadingWorkspace();
		async function citations(question, keywords = question) {
			if (entry === "knowledge search") {
				const result = await plugin.searchKnowledge(keywords, keywords === question ? {} : { identityQuery: question });
				const packets = await plugin.readVaultEvidencePacket({ knowledge_passages: result.hits, knowledge: { scope: result.scope } });
				return packets.map(p => [p.path, p.content]);
			}
			const result = await plugin.readingEngine.vaultSearch(keywords, {
				question, source: { kind: "article", path: "文献原件/实测.md", title: "Notes from the coast" }, signal: new AbortController().signal,
			});
			return result.evidence.map(e => [e.path, e.text]);
		}
		if (entry === "deep reading lexical search") {
			assert.deepEqual(await citations("本文采用了什么方法？", "copper tracer"), [], "no unique source note");
		}
		for (const [question, keywords, expected, quote] of [
			[doi, doi, targetPath, targetQuote],
			[doi + " copper tracer", doi + " copper tracer", targetPath, targetQuote],
			["https://doi.org/" + doi.toUpperCase(), "copper tracer", targetPath, targetQuote],
			[doi + " 本文 control-record", "copper tracer", targetPath, targetQuote],
			[control, control, controlPath, controlQuote],
		]) {
			const hits = await citations(question, keywords);
			assert.deepEqual(hits.map(([name]) => name), [expected], question);
			assert.ok(hits[0][1].includes(quote), question);
		}
		for (const question of [missing, missing + " copper tracer", missing + " 本文 field-record"]) {
			assert.deepEqual(await citations(question), [], question);
		}
	});
}
