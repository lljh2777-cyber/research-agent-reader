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
	return { root, plugin, directory };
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
