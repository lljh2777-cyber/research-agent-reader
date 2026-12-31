"use strict";
// Simulated Obsidian controls, no credentials, filesystem storage or model requests.
const assert = require("node:assert/strict");
const { loadReading } = require("./reading-test-helpers");
class Element {
	constructor(tag) {
		this.tag = tag; this.children = []; this.dataset = {}; this.isConnected = true;
		this.classList = { contains: () => false, add() {} };
	}
	appendChild(child) { this.children.push(child); return child; }
	createEl(tag, options = {}) { return this.appendChild(Object.assign(new Element(tag), options)); }
	setAttribute(key, value) { this[key] = value; }
	empty() { this.children = []; }
	find(test) { return test(this) ? this : this.children.map(child => child.find(test)).find(Boolean); }
}
const obsidian = {
	Plugin: class {}, PluginSettingTab: class { constructor(app) { this.app = app; } },
	Modal: class {}, ItemView: class {}, Component: class {}, SuggestModal: class {}, FuzzySuggestModal: class {},
	Notice: class {}, setIcon() {},
};
const mocks = { obsidian, electron: {} };
const { questionStatus } = loadReading("reading/question-status.ts");
const { default: Plugin } = loadReading("plugin.ts", mocks);
const { AgentDashboardSettingTab } = loadReading("settings/settings-tab.ts", mocks);
const { ReadingWorkspaceView } = loadReading("views/reading-workspace.ts", mocks);
const { InlinePaperReading } = loadReading("views/inline-paper-reading.ts", mocks);
const { PaperLibraryView } = loadReading("views/paper-library.ts", mocks);
global.document = { createElement: tag => new Element(tag) };

async function run() {
	assert.equal(questionStatus("Alpha", "本文", true), "Alpha · 本文 · 联网开启");
	assert.equal(questionStatus("", "选区", false), "未选择模型 · 选区 · 联网关闭");
	assert.equal(questionStatus("Beta", "选定文献", "联网不可用"), "Beta · 选定文献 · 联网不可用");
	const tabs = [], visits = [];
	const plugin = Object.assign(Object.create(Plugin.prototype), {
		app: { setting: { open() {}, openTabById: id => tabs.push(id) } }, lifecycleState: {},
		manifest: { id: "reader" }, settings: { providerProfiles: [], activeProviderId: "", annotationBackendId: "auto" },
	});
	const settings = plugin.readerSettingsTab = new AgentDashboardSettingTab(plugin.app, plugin);
	settings.navigateSettings = (...args) => visits.push(args);
	let callbacks = 0;
	plugin.openModelSettings("topic", () => callbacks++);
	assert.deepEqual(tabs, ["reader"]);
	assert.deepEqual(visits.pop(), ["direct-api", "模型连接"]);
	settings.hide(); settings.hide(); assert.equal(callbacks, 1);

	const session = { id: "paper", backend: "", model: "", source: { kind: "article" }, ui: { drafts: {}, mode: "split" },
		nodes: [{ id: "n", title: "方法" }], mainIds: ["n"], branches: [] };
	const view = Object.assign(Object.create(ReadingWorkspaceView.prototype), {
		plugin, contentEl: new Element("main"), sessionId: session.id, localDrafts: new Map(), draftTimers: new Map(),
		service: { repository: { sessions: new Map([[session.id, session]]), get: () => session } },
		render() { this.contentEl.empty(); this.renderComposer(this.contentEl, "main"); },
		updateUI(change) { change(session.ui); },
	});
	const find = test => view.contentEl.find(test);
	view.render();
	const input = find(el => el.tag === "textarea");
	input.value = "尚未发送的问题"; input.oninput();
	view.draftTimers.forEach(timer => clearTimeout(timer));
	assert.equal(find(el => el["aria-label"] === "发送").disabled, true);
	find(el => el.textContent === "连接并测试模型").onclick();
	plugin.settings.providerProfiles = [{ id: "a", name: "Model A", model: "Alpha", baseUrl: "mock", lastTest: { ok: true } }];
	plugin.directProfileSupportsWebSearch = () => true;
	plugin.settings.activeProviderId = "a";
	settings.hide();
	assert.equal(find(el => el.tag === "textarea").value, input.value);
	assert.equal(find(el => el["aria-label"] === "发送").disabled, false);
	const status = find(el => el.className === "rar-question-status");
	assert.equal(status.textContent, "Model A · Alpha · 本文与当前讨论 · 联网关闭");
	const web = find(el => el.type === "checkbox"); web.checked = true; web.onchange();
	assert.equal(status.textContent, "Model A · Alpha · 本文与当前讨论 · 联网开启");
	const expected = view.sessionModel(session).key;
	const original = plugin.settings.providerProfiles[0];
	plugin.settings.providerProfiles.push({ ...original, id: "b" });
	plugin.settings.activeProviderId = "b";
	await assert.rejects(view.advanceMain(session.id, expected), /模型与预览不符/);
	assert.equal(find(el => el.tag === "textarea").value, input.value);
	plugin.settings.activeProviderId = "a"; original.baseUrl = "other";
	await assert.rejects(view.advanceMain(session.id, expected), /模型与预览不符/);
	view.render();
	let pending;
	view.handle = operation => { pending = operation; };
	original.baseUrl = "changed";
	find(el => el["aria-label"] === "发送").onclick();
	await assert.rejects(pending, /确认阅读模型/);
	assert.equal(find(el => el.tag === "textarea").value, input.value);
	plugin.directProfileSupportsWebSearch = () => false;
	view.render();
	assert.match(find(el => el.className === "rar-question-status").textContent, /联网不可用/);
	find(el => el["aria-label"] === "发送").onclick();
	await assert.rejects(pending, /联网补充不可用/);
	plugin.openModelSettings("annotations");
	assert.deepEqual(visits.pop(), ["direct-api", "测试连接"]);
	settings.hide();

	const pane = Object.assign(Object.create(InlinePaperReading.prototype), {
		reader: { options: { document: { files: { en: { revision: { digest: "v" } } } } } },
		key: "Paper.md", workspace: { repository: { sessions: new Map() }, open: () => assert.fail("unexpected model call") },
		models: { profiles: () => plugin.getVerifiedProviderProfiles(), resolve: id => plugin.paperProfileId(id) },
	});
	await assert.rejects(pane.openGuide("changed"), /模型/);
	const library = Object.assign(Object.create(PaperLibraryView.prototype), { readingEditor: {}, primaryEditor: {}, query: "old", renderShell() {}, saveView() {} });
	library.revealAttention(); assert.equal(library.filter, "attention"); assert.equal(library.query, "");
	library.readingEditor.active = true; library.query = "editing";
	assert.throws(() => library.revealAttention(), /文献操作/); assert.equal(library.query, "editing");
	console.log("QUESTION_STATUS_OK");
}
run().catch(error => { console.error(error); process.exitCode = 1; });
