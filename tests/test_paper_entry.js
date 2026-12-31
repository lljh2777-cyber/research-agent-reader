"use strict";
const assert = require("node:assert/strict");
const { loadReading } = require("./reading-test-helpers");

class Element {
	constructor(tag, options) {
		this.tag = tag; this.attr = options?.attr; this.textContent = options?.text || "";
		this.value = options?.value || ""; this.children = [];
	}
	empty() { this.children = []; }
	addClass() {}
	setText(text) { this.textContent = text; }
	createEl(tag, options) { const child = new Element(tag, options); this.children.push(child); return child; }
	createDiv(options) { return this.createEl("div", options); }
	addEventListener(type, fn) { this["on" + type] = fn; }
	all() { return [this, ...this.children.flatMap(el => el.all())]; }
}
let current;
class Modal {
	constructor(app) { this.app = app; this.contentEl = new Element(); this.titleEl = new Element(); }
	open() { current = this; this.onOpen(); }
	close() { this.onClose(); }
}
class File {
	constructor(path) { this.path = path; this.name = path.split("/").pop(); this.extension = path.split(".").pop(); }
}
class Base {}
const notices = [];
const obsidian = {
	Plugin: Base, PluginSettingTab: Base, ItemView: Base, Component: Base, MarkdownView: Base, Modal, TFile: File,
	normalizePath: path => path, Notice: class { constructor(message) { notices.push(message); } },
};
const Plugin = loadReading("plugin.ts", { obsidian, electron: {} }).default;

async function intake() {
	const plugin = new Plugin(), commands = new Map(), calls = [];
	plugin.app = {};
	plugin.addCommand = command => commands.set(command.id, command);
	plugin.registerPaperIntakeCommands();
	assert.deepEqual([...commands.keys()], ["add-paper", "add-paper-metadata", "add-local-pdf", "open-fulltext-acquisition"]);
	assert.equal(commands.get("add-paper").name, "添加文献");
	plugin.getMetadataIntake = () => ({ prepare: async raw => { calls.push(raw); throw Error("offline"); } });
	plugin.getLocalPdfIntake = () => ({ history: async () => [] });
	plugin.getActiveVaultRoot = () => "memory";
	commands.get("add-paper").callback();
	const view = current;
	const type = text => { view.input.value = text; view.input.oninput(); };
	assert.equal(view.query.disabled, true);
	for (const value of ["PMID:1234", "PMC123", "https://www.nature.com/articles/abc.pdf", "10.1234/test"]) {
		type(value);
		assert.equal(view.query.textContent, "查询书目信息"); assert.equal(view.query.disabled, false);
	}
	assert.deepEqual(calls, []);
	await view.continueIntake();
	assert.deepEqual(calls, ["10.1234/test"]); assert.equal(view.status.textContent, "offline");
	for (const bad of ["10.1234/", "https://example.org/x.pdf", "relative.pdf", "D:\\file.docx", "PMID:oops"]) {
		type(bad); assert.equal(view.query.disabled, true, bad); await view.continueIntake();
	}
	type("An unverified title");
	assert.equal(view.query.textContent, "按标题手工登记");
	view.input.onkeydown({ key: "Enter", isComposing: true });
	assert.equal(view.manualMode, false);
	await view.continueIntake();
	const field = name => view.result.all().find(el => el.attr?.["aria-label"]?.startsWith(name)).value;
	assert.equal(field("文献标题"), "An unverified title"); assert.equal(field("待核对标识"), "");
	view.result.all().find(el => el.attr?.["data-intake-action"] === "back").onclick();
	assert.equal(view.input.value, "An unverified title");
	type('"D:\\Papers\\review A.PDF"');
	assert.equal(view.query.textContent, "核对本地 PDF"); await view.continueIntake();
	assert.equal(current.file.value, "D:\\Papers\\review A.PDF");
	assert.equal(current.identifier.value, ""); assert.equal(current.query.disabled, true);
	assert.deepEqual(calls, ["10.1234/test"]); current.close();
	commands.get("add-paper-metadata").callback();
	current.input.value = "title"; current.input.oninput(); assert.equal(current.query.disabled, true);
	assert.ok(!current.localStart); current.close();
	const shortcuts = [];
	plugin.openLocalPdfIntake = () => shortcuts.push("pdf");
	plugin.openFulltextAcquisition = () => shortcuts.push("fulltext");
	commands.get("add-local-pdf").callback(); commands.get("open-fulltext-acquisition").callback();
	assert.deepEqual(shortcuts, ["pdf", "fulltext"]);
}

function reading() {
	const plugin = new Plugin(), opened = [];
	const [md, zh, pdf, annotation] = ["paper.md", "paper.zh-CN.md", "source.pdf", "paper.md.annotations.md"].map(name => new File("Study/" + name));
	const files = [md, zh, pdf, annotation];
	for (const file of files) file.parent = { children: files };
	const vault = { getAbstractFileByPath: path => files.find(file => file.path === path) };
	plugin.app = { vault };
	plugin.startSplitReading = async (file, choice) => opened.push([file.path, choice]);
	plugin.chooseSplitReading(md.path);
	const labels = current.contentEl.all().map(el => el.textContent).join("\n");
	assert.match(labels, /默认单栏/); assert.match(labels, /英文原文.*paper\.md/);
	assert.match(labels, /中文译文.*paper\.zh-CN\.md/); assert.match(labels, /PDF.*source\.pdf/);
	assert.doesNotMatch(labels, /annotations|选择阅读方式后/);
	const find = mode => current.contentEl.all().find(el => el.attr?.["data-reader-choice"] === mode);
	assert.match(find("bilingual").textContent, /另选 Markdown/);
	assert.match(find("figures").textContent, /直接打开/);
	find("figures").onclick(); assert.deepEqual(opened, [[md.path, "figures"]]);
	files.unshift(...Array.from({ length: 6 }, (_, i) => new File("Study/other-" + i + ".pdf")));
	plugin.chooseSplitReading(md.path);
	assert.ok(current.contentEl.all().some(el => el.textContent.includes(zh.name)));
	current.close();
	plugin.chooseSplitReading(pdf.path);
	assert.ok(!find("bilingual") && !find("figures")); assert.match(find("md-pdf").textContent, /另选 Markdown/);
	assert.ok(!current.contentEl.all().some(el => el.textContent.includes("other-")));
	assert.deepEqual(notices, []);
	pdf.path = "moved.pdf"; find("md-pdf").onclick();
	assert.equal(opened.length, 1); assert.match(notices[0], /移动/);
}
(async () => {
	await intake(); reading();
	console.log("PAPER_ENTRY_OK: commands, identifier / PDF / title routing, explicit confirmation and reading choices");
})().catch(error => { console.error(error); process.exitCode = 1; });
