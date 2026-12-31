"use strict";
// Memory-only editor events against the production popover. No files, models or cleanup.
const assert = require("node:assert/strict");
const { loadReading } = require("./reading-test-helpers");
class Element extends EventTarget {
	constructor(tag = "div") { super(); this.tag = tag; this.children = []; this.dataset = {}; this.value = ""; this.disabled = false; }
	createEl(tag, options = {}) { const child = new Element(tag); child.text = options.text || ""; child.attributes = options.attr || {}; child.cls = options.cls; child.parent = this; this.children.push(child); return child; }
	createDiv(options) { return this.createEl("div", options); }
	createSpan(options) { return this.createEl("span", options); }
	empty() { for (const child of this.children) child.parent = undefined; this.children = []; }
	contains(child) { return child === this || this.all().includes(child); }
	focus() {}
	matches(selector) { return selector === ":focus-visible"; }
	setAttribute(name, value) { (this.attributes ||= {})[name] = value; }
	setText(text) { this.text = text; }
	all() { return this.children.flatMap(child => [child, ...child.all()]); }
	fire(type, properties = {}) { const event = new Event(type, { cancelable: true }); Object.assign(event, properties); let current = this; while (current) { current.dispatchEvent(event); current = current.parent; } }
}
class Scope { register(modifiers, key, run) { this.save = run; } }
const { AnnotationPopover } = loadReading("annotations/annotation-popover.ts", { obsidian: { Component: class {}, Scope, Notice: class {}, setIcon() {}, MarkdownRenderer: { async render(_app, text, element) { element.setText(text); } } } });
globalThis.window = { confirm: () => true };
const flush = () => new Promise(resolve => setImmediate(resolve));
function fixture(record = { id: "ann-1", annotationPath: "wiki/annotations/source.md", sourcePath: "source.md", selectedText: "Selected source", manualText: "saved", aiText: "existing AI", aiProvider: "provider", archiveTargets: [] }) {
	const calls = [], waiting = [];
	const save = async (base, draft) => {
		calls.push(structuredClone(draft)); await new Promise(resolve => waiting.push(resolve));
		return { id: "ann-1", sourcePath: "source.md", selectedText: "Selected source", archiveTargets: [], ...base, ...draft, color: draft.color === "none" ? undefined : draft.color };
	};
	const service = { updateAnnotation: save, saveSelectionAnnotation: (_selection, draft) => save(undefined,draft) };
	const scopes = [], app = { keymap: { pushScope(scope) { scopes.push(scope); }, popScope(scope) { scopes.splice(scopes.indexOf(scope), 1); } } };
	const popover = new AnnotationPopover({ app, service, anchorRect: {}, record, selection: { sourcePath: "source.md", selectedText: "Selected source", sourceRevision: {} }, onArchive: async () => {} });
	const element = popover.element = new Element(); popover.closed = false;
	popover.position = () => {};
	const controls = () => {
		const found = element.all(), fields = found.filter(e => e.tag === "textarea");
		return { note: fields[0], ai: fields[1], save: found.find(e => e.text === "保存") };
	};
	const finish = async () => { waiting.splice(0).forEach(resolve => resolve()); await flush(); };
	popover.renderForm();
	return { popover, element, calls, controls, finish, scopes, service };
}
(async () => {
	const f = fixture(), first = f.controls();
	assert.equal(first.note.attributes["aria-label"], "个人批注");
	assert.ok(f.element.all().some(el => el.text === "解释这一段"));
	first.note.value = "current draft"; first.note.fire("input");
	assert.equal(f.scopes[0].save(), false, "host shortcut is consumed");
	first.save.fire("click");
	assert.equal(f.calls.length, 1, "save and shortcut cannot overlap");
	assert.deepEqual(f.calls[0], { manualText: "current draft", mark: "annotation" });
	await f.finish();
	assert.equal(f.scopes.length, 1, "the saved form owns exactly one shortcut");
	assert.equal(f.controls().note.value, "current draft");
	const fresh = fixture(null), initial = fresh.controls();
	const find = text => fresh.element.all().find(el => el.text === text);
	find("解释这一段").fire("click");
	const followup = fresh.element.all().find(el => el.attributes["aria-label"] === "批注提问");
	followup.value = "请解释这句话";
	let onReturn;
	fresh.service.openModelSettings = callback => { onReturn = callback; };
	fresh.service.defaultExplanationProfileId = () => "ready";
	fresh.service.explanationProfiles = () => [{ id: "ready", model: "Model A", name: "Ready", type: "custom" }];
	fresh.service.explanationWeb = () => true;
	assert.ok(find("未选择模型 · 选区与所在段落 · 联网关闭"));
	assert.equal(find("生成解释").disabled, true);
	find("连接并测试模型").onclick();
	assert.equal(fresh.popover.configuring, true);
	onReturn();
	assert.equal(fresh.popover.configuring, false);
	assert.equal(followup.value, "请解释这句话");
	assert.ok(find("Model A · 选区与所在段落 · 联网开启"));
	assert.equal(find("生成解释").disabled, false);
	assert.equal(fresh.calls.length, 0);
	initial.note.value = "personal"; initial.note.fire("input"); initial.save.fire("click");
	assert.equal(fresh.calls[0].mark, "annotation"); assert.equal(fresh.calls[0].excerptListed, false); await fresh.finish();
	const failure = fixture(); failure.service.updateAnnotation = async () => { throw new Error("disk unavailable"); };
	const failed = failure.controls();
	failed.note.value = "keep this draft"; failed.note.fire("input"); failed.save.fire("click"); await flush();
	assert.equal(failed.note.value, "keep this draft"); assert.equal(failed.save.disabled, false);
	assert.equal(failure.element.dataset.dirty, "true");
	const late = fixture(), old = late.controls();
	old.note.value = "written"; old.note.fire("input"); old.save.fire("click"); late.popover.closed = true;
	await late.finish(); assert.equal(late.popover.record.manualText, "saved");
	assert.ok(late.element.all().includes(old.note), "late saves cannot rebuild a closed form");
	console.log("ANNOTATION_EDITOR_LIFECYCLE_TEST_OK");
})().catch(error => { console.error(error); process.exitCode = 1; });
