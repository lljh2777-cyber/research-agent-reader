"use strict";
// Memory-only Stage 4 tests: streaming Markdown, non-blocking browsing, continuation, images, web separation, CLI & reasoning persistence.
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const { loadReading } = require("./reading-test-helpers");

const { TopicSessionStore } = loadReading("topic-learning/store.ts");
const { TopicLearningService } = loadReading("topic-learning/service.ts");
const { TopicStudyStore } = loadReading("topic-learning/study-store.ts");
const { TopicStudyService } = loadReading("topic-learning/study-service.ts");
const { continuationIssue, parseEvidence } = loadReading("topic-learning/materials.ts");
const { parseStreamingTopicTeaching, parseTopicTeaching, topicTeachingRequest, citationUsage, topicAnswerWeb } = loadReading("topic-learning/teaching.ts");
const { topicExportContent } = loadReading("topic-learning/export.ts");
const { topicAnswerSnapshot } = loadReading("learning/answer-snapshot.ts");
let lastSpawnArgs = null, spawnPlanMode = false;
const { CODEX_DEFAULT_MODEL_LABEL, DirectReadingBackend, CodexReadingBackend, readingCodexArgs } = loadReading("reading/backend.ts", {
	"node:fs/promises": { mkdir: async () => {}, writeFile: async () => {} },
	"node:child_process": {
		spawn: (_file, args) => {
			lastSpawnArgs = [...args];
			const child = new EventEmitter();
			child.stdout = new PassThrough();
			child.stderr = new PassThrough();
			child.stdin = new PassThrough();
			child.kill = () => {};
			child.stdin.on("finish", () => {
				if (spawnPlanMode) {
					const planJson = JSON.stringify({
						version: 1,
						modules: [
							{ id: "unit-1", title: "基础概念", question: "核心问题是什么？", objective: "建立基本概念", prerequisites: [] },
							{ id: "unit-2", title: "深入分析", question: "如何应用与验证？", objective: "掌握验证边界", prerequisites: ["unit-1"] },
						],
					});
					child.stdout.write(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: planJson } }) + "\n");
				} else {
					child.stdout.write(JSON.stringify({ type: "item.updated", item: { type: "agent_message", text: "# 流式标题\n\n第一句" } }) + "\n");
					child.stdout.write(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "# 流式标题\n\n第一句，第二句。" } }) + "\n");
				}
				child.stdout.write(JSON.stringify({ type: "turn.completed", usage: { input_tokens: 15, output_tokens: 9 } }) + "\n");
				child.emit("close", 0);
			});
			return child;
		},
	},
});
const { OpenAIProvider } = loadReading("providers/adapters.ts");
const { OutputLimitError } = loadReading("providers/shared.ts");
const { DashboardPersistence } = loadReading("runtime/persistence.ts");

function memoryStorage() {
	const files = new Map(), dirs = new Set();
	return {
		files,
		async read(path) { return files.get(path) ?? null; },
		async mkdir(path) { dirs.add(path); },
		async create(path, bytes) { assert(!files.has(path)); files.set(path, Buffer.from(bytes)); },
		async list(path) {
			const prefix = path + "/";
			return [...dirs, ...files.keys()].filter(k => k.startsWith(prefix) && !k.slice(prefix.length).includes("/"))
				.map(k => ({ name: k.slice(prefix.length), directory: dirs.has(k) }));
		},
	};
}

class MockElement {
	constructor(doc, tag, opts = {}) {
		this.doc = doc; this.tag = tag;
		this.classes = new Set((typeof opts === "string" ? opts : opts.cls || "").split(" ").filter(Boolean));
		this.children = []; this.dataset = {}; this.style = { setProperty() {} };
		this.attrs = {}; this.events = {}; this.text = opts.text ?? "";
		this.offsetWidth = this.clientWidth = 800; this.clientHeight = 500; this.offsetHeight = 80;
		this.scrollTop = this.scrollLeft = 0;
		for (const [k, v] of Object.entries(opts.attr ?? {})) this.setAttribute(k, v);
	}
	setAttribute(k, v) { this.attrs[k] = v; }
	addClass(n) { this.classes.add(n); }
	appendChild(c) { this.children.push(c); c.parentElement = this; return c; }
	createEl(tag, opts) { return this.appendChild(new MockElement(this.doc, tag, opts)); }
	createDiv(opts) { return this.createEl("div", opts); }
	createSpan(opts) { return this.createEl("span", opts); }
	empty() { this.children.length = 0; }
	setText(t) { this.text = t; this.children.length = 0; }
	get textContent() { return this.text + this.children.map(c => c.textContent).join(""); }
	get tree() { return [this, ...this.children.flatMap(c => c.tree)]; }
	contains(node) { return this.tree.includes(node); }
	byClass(n) { return this.tree.find(el => el.classes.has(n)); }
	action(n) { return this.tree.find(el => el.attrs["data-study-action"] === n); }
	querySelector(sel) {
		const mNode = sel.match(/^\[data-study-node="(.+?)"\]$/);
		if (mNode) return this.tree.find(el => el.dataset.studyNode === mNode[1]) || null;
		const mAns = sel.match(/^\[data-answer-node="(.+?)"\]$/);
		if (mAns) return this.tree.find(el => el.dataset.answerNode === mAns[1]) || null;
		const mBadge = sel.match(/^\[data-badge="(.+?)"\]$/);
		if (mBadge) return this.tree.find(el => el.dataset.badge === mBadge[1]) || null;
		const mCls = sel.match(/^\.([a-z0-9-]+)$/i);
		if (mCls) return this.byClass(mCls[1]) || null;
		if (sel === '[data-study-action="map-select"]') return this.action("map-select") || null;
		return null;
	}
	closest() { return null; }
	getBoundingClientRect() { return { left: 0, top: 0, width: 800 }; }
	addEventListener(type, fn) { this.events[type] = fn; }
	click() { if (!this.disabled) return this.onclick?.(); }
	focus() { this.doc.activeElement = this; }
	scrollIntoView() {}
}
class Component {
	load() { this.cleanup = []; }
	register(fn) { this.cleanup.push(fn); }
	registerDomEvent() {}
	unload() { (this.cleanup || []).forEach(fn => fn()); }
}
const obsidian = {
	ItemView: class {}, Modal: class {}, Component, setIcon() {},
	MarkdownRenderer: { async render(_app, text, el) { el.createEl("p", { text }); } },
};
const { TopicStudyPanel, topicModelControl } = loadReading("views/topic-study.ts", { obsidian });

const defer = () => { let resolve; return { promise: new Promise(r => resolve = r), resolve }; };

async function testStreamingAndNonBlocking() {
	const storage = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(storage));
	const citation = { source: "papers/A.pdf", title: "Paper A", kind: "论文原文", digest: "a".repeat(64), at: 0, page: 5, text: "Attention scales quadratically." };
	const selected = { mode: "selected", papers: ["file:papers/A.pdf"] };
	const created = await topics.createMap("理解注意力复杂度", selected);
	const store = new TopicStudyStore(storage);
	const service = new TopicStudyService(store, topics, async () => [citation]);
	const id = created.session.id, route = await service.start(id, created.digest);

	// 1. Live Markdown streaming -> citation formatting + partial JSON preview parser.
	assert.deepEqual(parseStreamingTopicTeaching('{"title":"测试","content":"分段\\u4e2'), { title: "测试", content: "分段" });
	assert.deepEqual(parseTopicTeaching("# 短标题\n\n结论 [1]。", { materials: selected, citations: [citation] }, "回退"), { title: "短标题", content: "结论 [1]（第 5 页）。" });
	assert.throws(() => parseTopicTeaching("{bad json"), /有效 JSON/);

	const doc = { createElementNS: (_, tag) => new MockElement(doc, tag), getSelection: () => null };
	const root = new MockElement(doc, "div");
	let releaseStep1 = defer(), releaseStep2 = defer(), step = 0, deltaTrigger;
	const host = {
		getTopicLayout: () => "side",
		getTopicStudy: () => service,
		getTopicModels: () => [{ id: "m1", name: "GPT", model: "gpt-6.2-sol", vision: true, webSearch: true, reasoningEfforts: ["low", "high"] }],
		getTopicDefaultProfileId: () => "m1",
		getTopicReasoningEffort: () => "high",
		setTopicReasoningEffort: async () => {},
		createTopicBackend: () => ({
			name: "GPT", model: "gpt-6.2-sol", images: true, topicStreaming: true,
			async complete(req) {
				step++;
				assert.equal(req.schema, undefined);
				assert.equal(req.rejectTruncated, true);
				assert.match(req.system, /Markdown/);
				if (step === 1) {
					req.onDelta("# 注意力复杂度\n\n二次方复杂度");
					await releaseStep1.promise;
					req.onDelta(" [1]。");
					return "# 注意力复杂度\n\n二次方复杂度 [1]。";
				}
				deltaTrigger = req.onDelta;
				req.onDelta("# 支线追问标题\n\n第一部分");
				await releaseStep2.promise;
				return "# 支线追问标题\n\n第一部分完整收尾 [1]。";
			},
		}),
	};
	const panel = new TopicStudyPanel({ workspace: { requestSaveLayout() {} } }, root, host, { source: () => ({}) });
	const c = panel.controller;
	await panel.open(id, route, selected);
	const gen1 = panel.generate({ kind: "next" });
	await new Promise(r => setImmediate(r));
	// Node 1 is already mounted live on the map while still streaming!
	const liveId1 = c.live.node.id;
	const card1 = root.querySelector(`[data-study-node="${liveId1}"]`);
	assert(card1);
	assert.equal(card1.dataset.livePhase, "streaming");
	assert.match(root.querySelector(`[data-answer-node="${liveId1}"]`).textContent, /二次方复杂度/);
	releaseStep1.resolve();
	await gen1;
	assert.equal(c.study.nodes[0].status, "done");
	assert.match(c.study.nodes[0].content, /\[1\]（第 5 页）/);

	// 2. While node 2 is streaming, user can freely switch back to node 1 without being locked or yanked.
	const gen2 = panel.generate({ kind: "ask", parentId: c.study.nodes[0].id, question: "能降到线性吗？", newBranch: false });
	await new Promise(r => setImmediate(r));
	assert.equal(c.generating, true);
	assert.equal(c.locked, false);
	const liveId2 = c.live.node.id;
	assert.equal(c.ui.selectedId, liveId2);
	root.querySelector(`[data-study-node="${c.study.nodes[0].id}"]`).action("map-select").click();
	assert.equal(c.ui.selectedId, c.study.nodes[0].id);
	// Streaming deltas arrive for node 2 while user reads node 1.
	deltaTrigger("增量片段");
	assert.equal(c.ui.selectedId, c.study.nodes[0].id);
	assert(root.querySelector(`[data-answer-node="${c.study.nodes[0].id}"]`));
	// Switching view tabs (hide) does not abort background generation.
	panel.hide();
	releaseStep2.resolve();
	await gen2;
	assert.equal(c.study.nodes.length, 2);
	assert.equal(c.study.nodes[1].status, "done");
	assert.equal(c.ui.selectedId, c.study.nodes[0].id);
	panel.dispose();
}

async function testAssessmentDoesNotSubmitDraft() {
	const storage = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(storage));
	const service = new TopicStudyService(new TopicStudyStore(storage), topics);
	const free = { mode: "free", papers: [] };
	const created = await topics.createMap("自测", free);
	const id = created.session.id, route = await service.start(id, created.digest);
	const doc = { createElementNS: (_, tag) => new MockElement(doc, tag), getSelection: () => null };
	const root = new MockElement(doc, "div"), requests = [], options = [];
	const host = {
		getTopicLayout: () => "side", getTopicStudy: () => service,
		getTopicModels: () => [{ id: "m", vision: true, webSearch: true }], getTopicDefaultProfileId: () => "m",
		createTopicBackend: (_, opts) => {
			options.push(opts);
			return { name: "mock", model: "mock", images: true, topicStreaming: true,
				webSearch: () => ({ kind: "native", protocol: "qwen" }),
				async complete(req) {
					requests.push(req);
					if (requests.length === 2) throw Error("mock failure");
					if (requests.length === 4) return new Promise((_, reject) => req.signal.addEventListener("abort", () => reject(req.signal.reason)));
					return "# 单元\n\n讲解";
				} };
		},
	};
	const panel = new TopicStudyPanel({ workspace: { requestSaveLayout() {} } }, root, host,
		{ source: () => ({ passage: { quote: "EXCERPT" } }) });
	await panel.open(id, route, free);
	await panel.generate({ kind: "next" });
	const c = panel.controller, parent = c.study.nodes[0].id;
	const draft = "还未提交的追问", img = { id: "pic", label: "draft.png", dataUrl: "data:image/png;base64,AA==" };
	c.ui.drafts[parent] = draft;
	panel.pendingImages[parent] = [img];
	panel.webDrafts[parent] = true;
	const verify = () => {
		const request = requests.at(-1);
		assert.match(JSON.parse(request.prompt).question, /理解题.*\nEXCERPT/s);
		assert(!request.prompt.includes(draft));
		assert.deepEqual(request.images, []); assert(!request.webSearch); assert(!options.at(-1).requestWeb);
		assert.equal(c.ui.drafts[parent], draft);
		assert.deepEqual(panel.pendingImages[parent], [img]);
		assert.equal(panel.webDrafts[parent], true);
	};
	await root.action("ask-assessment").click();
	assert.equal(c.selected.status, "failed"); verify();
	assert(!root.action("toggle-web")); assert(!root.action("add-image"));
	const bad = {kind:"retry",nodeId:c.selected.id};
	for (const extras of [{images:[img]}, {requestWeb:true}]) {
		await assert.rejects(c.service.generate(id,route,c.study.head,bad,()=>assert.fail("no backend for forbidden quiz input"),undefined,extras),/自测/);
	}
	assert.equal(requests.length,2);
	await root.action("retry").click();
	assert.equal(c.selected.status, "done"); verify();
	assert.equal(c.selected.interaction, "assessment");
	assert.equal(root.action("ask").textContent, "提交作答"); assert(root.action("clarify"));
	c.select(parent);
	const stopped = root.action("ask-assessment").click();
	await new Promise(resolve => setImmediate(resolve));
	c.cancel(); await stopped;
	assert.equal(c.selected.status, "cancelled"); verify();
	c.select(parent);
	await root.action("ask-assessment").click();
	assert.equal(c.selected.status, "done"); verify();
	c.select(parent);
	await root.action("ask").click();
	assert.equal(JSON.parse(requests.at(-1).prompt).question, draft);
	assert.equal(requests.at(-1).images.length, 1); assert.equal(requests.at(-1).webSearch, "qwen");
	assert.equal(c.ui.drafts[parent], undefined);
	assert.equal(panel.pendingImages[parent], undefined);
	assert.equal(panel.webDrafts[parent], undefined);
	panel.dispose();
}

async function testTruncationContinueWebAndImages() {
	const storage = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(storage));
	const citation = { source: "papers/A.md", title: "Paper A", kind: "论文原文", digest: "b".repeat(64), at: 10, text: "Local claim." };
	const created = await topics.createMap("对比网页与原文", { mode: "selected", papers: ["source:papers/A.md"] });
	const store = new TopicStudyStore(storage);
	const service = new TopicStudyService(store, topics, async () => [citation]);
	const id = created.session.id, route = await service.start(id, created.digest);
	const calls = [];
	const tavily = () => ({
		kind: "tavily",
		search: async () => [{ title: "Web Paper", url: "https://example.org/web-1", content: "Web finding." }],
	});
	const backend = (mode) => ({
		name: "Direct", model: "vision-web", images: true, topicStreaming: true, webSearch: tavily,
		async complete(req) {
			calls.push(req);
			if (mode === "truncate") {
				req.onDelta("# 半截标题\n\n已输出的权威前文 [1] [网络 W1]");
				throw new OutputLimitError("模型输出达到上限");
			}
			const parsed = JSON.parse(req.prompt);
			assert.match(parsed.partialDraft, /已输出的权威前文/);
			assert.equal(parsed.webEvidence[0].url, "https://example.org/web-1");
			assert.equal(req.images[0].dataUrl, "data:image/png;base64,AA==");
			return "# 续写完成标题\n\n已输出的权威前文 [1] [网络 W1]，完整补充收尾。";
		},
	});
	let study = await service.get(id, route);
	await service.generate(id, route, study.head, { kind: "next" }, () => backend("truncate"), undefined, {
		images: [{ evidenceId: "img1", dataUrl: "data:image/png;base64,AA==" }],
		imageLabels: ["fig1.png"],
		requestWeb: true,
	});
	study = await service.get(id, route);
	const failed = study.nodes[0];
	assert.equal(failed.status, "failed");
	assert.match(failed.attempts[0].result.response, /已输出的权威前文/);
	const imageReceipts = failed.attempts[0].evidence.images;
	assert.equal(imageReceipts.length, 1);
	assert.equal(imageReceipts[0].label, "fig1.png");
	assert.match(imageReceipts[0].digest, /^[a-f0-9]{64}$/);
	assert.equal(failed.attempts[0].evidence.web.sources[0].url, "https://example.org/web-1");
	// Ensure base64 image data is never persisted inside immutable commits.
	for (const [, buf] of storage.files) assert(!buf.toString().includes("data:image/png"));
	assert.deepEqual(parseEvidence(failed.attempts[0].evidence).images, imageReceipts);
	const legacy = { ...failed.attempts[0].evidence, images: [{ label: "fig1.png" }] };
	assert.deepEqual(parseEvidence(legacy), legacy);
	assert.match(continuationIssue(legacy, legacy.materials, 1, true), /校验/);
	assert.throws(() => parseEvidence({ ...legacy, images: [{ label: "fig1.png", digest: "bad" }] }), /摘要/);

	// Render failed node in TopicStudyPanel -> verify partial preview + continue button + separated web sources.
	const doc = { createElementNS: (_, tag) => new MockElement(doc, tag), getSelection: () => null };
	const root = new MockElement(doc, "div");
	let openedUrl = "";
	const host = {
		getTopicLayout: () => "side",
		getTopicStudy: () => service,
		getTopicModels: () => [{ id: "m1", name: "Direct", model: "vision-web", vision: false, webSearch: true }],
		getTopicDefaultProfileId: () => "m1",
		openExternalTopicUrl: url => { openedUrl = url; },
		createTopicBackend: () => backend("continue"),
	};
	const panel = new TopicStudyPanel({ workspace: { requestSaveLayout() {} } }, root, host, { source: () => ({}) });
	panel.controller.topicId = id; panel.controller.route = route; panel.controller.study = study;
	panel.materials = study.session.materials;
	panel.controller.ui.selectedId = failed.id;
	panel.pendingImages[failed.id] = [{ id: "1", label: "fig1.png", dataUrl: "data:image/png;base64,AA==" }];
	const conv = root.createDiv();
	panel.renderAnswer(conv, failed);
	assert(conv.byClass("rar-study-partial-banner"));
	assert.match(conv.byClass("rar-study-partial-preview").textContent, /已输出的权威前文/);
	assert(conv.action("continue").disabled); // Vision guard disables sending when model vision === false!
	assert(conv.byClass("rar-study-retrieval"));
	const webBox = conv.byClass("rar-study-web-sources");
	assert(webBox);
	assert.match(webBox.textContent, /与库内证据严格区分/);
	webBox.action("web-source").click();
	assert.equal(openedUrl, "https://example.org/web-1");

	// Continue from partial draft cleanly through TopicStudyService.
	await service.generate(id, route, study.head, { kind: "retry", nodeId: failed.id, continueFrom: "# 半截标题\n\n已输出的权威前文 [1] [网络 W1]" }, () => backend("continue"), undefined, {
		images: [{ evidenceId: "img1", dataUrl: "data:image/png;base64,AA==" }],
		imageLabels: ["fig1.png"],
		requestWeb: true,
	});
	const doneStudy = await service.get(id, route);
	assert.equal(doneStudy.nodes[0].status, "done");
	assert.equal(doneStudy.nodes[0].title, "对比网页与原文");
	assert.match(doneStudy.nodes[0].content, /完整补充收尾/);
	panel.dispose();
}

async function testPinnedContinuation() {
	const storage = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(storage));
	const a = { mode: "selected", papers: ["file:A.pdf"] }, b = { mode: "selected", papers: ["file:B.pdf"] };
	const created = await topics.createMap("图中颜色", a);
	const first = { source: "A.pdf", title: "A", kind: "论文原文", digest: "a".repeat(64), at: 0, page: 3, text: "红色" };
	const other = { ...first, source: "B.pdf", title: "B", page: 42, text: "蓝色" };
	const lookups = [], requests = [], options = [];
	let searches = 0;
	const open = () => new TopicStudyService(new TopicStudyStore(storage), topics, async scope => {
		lookups.push(scope);
		return lookups.length === 1 ? [first] : [other];
	});
	let service = open();
	const id = created.session.id, route = await service.start(id, created.digest);
	const img = { id: "p", label: "plot.png", dataUrl: "data:image/png;base64,AA==" };
	const question = "# 图形\n\n图中为红色 [1] [网络 W1]。";
	const host = {
		getTopicLayout: () => "side", getTopicStudy: () => service,
		getTopicModels: () => [{ id: "m", vision: true, webSearch: true }], getTopicDefaultProfileId: () => "m",
		createTopicBackend: (_, opts) => {
			options.push(opts);
			return { name: "mock", model: "mock", images: true, topicStreaming: true,
				webSearch: () => ({ kind: "tavily", search: async () => {
					searches++;
					return [{ title: "web", url: "https://example.org/" + searches, content: "网页" }];
				} }),
				async complete(req) {
					requests.push(req);
					if (requests.length === 1) { req.onDelta(question); throw new OutputLimitError("截断"); }
					return JSON.parse(req.prompt).partialDraft + "完。";
				} };
		},
	};
	const doc = { createElementNS: (_, tag) => new MockElement(doc, tag), getSelection: () => null };
	const root = new MockElement(doc, "div");
	const createPanel = () => new TopicStudyPanel({ workspace: { requestSaveLayout() {} } }, root, host, { source: () => ({}) });
	let panel = createPanel();
	await panel.open(id, route, a);
	await panel.generate({ kind: "next" }, { images: [img], requestWeb: true });
	const failed = panel.controller.selected, original = failed.attempts[0].evidence;
	assert.equal(failed.status, "failed");
	const retry = { kind: "retry", nodeId: failed.id, continueFrom: question };
	const head = panel.controller.study.head;
	const tryContinue = (overrides) => service.generate(id, route, head, retry, () => host.createTopicBackend("m", {}), undefined,
		{ scope: a, images: [img], imageLabels: [img.label], requestWeb: true, ...overrides });
	await assert.rejects(tryContinue({ scope: b }), /资料范围/);
	await assert.rejects(tryContinue({ scope: { mode: "free", papers: [] } }), /资料范围/);
	await assert.rejects(tryContinue({ images: [] }), /附图/);
	await assert.rejects(tryContinue({ images: [{ ...img, dataUrl: "data:image/png;base64,AQ==" }] }), /附图/);
	await assert.rejects(tryContinue({ requestWeb: false }), /联网/);
	await assert.rejects(service.generate(id, route, head, { ...retry, continueFrom: "不是本次草稿" }, () => host.createTopicBackend("m", {})), /草稿/);
	assert.equal((await service.get(id, route)).head, head);
	assert.equal(options.length, 1);
	assert.equal(root.action("continue").disabled, false);
	panel.materials = b; panel.render();
	assert(root.action("continue").disabled); assert.match(root.textContent, /资料范围已变化/);
	assert(!root.action("retry").disabled);
	panel.dispose();

	// A reopened tab retains only receipts, never the data URL.
	service = open(); panel = createPanel(); await panel.open(id, route, a);
	panel.revealNode(failed.id);
	assert(root.action("continue").disabled);
	assert.match(root.textContent, /plot\.png/);
	panel.pendingImages[failed.id] = [img]; panel.webDrafts[failed.id] = true; panel.render();
	assert(!root.action("continue").disabled);
	await root.action("continue").click();
	const result = panel.controller.selected;
	assert.equal(result.status, "done"); assert.match(result.content, /红色 \[1\]（第 3 页）/);
	assert.deepEqual(result.attempts[1].evidence, original);
	assert.deepEqual(lookups, [a]); assert.equal(searches, 1); assert.equal(requests.length, 2);
	assert.equal(requests[1].images[0].dataUrl, img.dataUrl);
	assert(!options[1].requestWeb && !requests[1].webSearch);
	assert.equal(JSON.parse(requests[1].prompt).webEvidence[0].url, "https://example.org/1");
	for (const bytes of storage.files.values()) assert(!bytes.toString().includes(img.dataUrl));
	panel.dispose();

	// Regeneration may change sources. Its live view must not inherit the old citation buttons.
	const next = await topics.createMap("重新提问", a);
	service = new TopicStudyService(new TopicStudyStore(storage), topics, async scope => scope.papers[0] === a.papers[0] ? [first] : [other]);
	const nextId = next.session.id, nextRoute = await service.start(nextId, next.digest);
	const release = defer(), newRequests = [];
	host.createTopicBackend = () => ({
		name: "mock", model: "mock", topicStreaming: true,
		webSearch: () => ({ kind: "native", protocol: "openai" }),
		async complete(req) {
			newRequests.push(req);
			if (newRequests.length === 1) { req.onDelta(question); throw new OutputLimitError("截断"); }
			const answer = "# 新图\n\n蓝色 [1]";
			req.onDelta(answer);
			await release.promise;
			return answer;
		},
	});
	panel = createPanel(); await panel.open(nextId, nextRoute, a);
	await panel.generate({ kind: "next" }, { requestWeb: true });
	assert(root.action("continue").disabled);
	assert.match(root.textContent, /原生联网/);
	assert.match(root.action("citation").textContent, /第 3 页/);
	panel.materials = b; panel.render();
	root.action("toggle-web").click();
	const regen = root.action("retry").click();
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(newRequests[1].webSearch, undefined);
	assert.equal(JSON.parse(newRequests[1].prompt).partialDraft, undefined);
	assert.equal(JSON.parse(newRequests[1].prompt).excerpts[0].text, "蓝色");
	assert.equal(panel.controller.live.citations[0].source, "B.pdf");
	assert.match(root.action("citation").textContent, /第 42 页/);
	assert.doesNotMatch(root.textContent, /第 3 页/);
	release.resolve(); await regen;
	assert.match(panel.controller.selected.content, /蓝色 \[1\]（第 42 页）/);
	assert.deepEqual(panel.controller.selected.attempts.map(attempt => attempt.evidence.citations[0].source), ["A.pdf", "B.pdf"]);
	panel.dispose();
}

async function testRecovery() {
	const { topicPartialDraft } = loadReading("topic-learning/teaching.ts");
	const { summarizeActivity } = loadReading("topic-learning/home-index.ts");
	const storage = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(storage));
	const a = {mode:"selected",papers:["file:A.md"]}, b = {mode:"selected",papers:["file:B.md"]};
	const open = () => new TopicStudyService(new TopicStudyStore(storage),topics,async scope => {
		const source = scope.papers[0].slice(5);
		return [{source,title:source,at:0,text:source,digest:"a".repeat(64),kind:"论文原文"}];
	});
	let service = open();
	const rev = await topics.createMap("资料核对",a), id = rev.session.id, route = await service.start(id,rev.digest);
	const run = async (action,complete,opts) => (await service.generate(id,route,(await service.get(id,route)).head,action,
		()=>({name:"mock",model:"test",complete}),undefined,opts)).study;
	const stop = async req => { req.onDelta("# 来源\n\nA 的结论 [1]"); throw Error("断线"); };
	const first = (await run({kind:"next"},stop,a)).nodes[0], draft = topicPartialDraft(first);
	const retry = {kind:"retry",nodeId:first.id};
	const empty = async () => { throw Error("无输出"); };
	await run({...retry,continueFrom:draft.text,draftRequestId:first.attempts[0].requestId},empty,a);
	await run(retry,empty,b);
	const abort = new AbortController();
	await service.generate(id,route,(await service.get(id,route)).head,retry,()=>({name:"mock",model:"test",complete:async()=>{
		abort.abort(); return new Promise(()=>{});
	}}),abort.signal,b);
	service = open();
	const after = await service.get(id,route), latest = topicPartialDraft(after.nodes[0]);
	assert.equal(latest?.requestId,first.attempts[0].requestId);
	assert.equal(latest.text,draft.text);
	assert.equal(summarizeActivity(after,"").draft,true);
	await assert.rejects(run({...retry,continueFrom:draft.text,draftRequestId:after.nodes[0].attempts[1].requestId},empty,a),/草稿/);
	await assert.rejects(run({...retry,continueFrom:draft.text,draftRequestId:draft.requestId},empty,b),/资料范围/);
	const doc = {createElementNS:(_,tag)=>new MockElement(doc,tag), getSelection:()=>null}, root = new MockElement(doc,"div");
	let calls = 0;
	const host = {getTopicLayout:()=>"side",getTopicStudy:()=>service,getTopicModels:()=>[{id:"m"}],getTopicDefaultProfileId:()=>"m",
		createTopicBackend:()=>({name:"mock",model:"test",complete:async req=>{
			calls++;
			assert.equal(JSON.parse(req.prompt).excerpts[0].text,"A.md");
			assert.equal(JSON.parse(req.prompt).partialDraft,draft.text);
			return "# 已完成\n\n后半段 [1]";
		}})};
	const panel = new TopicStudyPanel({workspace:{requestSaveLayout(){}}},root,host,{source:()=>({})});
	await panel.open(id,route,b); panel.revealNode(first.id);
	assert.match(root.action("citation").textContent,/A.md/);
	assert(root.action("continue").disabled);
	await panel.open(id,route,a); await root.action("continue").click();
	assert.equal(calls,1); assert.equal(panel.controller.selected.status,"done");
	assert.match(root.textContent,/A 的结论/);
	assert.equal(summarizeActivity(panel.controller.study,"").draft,false);

	const other = open(), parentId = first.id;
	const ask = {kind:"ask",parentId,question:"核对结论",newBranch:true};
	const changeMark = async state => {
		const current = await other.get(id,route);
		await other.mark(id,route,current.head,parentId,state);
	};
	host.createTopicBackend = () => ({name:"mock",model:"test",complete:async()=>{
		calls++; await changeMark("revisit"); return "# 未提交\n\n应保留的完整回答 [1]";
	}});
	await panel.generate(ask);
	assert.equal(panel.controller.selected.status,"interrupted");
	assert.match(root.textContent,/应保留的完整回答/);
	assert(root.action("copy-unpublished")); assert(root.action("save-unpublished"));
	let copied;
	doc.defaultView = {navigator:{clipboard:{writeText:async text=>{copied=text;}}}};
	await root.action("copy-unpublished").click();
	assert.equal(copied,"# 未提交\n\n应保留的完整回答 [1]");
	assert(!JSON.stringify(panel.getState()).includes("应保留的完整回答"));
	const conflict = await other.get(id,route);
	assert.equal(conflict.nodes[0].understanding.state,"revisit");
	assert(!JSON.stringify(conflict).includes("应保留的完整回答"));
	await changeMark("question");
	await root.action("save-unpublished").click();
	assert.equal((await other.get(id,route)).nodes.at(-1).status,"interrupted","recheck the displayed head");
	await root.action("save-unpublished").click();
	assert.equal(calls,2);
	const finished = await other.get(id,route);
	assert.equal(finished.nodes[0].understanding.state,"question");
	assert.equal(finished.nodes.at(-1).content,"应保留的完整回答 [1]");
	assert.equal(finished.nodes.at(-1).attempts.length,1);
	assert.equal(finished.nodes.at(-1).attempts[0].evidence.citations[0].source,"A.md");
	assert(!root.action("save-unpublished"));
	host.createTopicBackend = () => ({name:"mock",model:"test",complete:async()=>{
		const current = await other.get(id,route);
		await other.generate(id,route,current.head,{kind:"retry",nodeId:current.nodes.at(-1).id},
			()=>({name:"other",model:"test",complete:async()=>"# 另一份\n\n已提交正文"}));
		return "# 已返回\n\n仅可复制的回答";
	}});
	await panel.generate(ask);
	assert.match(root.textContent,/仅可复制的回答/);
	assert(root.action("copy-unpublished")); assert(!root.action("save-unpublished"));
	assert.equal((await service.get(id,route)).nodes.at(-1).content,"已提交正文");
	panel.dispose();
}

async function testAnswerSources() {
	const storage = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(storage));
	const selected = { mode: "selected", papers: Array.from({length: 20}, (_, i) => "file:Paper" + i + ".md") };
	const hits = selected.papers.slice(0,16).map(source => ({ source, title: source, kind: "论文原文", digest: "a".repeat(64), at: 0, text: "https://example.org/local" }));
	Object.assign(hits[3], {section:"Results", page:19, text:"https://example.org/local\nA was faster."});
	const service = new TopicStudyService(new TopicStudyStore(storage), topics, async (scope, q, signal, query, report) => {
		report(scope.papers.map((id,i) => ({id, title: id.slice(5), numbers: i < 16 ? [i+1] : [], status: i < 16 ? "included" : "limit"})),
			{files:22,pdfReads:0,pdfBytes:0,excludedExcerpts:{changed:1,unverified:2}});
		return hits;
	});
	const created = await topics.createMap("逐篇比较", selected);
	const id = created.session.id, route = await service.start(id, created.digest);
	const native = () => ({name:"mock", model:"mock", topicStreaming:true, webSearch:()=>({kind:"native", protocol:"openai"}),
		complete: async req => {
			assert.match(req.system, /覆盖 16 篇/);
			return "# 来源\n\nhttps://example.org/local";
		}});
	await service.generate(id,route,(await service.get(id,route)).head,{kind:"next"},native,undefined,{requestWeb:true});
	const study = await service.get(id,route), rootNode = study.nodes[0];
	const web = rootNode.attempts[0].result.web;
	assert.deepEqual(web.sources, []); assert.match(web.warning,/未返回/);
	const legacy = structuredClone(rootNode); delete legacy.attempts[0].result.web;
	assert.deepEqual(topicAnswerWeb(study, legacy), web);
	legacy.content += "\nhttps://example.org/new";
	assert.deepEqual(topicAnswerWeb(study, legacy).sources.map(s=>s.url),["https://example.org/new"]);
	const doc = { createElementNS: (_, tag) => new MockElement(doc, tag), getSelection: () => null }, root = new MockElement(doc, "div");
	let opened;
	const host = {getTopicLayout:()=> "side",getTopicStudy:()=>service,getTopicModels:()=>[{id:"m"}],getTopicDefaultProfileId:()=>"m",
		openTopicCitation:async cite=>{opened=cite;}};
	const panel = new TopicStudyPanel({workspace:{requestSaveLayout(){}}},root,host,{source:()=>({})});
	await panel.open(id,route,selected); panel.revealNode(rootNode.id);
	assert.match(root.textContent,/已选 20 篇，本轮覆盖 16 篇/);
	assert.match(root.textContent,/资料 4 · Paper3\.md/);
	assert.match(root.textContent,/资料 4 · 版本 a{12} · 偏移 0/);
	assert.match(root.textContent,/原文已变化 1 条.*无法核验 2 条/);
	assert.match(root.textContent,/已检索但未引用/); assert.match(root.textContent,/正文引用 0 条/);
	const table = root.byClass("rar-paper-comparison");
	assert.equal(table.tree.filter(el=>el.tag==="tr").length,6);
	assert.equal(table.tree.filter(el=>el.tag==="td" && el.textContent.includes("未检索此项")).length,79);
	assert.equal(table.tree.filter(el=>el.tag==="td" && el.textContent==="超出本轮上限").length,20);
	assert.match(table.textContent,/16\/20（80%）.*1\/100（1%）/);
	assert.match(table.textContent,/\[4\].*Results.*第 19 页.*正文未引用/);
	table.action("compare-source").click(); assert.deepEqual(opened,hits[3]);
	assert(!root.action("web-source")); root.action("select-batch").click();
	assert.deepEqual(panel.materials.papers, selected.papers.slice(16));
	assert.equal(panel.controller.ui.drafts[rootNode.id],"逐篇比较");
	assert.equal(root.byClass("rar-paper-comparison").tree.filter(el=>el.tag==="td").length,100);
	root.action("compare-batch").click();
	assert.deepEqual(panel.materials.papers,selected.papers.slice(16));
	assert.equal(panel.controller.ui.drafts[rootNode.id],"逐篇比较");
	assert.match(root.textContent,/先发送或清空/);
	panel.controller.clearDrafts();
	root.action("compare-batch").click();
	assert.match(panel.controller.ui.drafts[rootNode.id],/^逐篇比较研究问题/);
	assert.deepEqual(panel.materials.papers,selected.papers.slice(0,16));
	assert.equal((await service.get(id,route)).head,study.head);
	panel.dispose();
	const { TopicReviewPanel } = loadReading("views/topic-review.ts", { obsidian });
	const snapshot = structuredClone(study), saved = snapshot.nodes[0].attempts[0].evidence;
	saved.coverage[3].comparison = { checks: { "结果":"scanned" }, local:[] };
	saved.sent[3].end = hits[3].text.indexOf("faster");
	const reviewSources = () => {
		const sources = new MockElement(doc,"div");
		new TopicReviewPanel({},sources,{},host,()=>{}).renderSources(sources,snapshot,snapshot.nodes[0],"资料");
		return sources.textContent;
	};
	const exported = () => topicExportContent(snapshot,"session","").text;
	for (const text of [reviewSources(),exported()]) {
		assert.match(text,/资料 4 · 版本 a{12} · 偏移 0/);
		assert.match(text,/原文已变化 1 条.*无法核验 2 条/);
		assert.match(text,/原文覆盖 0\/100.*含本地补查 1\/100/);
		assert.match(text,/正文仅发送第 1–/);
	}
	assert.match(exported(),/结果依据未完整发送/);
	saved.sent = undefined;
	for (const text of [reviewSources(),exported()]) assert.match(text,/旧记录未保存发送范围，1 格无法确认/);
	const ask = {kind:"ask", parentId:rootNode.id, newBranch:true, question:"再核对"};
	const tavily = () => ({name:"mock", model:"mock", images:true,topicStreaming:true,
		webSearch:()=>({kind:"tavily",search:async()=>[{url:"https://example.org/web",title:"Web",content:"extra"}]}),
		complete:async req=>{assert.doesNotMatch(req.system,/不得调用工具、联网|没有读取论文、代码、知识库或网页/);return "# 对比\n\n[1] [网络 W1]";}});
	await service.generate(id,route,study.head,ask,tavily,undefined,{requestWeb:true,scope:{mode:"free",papers:[]},
		images:[{evidenceId:"img",dataUrl:"data:image/png;base64,AA=="}],imageLabels:["chart.png"]});
	const done = await service.get(id,route);
	assert.match(done.nodes[1].content,/引用 1 无效.*网络 W1/);
	const report = topicExportContent(done,"session","").text;
	for (const term of ["topic_export_version: 2", "chart.png", "[网络 W1]", "https://example.org/web", "自由讨论", "超出本轮上限", "未经独立核验", "无效编号 1"]) assert(report.includes(term),term);
	assert(!report.includes("data:image"));
	const usage = citationUsage("[2] [2] [8] [网络 W1]",2);
	assert.deepEqual([...usage.used],[2]); assert.deepEqual([...usage.invalid],["8"]);
}

function testMergedTable() {
	const {renderTopicComparison}=loadReading("views/topic-comparison.ts");
	const doc={}, root=new MockElement(doc,"div");
	const hit=(source,section,text,page)=>({source,section,at:0,kind:"论文原文",title:source,digest:"a".repeat(64),text,page});
	const a=hit("A.pdf","Methods","Trial A",3), b=hit("A.pdf","Results","Value A",4), c=hit("B.pdf","Results","Value B",8);
	const local=hit("A.pdf","Sample","Volunteers A",5);
	const scope=hits=>({mode:"selected",papers:hits.map(c=>"file:"+c.source)});
	const evidence=hits=>({materials:scope(hits),citations:hits,sent:hits.map(c=>({start:0,end:c.text.length,titleEnd:c.title.length,sectionEnd:c.section.length})),coverage:hits.map((c,i)=>({
		id:"file:"+c.source,title:c.title,status:"included",numbers:[i+1],comparison:{checks:{},local:[]}
	}))});
	const first=evidence([a]),second=evidence([b,c]);
	first.coverage[0].comparison.local.push(local);
	const nodes=[first,second].map((evidence,i)=>({id:"n-"+i,status:"done",title:"对照",content:"原文 [1]",attempts:[{evidence}]}));
	let opened;
	renderTopicComparison(root,nodes,nodes[1],second,new Set([1]),cite=>{opened=cite;},()=>assert.fail(),false);
	assert(!root.textContent.includes("Trial A"));
	const toggle=root.action("compare-round");
	toggle.checked=true;toggle.onchange();
	assert.match(root.textContent,/汇总 2 轮.*3\/10.*4\/10/);
	assert.match(root.textContent,/问答 1 · \[1\] · Methods · 第 3 页 · 正文已引用/);
	assert.match(root.textContent,/本轮 · \[1\] · Results · 第 4 页 · 正文已引用/);
	assert.match(root.textContent,/仅本地补查 · Sample · 第 5 页 · 未发送/);
	const buttons=root.tree.filter(n=>n.attrs["data-study-action"]==="compare-source");
	assert.equal(buttons.length,4);
	for(const [i,source] of [local,a,b,c].entries()){buttons[i].click();assert.equal(opened,source);}
	toggle.checked=false;toggle.onchange();
	assert(!root.textContent.includes("Trial A"));assert.equal(root.tree.filter(n=>n.tag==="td").length,10);
	const clipped = evidence([a]);
	clipped.sent[0].end=4;
	const details=new MockElement(doc,"div"), batches=[];
	renderTopicComparison(details,[],nodes[0],clipped,new Set([1]),()=>{},(ids,q)=>batches.push([ids,q]),false);
	assert.match(details.textContent,/仅本地.*未完整发送/);
	details.tree.find(el=>el.attrs["data-study-action"]==="compare-batch" && el.textContent.includes("补查方法")).click();
	assert.deepEqual(batches[0][0],["file:A.pdf"]);
	const legacy = new MockElement(doc,"div");
	renderTopicComparison(legacy,[],nodes[0],{...first,sent:undefined},new Set([1]),()=>{},undefined,false);
	assert.match(legacy.textContent,/发送范围.*无法确认/);
}

async function testCodexStreamingOpenAIAndPersistence() {
	// 1. Codex CLI args, streaming deltas, and local-default model separation (P1-2 regression)
	assert.deepEqual(readingCodexArgs("E:/dir", "gpt-6.3-astra", [], "high"), [
		"exec", "--ephemeral", "--json", "--sandbox", "read-only", "--skip-git-repo-check", "--color", "never",
		"--disable", "shell_tool", "--disable", "apps", "--disable", "browser_use", "--disable", "browser_use_external",
		"-c", 'web_search="disabled"', "-c", 'model_reasoning_effort="high"', "-C", "E:/dir", "--model", "gpt-6.3-astra", "-",
	]);
	assert.equal(CODEX_DEFAULT_MODEL_LABEL, "本机默认");
	const legacyDefaultCli = new CodexReadingBackend("codex.exe", "", "E:/plugin");
	assert.equal(legacyDefaultCli.model, "");

	const cli = new CodexReadingBackend("codex.exe", "gpt-6.3-astra", "E:/plugin", "high", true, "gpt-6.3-astra");
	const deltas = [];
	let usage;
	const answer = await cli.complete({
		system: "rule", prompt: "q", images: [], signal: new AbortController().signal,
		onDelta: d => deltas.push(d), onUsage: u => { usage = u; },
	});
	assert.equal(answer, "# 流式标题\n\n第一句，第二句。");
	assert.deepEqual(deltas, ["# 流式标题\n\n第一句", "，第二句。"]);
	assert.deepEqual(usage, { input: 15, output: 9, cachedInput: undefined });
	assert(lastSpawnArgs.includes("--model"));
	assert(lastSpawnArgs.includes("gpt-6.3-astra"));
	assert(lastSpawnArgs.includes('model_reasoning_effort="high"'));

	const defaultCli = new CodexReadingBackend("codex.exe", "", "E:/plugin", "", true, CODEX_DEFAULT_MODEL_LABEL);
	assert.equal(defaultCli.model, "本机默认");
	const cliStorage = memoryStorage(), cliSessionStore = new TopicSessionStore(cliStorage), cliTopics = new TopicLearningService(cliSessionStore);
	const cliCreated = await cliTopics.createMap("测试 Codex 本机默认", { mode: "free", papers: [] });
	const cliStore = new TopicStudyStore(cliStorage), cliService = new TopicStudyService(cliStore, cliTopics);
	const cliRoute = await cliService.start(cliCreated.session.id, cliCreated.digest);
	const initialStudy = await cliService.get(cliCreated.session.id, cliRoute);
	await cliService.generate(cliCreated.session.id, cliRoute, initialStudy.head, { kind: "next" }, () => defaultCli);
	assert(!lastSpawnArgs.includes("--model"));
	const reloadedCli = await new TopicStudyService(new TopicStudyStore(cliStorage), cliTopics).get(cliCreated.session.id, cliRoute);
	assert.equal(reloadedCli.nodes[0].status, "done");
	assert.equal(reloadedCli.nodes[0].attempts[0].provider, "Codex CLI");
	assert.equal(reloadedCli.nodes[0].attempts[0].model, "本机默认");
	const snap = topicAnswerSnapshot(reloadedCli, reloadedCli.nodes[0].id);
	assert.equal(snap.model, "本机默认");
	assert.match(topicExportContent(reloadedCli, "node", reloadedCli.nodes[0].id).text, /Codex CLI \/ 本机默认/);

	spawnPlanMode = true;
	const createdForPlan = await cliTopics.create({ topic: "路线默认模型测试", goal: "测试规划持久化", background: "" });
	const planned = await cliTopics.plan(createdForPlan.session.id, createdForPlan.digest, new CodexReadingBackend("codex.exe", "", "E:/plugin", "", false, CODEX_DEFAULT_MODEL_LABEL));
	assert.deepEqual(planned.session.planOrigin, { kind: "model-knowledge", provider: "Codex CLI", model: "本机默认" });
	assert.equal((await cliSessionStore.read(createdForPlan.session.id)).current.session.planOrigin.model, "本机默认");
	spawnPlanMode = false;

	// 2. OpenAIProvider.stream forwards gptAnnotation & DirectReadingBackend streams when topicStreaming=true
	const bodies = [];
	const provider = new OpenAIProvider({
		app: { secretStorage: { getSecret: () => "sk-test" } },
		async providerHttpStream(opts) {
			bodies.push(opts.body);
			opts.onEvent(JSON.stringify({ type: "response.output_text.delta", delta: "# OpenAI\n\n流式文本" }));
			opts.onEvent(JSON.stringify({ type: "response.completed", response: { status: "completed", usage: { input_tokens: 7, output_tokens: 4 } } }));
		},
	}, { id: "oa", name: "OpenAI", type: "openai", model: "gpt-6.2-sol", baseUrl: "https://api.openai.com", secretId: "k", lastTest: { ok: true, streamingVerified: true } });
	const direct = new DirectReadingBackend(provider, "OpenAI", "gpt-6.2-sol", true, false, undefined, "oa", { service_tier: "default", reasoning: { effort: "xhigh" }, tools: [{ type: "web_search" }] }, true);
	const seen = [];
	const text = await direct.complete({ system: "sys", prompt: "q", images: [], signal: new AbortController().signal, onDelta: d => seen.push(d) });
	assert.equal(text, "# OpenAI\n\n流式文本");
	assert.deepEqual(seen, ["# OpenAI\n\n流式文本"]);
	assert.deepEqual(bodies[0].reasoning, { effort: "xhigh" });
	assert.deepEqual(bodies[0].tools, [{ type: "web_search" }]);

	// 3. Persistence & reasoning effort UI selector
	let saved;
	const settings = { topicAnswerLayout: "inline" };
	const persistence = new DashboardPersistence({
		load: async () => saved,
		save: async data => { saved = data; },
		getState: () => ({ settings, taskRuns: [], querySessions: [], activeQuerySessionId: "", latestLintReport: null }),
	});
	await persistence.save();
	assert.equal(Object.hasOwn(saved.settings, "topicReasoningEffort"), false);
	settings.topicReasoningEffort = "invalid";
	await persistence.save();
	assert.equal(saved.settings.topicReasoningEffort, "");
	settings.topicReasoningEffort = "xhigh";
	await persistence.save();
	assert.equal((await persistence.load()).settings.topicReasoningEffort, "xhigh");

	const doc = { createElementNS: (_, tag) => new MockElement(doc, tag) };
	const bar = new MockElement(doc, "div");
	let updatedEffort = "";
	topicModelControl(bar, {
		getTopicModels: () => [{ id: "codex-cli", name: "Codex CLI", model: "默认", reasoningEfforts: ["low", "medium", "high", "xhigh"] }],
		getTopicDefaultProfileId: () => "codex-cli",
		getTopicReasoningEffort: () => "high",
		setTopicReasoningEffort: async e => { updatedEffort = e; },
	}, false, () => {});
	const effortSelect = bar.tree.find(el => el.attrs["aria-label"] === "推理强度");
	assert(effortSelect);
	assert.equal(effortSelect.value, "high");
	effortSelect.value = "xhigh";
	await effortSelect.onchange();
	assert.equal(updatedEffort, "xhigh");
}

async function testCollapseDuringInlineAndSideStreaming() {
	const storage = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(storage));
	const free = { mode: "free", papers: [] };
	const created = await topics.createMap("流式期间折叠父节点测试", free);
	const store = new TopicStudyStore(storage);
	const service = new TopicStudyService(store, topics);
	const id = created.session.id, route = await service.start(id, created.digest);

	let step = 0, liveDelta, releaseLive = defer();
	const frames = new Map();
	let nextFrameId = 1;
	const doc = {
		createElementNS: (_, tag) => new MockElement(doc, tag),
		getSelection: () => null,
		defaultView: {
			ResizeObserver: class {
				observe() {}
				disconnect() {}
			},
			requestAnimationFrame(fn) { const fid = nextFrameId++; frames.set(fid, fn); return fid; },
			cancelAnimationFrame(fid) { frames.delete(fid); },
		},
	};
	const flushFrames = () => {
		const pending = [...frames.entries()];
		frames.clear();
		for (const [, fn] of pending) fn();
	};
	const root = new MockElement(doc, "div");
	let layoutMode = "inline";
	const host = {
		getTopicLayout: () => layoutMode,
		getTopicStudy: () => service,
		getTopicModels: () => [{ id: "m1", name: "GPT", model: "gpt-6.2-sol", vision: true }],
		getTopicDefaultProfileId: () => "m1",
		createTopicBackend: () => ({
			name: "GPT", model: "gpt-6.2-sol", images: true, topicStreaming: true,
			async complete(req) {
				step++;
				if (step === 1) return "# 根节点标题\n\n根节点完成正文。";
				if (step === 2) return "# 第一个子节点\n\n首个分支完成。";
				liveDelta = req.onDelta;
				req.onDelta("# 流式新子节点\n\n初始增量");
				await releaseLive.promise;
				return "# 流式新子节点\n\n初始增量，折叠期间增量，最终收尾。";
			},
		}),
	};
	const panel = new TopicStudyPanel({ workspace: { requestSaveLayout() {} } }, root, host, { source: () => ({}) });
	const c = panel.controller;
	await panel.open(id, route, free);
	await panel.generate({ kind: "next" });
	const rootId = c.study.nodes[0].id;
	await panel.generate({ kind: "ask", parentId: rootId, question: "已有子节点", newBranch: true });
	assert.equal(c.study.nodes.length, 2);
	c.toggle(rootId);
	assert(c.ui.collapsed.includes(rootId));

	const genLive = panel.generate({ kind: "ask", parentId: rootId, question: "流式追问", newBranch: true });
	await new Promise(r => setImmediate(r));
	flushFrames();
	const liveId = c.live.node.id;
	assert.equal(c.ui.selectedId, liveId);
	assert(!c.ui.collapsed.includes(rootId));
	assert(root.querySelector(`[data-study-node="${liveId}"]`).classes.has("is-inline-expanded"));
	const early = c.live;
	const querySelector = root.querySelector;
	let lookups = 0;
	root.querySelector = function(selector) { lookups++; return querySelector.call(this, selector); };
	for (let i = 0; i < 200; i++) liveDelta("续");
	assert.equal(lookups, 0, "a burst of deltas should not query the map before paint");
	assert.equal(frames.size, 1);
	assert.equal(early.content, "初始增量");
	assert.equal(c.live.content, "初始增量" + "续".repeat(200));
	root.querySelector = querySelector;
	flushFrames();
	assert.match(root.querySelector(`[data-answer-node="${liveId}"]`).textContent, /续{200}/);

	// Collapse root mid-stream: must not throw offsetHeight, fallback selection to rootId, and allow fit-map.
	const rootCard = root.querySelector(`[data-study-node="${rootId}"]`);
	rootCard.action("collapse").click();
	flushFrames();
	assert.equal(c.ui.selectedId, rootId);
	assert.equal(root.querySelector(`[data-study-node="${liveId}"]`), null);
	assert.equal(root.querySelector(`[data-study-node="${rootId}"]`).action("collapse").text, "展开 (+2)");
	root.action("fit-map").click();

	// Deltas arriving while collapsed keep generating cleanly without crashing or dropping content.
	liveDelta("，折叠期间增量");
	flushFrames();
	assert.equal(c.generating, true);
	assert.match(c.live.content, /折叠期间增量/);

	// Re-expand root mid-stream: live node returns to map with updated content.
	root.querySelector(`[data-study-node="${rootId}"]`).action("collapse").click();
	flushFrames();
	const restoredLiveCard = root.querySelector(`[data-study-node="${liveId}"]`);
	assert(restoredLiveCard);
	restoredLiveCard.action("map-select").click();
	flushFrames();
	assert.equal(c.ui.selectedId, liveId);
	assert.match(root.querySelector(`[data-answer-node="${liveId}"]`).textContent, /折叠期间增量/);

	// Collapse via toggle-folds while selected on live node, plus programmatic collapsed + selected descendant check.
	root.action("toggle-folds").click();
	flushFrames();
	assert.equal(c.ui.selectedId, rootId);
	assert.equal(root.querySelector(`[data-study-node="${liveId}"]`), null);

	c.ui.selectedId = liveId;
	panel.render();
	flushFrames();
	root.action("fit-map").click();

	releaseLive.resolve();
	await genLive;
	flushFrames();
	assert.equal(c.study.nodes.length, 3);
	const savedLive = c.study.nodes.find(n => n.id === liveId);
	assert.equal(savedLive.status, "done");
	assert.match(savedLive.content, /折叠期间增量，最终收尾/);
	panel.dispose();
}

(async () => {
	await testStreamingAndNonBlocking();
	await testAssessmentDoesNotSubmitDraft();
	await testPinnedContinuation();
	await testRecovery();
	await testAnswerSources();
	testMergedTable();
	await testCollapseDuringInlineAndSideStreaming();
	await testTruncationContinueWebAndImages();
	await testCodexStreamingOpenAIAndPersistence();
	console.log("TOPIC_STAGE4_STREAMING_OK");
})().catch(error => { console.error(error); process.exitCode = 1; });
