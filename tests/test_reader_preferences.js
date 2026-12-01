"use strict";
const assert = require("node:assert/strict");
const { loadReading } = require("./reading-test-helpers");
const { DEFAULT_SETTINGS, normalizeReaderModeSettings } = loadReading("runtime/settings.ts");
const { projectLibrary } = loadReading("library/projection.ts");
const { paperReadingFiles } = loadReading("reader/paper-files.ts");
const { MineruReaderView } = loadReading("views/mineru-reader.ts", {
	obsidian: { ItemView: class { constructor(leaf) { this.leaf = leaf; } }, Component: class {}, TFile: class {} },
});

const entry = "Clippings/sample/paper.md";
const defaults = normalizeReaderModeSettings({});
assert.equal(defaults.mineruReaderDefaultMode, "pdf", "existing installations keep their ordinary default");
assert.equal(defaults.mineruReaderBilingualLinked, true);
assert.equal(defaults.mineruReaderBilingualSplitRatio, 0.5);
assert.equal(normalizeReaderModeSettings({ mineruReaderDefaultMode: "visuals" }).mineruReaderDefaultMode, "visuals");
assert.equal(normalizeReaderModeSettings({ mineruReaderDefaultMode: "invalid" }).mineruReaderDefaultMode, "pdf");
for (const value of [null, "0.6", NaN, Infinity]) {
	assert.equal(normalizeReaderModeSettings({ mineruReaderBilingualSplitRatio: value }).mineruReaderBilingualSplitRatio, 0.5);
}
assert.equal(normalizeReaderModeSettings({ mineruReaderBilingualSplitRatio: 0.1 }).mineruReaderBilingualSplitRatio, 0.3);
assert.equal(normalizeReaderModeSettings({ mineruReaderBilingualSplitRatio: 0.9 }).mineruReaderBilingualSplitRatio, 0.7);

const make = (stored) => {
	const settings = { ...DEFAULT_SETTINGS, ...normalizeReaderModeSettings(stored) };
	const view = new MineruReaderView({}, { app: {}, settings });
	view.requestStateSave = () => {};
	return { view, settings };
};

(async () => {
	const Base = class {};
	class File { constructor(path) { this.path = path; this.extension = path.split(".").pop(); } }
	const obsidian = { Plugin: Base, PluginSettingTab: Base, Component: Base, ItemView: Base, MarkdownView: Base, Modal: Base, TFile: File };
	let directory;
	const Plugin = loadReading("plugin.ts", { obsidian, electron: {}, "./library/clipper": { clipperDirectory: () => directory, isClipperPath: p => p.startsWith("@paper-clipper/") } }).default, plugin = new Plugin();
	const paths = ["文献/A/paper.md", "文献/A/paper.zh-CN.md", "文献/A/local.pdf"];
	const data = projectLibrary(paths.map(path => ({ kind: "source", id: path, title: "A", identifiers: { doi: "10.1234/a" }, source: { path, format: path.endsWith("pdf") ? "pdf" : "markdown", saved: true, verification: { state: "verified", fingerprint: "a".repeat(64) } } })));
	const paper = data.papers[0], singles = [], splits = [], files = new Map(paths.map(path => [path, new File(path)])), signal = new AbortController().signal;
	plugin.inspectPaperLibrary = async () => data; plugin.scheduleSettingsSave = async () => {};
	plugin.settings = { paperReadingPlaces: {}, clipperProgress: {} };
	const leaf = { view: {}, openFile: async (file, state) => singles.push([file.path, state]) };
	plugin.app = { vault: { getAbstractFileByPath: p => files.get(p) }, workspace: { getLeaf: () => leaf, getLeavesOfType: () => [], revealLeaf: async () => {} } };
	plugin.openManualSplit = async state => { splits.push(state); };
	assert.deepEqual(paperReadingFiles(paper).map(f => f.label), ["中文 MD", "英文 MD", "PDF"]);
	await plugin.openLibraryPaper(paper, signal);
	assert.equal(singles.at(-1)[0], paths[1]);
	plugin.settings.paperReadingPlaces[paths[2]] = { updated: Date.now() + 1000, page: 4 };
	await plugin.openLibraryPaper(paper, signal);
	assert.deepEqual(singles.at(-1), [paths[2], { active: true, eState: { subpath: "#page=4" } }]);
	const split = { mode: "md-pdf", entry: paths[0], left: paths[0], right: paths[2], pdfPage: 4, paragraph: { index: 2, inset: 10 } };
	plugin.settings.paperReadingPlaces[paths[0]] = { updated: Date.now() + 2000, split };
	await plugin.openLibraryPaper(paper, signal);
	assert.deepEqual(splits.at(-1), split);
	await plugin.openLibraryPaper(paper, signal, paths[1]);
	assert.equal(singles.at(-1)[0], paths[1]); assert.equal(splits.length, 1);
	const alreadyOpen = { loadIfDeferred: async () => {}, getViewState: () => ({ state: { file: paths[1] } }) };
	plugin.app.workspace.getLeavesOfType = () => [alreadyOpen];
	const before = singles.length;
	await plugin.openLibraryPaper(paper, signal, paths[1]);
	assert.equal(singles.length, before, "revealing an open file must preserve its live position");
	plugin.app.workspace.getLeavesOfType = () => [];
	const virtual = "@paper-clipper/" + "a".repeat(64) + "/paper.md";
	const clipData = projectLibrary([{ kind: "source", id: virtual, title: "A", identifiers: paper.identifiers, source: { format: "markdown", path: virtual, saved: true, bilingual: true, verification: { state: "verified", fingerprint: "a".repeat(64) } } }]);
	const root = require("node:path").resolve("test-vault");
	directory = { root: require("node:path").join(root, "文献"), paper: async () => ({ folder: "A" }) };
	plugin.getActiveVaultRoot = () => root; plugin.inspectPaperLibrary = async () => clipData;
	await plugin.openLibraryPaper(clipData.papers[0], signal);
	assert.equal(splits.length, 2, "a Clipper package in this vault resumes its local split");
	assert.deepEqual(splits.at(-1), split);
	const { ClipperReaderView } = loadReading("views/clipper-reader.ts", { obsidian });
	const clipped = new ClipperReaderView({}, {});
	await clipped.setState({ key: "a".repeat(64), layout: "zh-CN" }, {});
	assert.equal(clipped.getState().layout, "zh-CN");

	const { view, settings } = make({ mineruReaderDefaultMode: "bilingual", mineruReaderBilingualLinked: false, mineruReaderBilingualSplitRatio: 0.6 });
	await view.setState({ articlePath: entry }, {});
	assert.equal(view.getState().bilingual, true, "fresh English entry uses the bilingual default");
	assert.equal(view.getState().bilingualRatio, 0.6);
	await view.setState({ articlePath: entry, mode: "visuals" }, {});
	assert.equal(view.getState().bilingual, false, "legacy saved reference mode without a bilingual flag also wins over new defaults");
	assert.equal(view.getState().mode, "visuals");
	await view.setArticlePath("Clippings/another/paper.zh-CN.md");
	assert.equal(view.getState().bilingual, true, "reused reader also applies the default to a new Chinese entry");
	await view.setArticlePath("Clippings/ordinary.md");
	assert.equal(view.getState().bilingual, false, "ordinary files are never forced into bilingual reading");

	const saved = { linked: true, active: "zh-CN", positions: { en: { blockId: "b-2", progress: 0.4 } } };
	await view.setState({ articlePath: entry, bilingual: false, bilingualRatio: 0.42, bilingualState: saved }, {});
	assert.equal(view.getState().bilingual, false, "saved manual ordinary mode wins over new defaults");
	assert.equal(view.getState().bilingualRatio, 0.42);
	assert.deepEqual(view.getState().bilingualState, saved);
	settings.mineruReaderDefaultMode = "pdf";
	await view.setState({ articlePath: entry, bilingual: true, bilingualRatio: 0.58, bilingualState: saved }, {});
	assert.equal(view.getState().bilingual, true, "saved bilingual mode survives a different global default");
	assert.equal(view.getState().bilingualRatio, 0.58);
	view.readerPackage = {};
	await view.setArticlePath(entry);
	assert.equal(view.getState().bilingualRatio, 0.58, "reopening the same document keeps the current layout");

	let renders = 0;
	view.renderWorkspace = async () => { renders++; };
	view.bilingualReader = { snapshot: () => saved };
	view.switchReaderLayout(false);
	assert.equal(view.getState().bilingual, false);
	assert.deepEqual(view.getState().bilingualState, saved, "switching layout retains source-bound positions");
	view.switchReaderLayout(true);
	assert.equal(view.getState().bilingual, true);
	assert.equal(renders, 2);
	view.bilingualReader = null;
	await view.setArticlePath("papers/sample/article.md");
	view.switchReaderLayout(true);
	assert.equal(view.getState().bilingual, false, "unsupported sources reject a programmatic bilingual choice");

	console.log("READER_PREFERENCES_OK: legacy defaults, validation, new-document routing, saved overrides and mode switching");
})().catch(error => { console.error(error); process.exitCode = 1; });
