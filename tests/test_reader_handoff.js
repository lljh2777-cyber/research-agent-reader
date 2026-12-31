"use strict";
const assert = require("node:assert/strict");
const { loadReading } = require("./reading-test-helpers");

class Base {}
class File { constructor(path) { this.path = path; this.extension = path.split(".").pop(); } }
class MarkdownView {}
class MineruReaderView {}
class ReadingWorkspaceView {}
const obsidian = {
	Plugin: Base, PluginSettingTab: Base, Component: Base, ItemView: Base, MarkdownView, Modal: Base, TFile: File, normalizePath: path => path,
};
const { normalizeManualSplit, applySplitDigests, bilingualEntryState } = loadReading("reader/manual-split.ts");
const split = loadReading("views/manual-split-reader.ts", { obsidian });
const { InlinePaperReading } = loadReading("views/inline-paper-reading.ts", { obsidian });
const [pdf, md, other, zh] = ["a.pdf", "a.md", "b.md", "zh.md"].map(path => new File(path));
const Plugin = loadReading("plugin.ts", {
	obsidian, electron: {}, "./views/manual-split-reader": split, "./views/mineru-reader": { MineruReaderView },
	"./views/reading-workspace": { ReadingWorkspaceView },
	"./views/reading-mode-picker": {
		chooseReadingFile: async (_, extension) => extension === "pdf" ? pdf : md,
		chooseBilingualReadingFile: async () => ({ file: md, currentLanguage: "zh-CN" }),
	},
}).default;

function setup() {
	const plugin = new Plugin(), leaves = [], opened = [];
	const workspace = {
		getActiveFile: () => null, getLeavesOfType: () => leaves, getActiveViewOfType: () => workspace.activeLeaf?.view,
		revealLeaf: async leaf => { workspace.activeLeaf = leaf; },
		getLeaf() {
			const leaf = {
				view: {}, getViewState: () => ({ state: leaf.view.getState?.() || {} }),
				loadIfDeferred: async () => {},
				openFile: async (file, options) => { opened.push([file.path, options.eState]); },
				setViewState: async ({ state }) => {
					leaf.view = Object.assign(new MineruReaderView(), { leaf, getState: () => state, setArticlePath: path => { state.articlePath = path; } });
				},
			};
			leaves.push(leaf); return leaf;
		},
	};
	plugin.app = { workspace, vault: { getAbstractFileByPath: path => [pdf, md, other, zh].find(file => file.path === path) } };
	plugin.settings = { paperReadingPlaces: { [pdf.path]: { page: 1 }, [other.path]: { line: 92 } } };
	plugin.scheduleSettingsSave = async () => {};
	plugin.openManualSplit = async (state, leaf) => {
		const reader = leaf.view = new split.ManualSplitReaderView(leaf, plugin);
		reader.state = normalizeManualSplit(state);
		reader.restoring = false;
		return reader;
	};
	return { plugin, workspace, leaves, opened };
}

async function pdfHandoff() {
	const { plugin, workspace, opened } = setup();
	const leaf = workspace.getLeaf();
	leaf.view = { getViewType: () => "pdf", file: pdf, viewer: { child: { pdfViewer: { pdfViewer: { currentPageNumber: 2 } } } } };
	await plugin.startSplitReading(pdf, "md-pdf", leaf);
	const digests = { left: "a".repeat(64), right: "b".repeat(64) };
	applySplitDigests(leaf.view.state, digests);
	assert.equal(leaf.view.state.pdfPage, 2, "start from the visible page");
	plugin.rememberPaperSplit({ ...leaf.view.state, pdfPage: 8 });
	assert.equal(plugin.settings.paperReadingPlaces[pdf.path].page, 8);
	applySplitDigests(leaf.view.state, { ...digests, left: "c".repeat(64) });
	assert.equal(leaf.view.state.pdfPage, 2, "changing the companion Markdown keeps the PDF page");
	applySplitDigests(leaf.view.state, { ...digests, right: "d".repeat(64) });
	assert.equal(leaf.view.state.pdfPage, 1, "a different PDF revision invalidates that page");
	leaf.view.pdf = { page: 17, progress: 0.1, zoom: 1 };
	await plugin.openSplitSource(pdf.path, leaf);
	assert.deepEqual(opened[0], [pdf.path, { subpath: "#page=17" }]);
	const restarted = setup();
	restarted.plugin.settings = JSON.parse(JSON.stringify(plugin.settings));
	await restarted.plugin.openSavedPaperFile(pdf.path);
	assert.deepEqual(restarted.opened[0], opened[0]);
	assert.deepEqual(restarted.plugin.settings.paperReadingPlaces[other.path], { line: 92 });
	await restarted.plugin.startSplitReading(pdf, "md-pdf", restarted.workspace.getLeaf());
	assert.equal(restarted.leaves.at(-1).view.state.pdfPage, 17);
	const legacy = setup();
	legacy.plugin.settings.paperReadingPlaces[pdf.path] = { page: 2, split: { ...leaf.view.state, pdfPage: 17 } };
	await legacy.plugin.openSplitSource(pdf.path, legacy.workspace.getLeaf());
	assert.deepEqual(legacy.opened[0], opened[0], "prefer the saved split when a legacy single page is stale");
	const visible = setup(), existing = visible.workspace.getLeaf();
	existing.view = { getViewType: () => "pdf", getState: () => ({ file: pdf.path }), file: pdf,
		viewer: { child: { pdfViewer: { pdfViewer: { currentPageNumber: 17 } } } } };
	await visible.plugin.openSavedPaperFile(pdf.path);
	assert.equal(visible.opened.length, 0, "reuse a visible PDF without opening another tab");
	const afterReuse = setup();
	afterReuse.plugin.settings = JSON.parse(JSON.stringify(visible.plugin.settings));
	await afterReuse.plugin.openSavedPaperFile(pdf.path);
	assert.deepEqual(afterReuse.opened[0], opened[0], "reusing a visible PDF must persist its current page");
}

async function markdownHandoff() {
	const { plugin, workspace, opened } = setup(), leaf = workspace.getLeaf();
	leaf.view = Object.assign(new MarkdownView(), { file: md, currentMode: { getScroll: () => 5.3 } });
	await plugin.startSplitReading(md, "md-pdf", leaf);
	const reader = leaf.view;
	const sections = [0, 4, 10].map(line => ({ type: "paragraph", position: { start: { line } } }));
	reader.app = { metadataCache: { getFileCache: () => ({ sections }) } };
	const elements = [-320, -180, -2].map(top => ({ closest: () => null, getBoundingClientRect: () => ({ top }) }));
	reader.indexParagraphs({ querySelectorAll: () => elements }, md, reader.state);
	assert.deepEqual(reader.state.paragraph, { index: 1, inset: 0 });
	reader.markdown = { isConnected: true, scrollTop: 320, scrollHeight: 900, clientHeight: 300, getBoundingClientRect: () => ({ top: 0 }) };
	reader.pdf = { page: 7, progress: 0, zoom: 1 };
	await plugin.openSplitSource(md.path, leaf);
	assert.deepEqual(opened[0], [md.path, { line: 10 }]);
	assert.deepEqual(plugin.settings.paperReadingPlaces[pdf.path], { page: 1 });
	assert.equal(plugin.settings.paperReadingPlaces[md.path].page, undefined);
}

async function bilingualHandoff() {
	const { plugin, workspace, opened } = setup(), leaf = workspace.getLeaf();
	leaf.view = Object.assign(new MarkdownView(), { file: zh, currentMode: { getScroll: () => 7 } });
	await plugin.startSplitReading(zh, "bilingual", leaf);
	const reader = leaf.view;
	const blocks = [0, 5, 12].map((lineStart, index) => ({ id: "b-" + index, lineStart }));
	const doc = { syncAvailable: false, files: { en: { blocks, digest: "en" }, "zh-CN": { blocks, digest: "zh" } } };
	const snapshot = bilingualEntryState(reader.state, doc);
	assert.equal(snapshot.active, "zh-CN");
	assert.equal(snapshot.positions["zh-CN"].blockId, "b-1");
	snapshot.positions["zh-CN"].blockId = "b-2";
	reader.bilingual = { snapshot: () => snapshot, options: { document: doc } };
	await plugin.openSplitSource(zh.path, leaf);
	assert.deepEqual(opened[0], [zh.path, { line: 12 }]);
}

async function history() {
	const { plugin, workspace } = setup(), leaf = workspace.getLeaf();
	const opened = [], revealed = [];
	const make = id => ({ id, ui: { selectedId: id + "-node" }, nodes: [{ id: id + "-node" }], branches: [], mainIds: [id + "-node"], source: { kind: "article", path: md.path } });
	const sessions = new Map(["first", "second"].map(id => [id, make(id)]));
	for (const [id, session] of sessions) {
		session.updatedAt = id === "first" ? "2026-01-01" : "2026-01-02";
		session.source.fingerprint = "current";
	}
	plugin.getReadingWorkspace = () => ({ ready: async () => {}, repository: { get: id => sessions.get(id), sessions } });
	let bodies = 0;
	plugin.openPaperBody = async () => { bodies++; workspace.activeLeaf = leaf; return true; };
	const pane = Object.assign(Object.create(InlinePaperReading.prototype), {
		key: md.path, workspace: plugin.getReadingWorkspace(),
		reader: { options: { outlineLeaf: leaf, document: { files: { en: { path: md.path, revision: { digest: "current" } } } } } },
		reveal(id, node) { if (this.session?.id !== id) return false; revealed.push([id, node]); return true; },
	});
	plugin.inlineReaders.set(pane, Promise.resolve());
	plugin.activateReadingWorkspace = async ({ sessionId }) => {
		leaf.view = Object.assign(new ReadingWorkspaceView(), { getState: () => ({ sessionId }), revealLearningNode: node => opened.push([sessionId, node]) });
	};
	const resume = sessionId => plugin.activateLearningSpace({ kind: "document", reading: { sessionId } });
	await resume("second");
	assert.deepEqual(revealed, [["second", "second-node"]]);
	await resume("first");
	assert.deepEqual(opened, [["first", "first-node"]]);
	assert.equal(bodies, 1, "a different session for the visible paper does not need another tab for its body");
	pane.doc.files.en.revision.digest = "new-revision";
	await resume("second");
	assert.deepEqual(opened[1], ["second", "second-node"], "a changed source opens its historical snapshot");
	workspace.activeLeaf = undefined;
	plugin.openPaperBody = async () => { throw new Error("original revision unavailable"); };
	await resume("first");
	assert.deepEqual(opened[2], ["first", "first-node"]);
}

async function multipleReaders() {
	const { plugin, leaves, workspace } = setup();
	plugin.isReaderDocumentFile = file => file instanceof File;
	await Promise.all([plugin.activateMineruReaderView(md.path), plugin.activateMineruReaderView(other.path)]);
	assert.deepEqual(leaves.map(leaf => leaf.getViewState().state.articlePath), [md.path, other.path]);
	await plugin.activateMineruReaderView(md.path, leaves[1]);
	assert.equal(workspace.activeLeaf, leaves[0]);
	assert.equal(leaves.length, 2);
	const pages = [];
	leaves.forEach((leaf, index) => { leaf.view.revealReadingPage = page => pages.push([index, page]); });
	await plugin.openReadingEvidence(other.path, 4);
	assert.deepEqual(pages, [[1, 4]]);
	await plugin.activateMineruReaderView(zh.path, leaves[0]);
	assert.deepEqual(leaves.map(leaf => leaf.getViewState().state.articlePath), [md.path, other.path, zh.path]);
}

(async () => {
	for (const test of [pdfHandoff, markdownHandoff, bilingualHandoff, history, multipleReaders]) {
		try { await test(); } catch (error) { console.error(test.name, error); process.exitCode = 1; }
	}
	if (!process.exitCode) console.log("reader handoff tests passed");
})();
