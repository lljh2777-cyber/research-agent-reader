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
const { parseEvidence } = loadReading("topic-learning/materials.ts");
const { parseStreamingTopicTeaching, parseTopicTeaching, topicTeachingRequest } = loadReading("topic-learning/teaching.ts");
const { DirectReadingBackend, CodexReadingBackend, readingCodexArgs } = loadReading("reading/backend.ts", {
	"node:fs/promises": { mkdir: async () => {}, writeFile: async () => {} },
	"node:child_process": {
		spawn: () => {
			const child = new EventEmitter();
			child.stdout = new PassThrough();
			child.stderr = new PassThrough();
			child.stdin = new PassThrough();
			child.kill = () => {};
			child.stdin.on("finish", () => {
				child.stdout.write(JSON.stringify({ type: "item.updated", item: { type: "agent_message", text: "# 流式标题\n\n第一句" } }) + "\n");
				child.stdout.write(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "# 流式标题\n\n第一句，第二句。" } }) + "\n");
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
	assert.deepEqual(failed.attempts[0].evidence.images, [{ label: "fig1.png" }]);
	assert.equal(failed.attempts[0].evidence.web.sources[0].url, "https://example.org/web-1");
	// Ensure base64 image data is never persisted inside immutable commits.
	for (const [, buf] of storage.files) assert(!buf.toString().includes("data:image/png"));
	assert.deepEqual(parseEvidence(failed.attempts[0].evidence).images, [{ label: "fig1.png" }]);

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

async function testCodexStreamingOpenAIAndPersistence() {
	// 1. Codex CLI args & streaming deltas
	assert.deepEqual(readingCodexArgs("E:/dir", "gpt-6.3-astra", [], "high"), [
		"exec", "--ephemeral", "--json", "--sandbox", "read-only", "--skip-git-repo-check", "--color", "never",
		"--disable", "shell_tool", "--disable", "apps", "--disable", "browser_use", "--disable", "browser_use_external",
		"-c", 'web_search="disabled"', "-c", 'model_reasoning_effort="high"', "-C", "E:/dir", "--model", "gpt-6.3-astra", "-",
	]);
	const cli = new CodexReadingBackend("codex.exe", "gpt-6.3-astra", "E:/plugin", "high", true);
	const deltas = [];
	let usage;
	const answer = await cli.complete({
		system: "rule", prompt: "q", images: [], signal: new AbortController().signal,
		onDelta: d => deltas.push(d), onUsage: u => { usage = u; },
	});
	assert.equal(answer, "# 流式标题\n\n第一句，第二句。");
	assert.deepEqual(deltas, ["# 流式标题\n\n第一句", "，第二句。"]);
	assert.deepEqual(usage, { input: 15, output: 9, cachedInput: undefined });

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

(async () => {
	await testStreamingAndNonBlocking();
	await testTruncationContinueWebAndImages();
	await testCodexStreamingOpenAIAndPersistence();
	console.log("TOPIC_STAGE4_STREAMING_OK");
})().catch(error => { console.error(error); process.exitCode = 1; });
