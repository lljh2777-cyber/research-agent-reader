"use strict";
// All dialogue data, view elements, selections and animation frames live in memory.
const assert = require("node:assert/strict");
const { loadReading } = require("./reading-test-helpers");
const { TOPIC_MAP, layoutTopicMap, topicMapNeighbor } = loadReading("topic-learning/map-layout.ts");
const { TopicStudyController } = loadReading("topic-learning/study-workspace.ts");

function fixture(multi = false) {
	const nodes = [], graph = { mainIds: [], branches: [], collapsed: [] };
	function add(id, parentId = null, branchId = null) {
		if (branchId) {
			let branch = graph.branches.find(b => b.id === branchId);
			if (!branch) {
				branch = { id: branchId, parentNodeId: parentId, nodeIds: [] };
				graph.branches.push(branch);
			}
			branch.nodeIds.push(id);
		} else graph.mainIds.push(id);
		const attempt = { provider: "mock", model: "demo", contextIds: [], omitted: 0, result: { status: "done" } };
		nodes.push({ id, parentId, branchId, title: "标题 " + id, question: "问题 " + id,
			content: "回答含有独立评估的示例", status: "done", attempts: [attempt] });
	}
	add("main");
	add("a", "main", "alpha");
	add("b", "a", "alpha");
	add("c", "b", "alpha");
	add("fork", "a", "beta");
	add("parallel", "main", "gamma");
	add("tail", "parallel", "gamma");
	if (multi) {
		add("second", "main");
		add("other", "second", "delta");
		add("third", "second");
	}
	return { nodes, graph, session: { intent: { topic: "学习" }, plan: { modules: graph.mainIds } } };
}
const point = (layout, id) => layout.nodes.find(n => n.id === id);
function checkGeometry(layout, count) {
	assert.equal(layout.nodes.length, count);
	assert.equal(layout.edges.length, count - 1);
	for (const [i, a] of layout.nodes.entries()) {
		assert(a.x >= 0 && a.y >= 0 && a.x + a.width <= layout.width && a.y + a.height <= layout.height);
		for (const b of layout.nodes.slice(i + 1)) {
			assert(a.x + a.width <= b.x || b.x + b.width <= a.x ||
				a.y + a.height <= b.y || b.y + b.height <= a.y, a.id + " overlaps " + b.id);
		}
	}
	for (const edge of layout.edges) {
		const a = point(layout, edge.from), b = point(layout, edge.to);
		const coords = [edge.fromX, edge.fromY, edge.toX, edge.toY];
		if (edge.vertical) {
			assert.equal(a.x, b.x);
			assert.equal(a.depth, 0); assert.equal(b.depth, 0);
			assert(edge.fromX > a.x && edge.fromX < Math.min(a.x + a.width, b.x + b.width));
			assert.deepEqual(coords, [edge.fromX, a.y + a.height, edge.fromX, b.y]);
		} else {
			assert(a.x + a.width < b.x);
			assert.equal(a.depth + 1, b.depth);
			assert.deepEqual(coords, [a.x + a.width, a.y + a.height / 2, b.x, b.y + b.height / 2]);
		}
	}
}

function geometry() {
	for (const multi of [false, true]) {
		const { nodes, graph } = fixture(multi), before = structuredClone({ nodes, graph });
		const draw = options => layoutTopicMap(nodes, graph, options);
		const base = draw({});
		assert.deepEqual(draw({}), base);
		checkGeometry(base, nodes.length);
		assert.equal(point(base, "main").depth, 0);
		assert.equal(point(base, "a").childCount, 2);
		assert.equal(point(base, "c").depth, 3);
		assert.deepEqual(base.edges.filter(e => e.vertical).map(e => [e.from, e.to]),
			multi ? [["main", "second"], ["second", "third"]] : []);
		const expanded = { nodeId: "a", width: 608, height: 870 };
		const large = draw({ expanded });
		checkGeometry(large, nodes.length);
		const card = point(large, "a");
		assert.equal(card.width, expanded.width); assert.equal(card.height, expanded.height);
		assert.equal(point(large, "b").x - point(base, "b").x, expanded.width - TOPIC_MAP.width);
		assert(point(large, "parallel").y > point(base, "parallel").y);
		for (const id of ["a", "b", "c", "fork"]) {
			const n = point(large, id);
			assert(n.y + n.height < point(large, "parallel").y);
		}
		if (multi) {
			for (const nodeId of graph.mainIds) checkGeometry(draw({ expanded: { ...expanded, nodeId } }), nodes.length);
			for (const n of large.nodes.slice(0, 7)) assert(n.y + n.height < point(large, "second").y);
			assert(point(large, "second").y > point(base, "second").y);
		}
		const collapsed = draw({ collapsed: ["a", "b"] });
		assert.equal(point(collapsed, "a").hiddenCount, 3);
		assert.equal(point(collapsed, "a").hasChildren, true);
		assert.equal(point(collapsed, "b"), undefined);
		assert.deepEqual(draw({ collapsed: ["alpha"] }), collapsed);
		assert.deepEqual(draw({ collapsed: ["c"] }), base);
		assert.equal(point(base, "c").hasChildren, false);
		const foldedMain = draw({ collapsed: ["main"] });
		checkGeometry(foldedMain, multi ? 4 : 1);
		assert.equal(point(foldedMain, "main").hiddenCount, 6);
		const next = (id, direction, map = base) => topicMapNeighbor(map, nodes, id, "Arrow" + direction);
		assert.equal(next("a", "Right"), "b"); assert.equal(next("b", "Left"), "a");
		assert.equal(next("b", "Down"), "fork"); assert.equal(next("fork", "Up"), "b");
		assert.equal(next("fork", "Down"), "tail"); assert.equal(next("main", "Up"), null);
		assert.equal(next("main", "Down"), multi ? "second" : null);
		assert.equal(next("a", "Right", collapsed), null); assert.equal(next("b", "Left", collapsed), null);
		assert.equal(next("a", "Down", collapsed), "parallel");
		assert.deepEqual({ nodes, graph }, before);
	}
}

function folds() {
	const c = new TopicStudyController({}, () => {});
	c.study = fixture(true);
	c.ui.collapsed = ["main", "alpha", "a", "b", "gamma", "second"];
	c.select("c");
	assert.deepEqual(c.ui.collapsed, ["gamma", "second"]);
	c.toggle("alpha");
	assert.equal(c.ui.selectedId, "a");
	assert(c.ui.collapsed.includes("alpha"));
	c.toggle("a");
	assert.deepEqual(c.ui.collapsed, ["gamma", "second"]);
	c.toggle("c");
	assert(!c.ui.collapsed.includes("c"));
	c.toggle("a"); c.select("a");
	assert(c.ui.collapsed.includes("a"));
	c.toggle("alpha"); assert(!c.ui.collapsed.includes("a"));
	c.toggle("main"); c.select("other");
	assert.deepEqual(c.ui.collapsed, ["gamma", "main"]);
	c.setAllCollapsed(true);
	assert.deepEqual(c.ui.collapsed, ["gamma", "main", "second"]);
	assert.equal(c.ui.selectedId, "second");
	c.setAllCollapsed(false);
	assert.deepEqual(c.ui.collapsed, []);
}

class Element {
	constructor(doc, tag, opts = {}) {
		this.doc = doc; this.tag = tag;
		this.classes = new Set((typeof opts === "string" ? opts : opts.cls || "").split(" "));
		this.children = []; this.dataset = {}; this.style = { setProperty() {} };
		this.attrs = {}; this.events = {}; this.text = opts.text ?? "";
		this.offsetWidth = this.clientWidth = tag === "button" ? 80 : 800;
		this.clientHeight = 500; this.offsetHeight = tag === "button" ? 28 : 0;
		this.scrollTop = this.scrollLeft = 0;
		for (const [key, value] of Object.entries(opts.attr ?? {})) this.setAttribute(key, value);
	}
	setAttribute(key, value) { this.attrs[key] = value; }
	set offsetHeight(value) { this.naturalHeight = value; }
	get offsetHeight() { return Math.min(this.naturalHeight, parseFloat(this.style.maxHeight) || Infinity); }
	addClass(name) { this.classes.add(name); }
	appendChild(child) { this.children.push(child); child.parentElement = this; return child; }
	createEl(tag, opts) { return this.appendChild(new Element(this.doc, tag, opts)); }
	createDiv(opts) { return this.createEl("div", opts); }
	createSpan(opts) { return this.createEl("span", opts); }
	empty() { this.children.length = 0; }
	setText(text) { this.text = text; }
	get textContent() { return this.text + this.children.map(el => el.textContent).join(""); }
	get tree() { return [this, ...this.children.flatMap(child => child.tree)]; }
	contains(node) { return this.tree.includes(node); }
	byClass(name) { return this.tree.find(el => el.classes.has(name)); }
	action(name) { return this.tree.find(el => el.attrs["data-study-action"] === name); }
	closest(selector) {
		for (const part of selector.split(", ")) {
			if (part === this.tag || (part.startsWith(".") && this.classes.has(part.slice(1))) || part === "[data-study-node]" && this.dataset.studyNode) return this;
		}
		return this.parentElement?.closest(selector);
	}
	querySelector(selector) {
		if (selector === ".rar-study-field textarea") return this.byClass("rar-study-field")?.children.find(el => el.tag === "textarea");
		const match = selector.match(/^\[data-study-node="(.+?)"\] >/);
		if (match) return this.tree.find(el => el.dataset.studyNode === match[1])?.action("map-select");
		return null;
	}
	getBoundingClientRect() { return { left: 10, top: 20, width: this.offsetWidth * 0.8 }; }
	addEventListener(event, run) { this.events[event] = run; }
	fire(type, values = {}) {
		let prevented = false;
		const run = this.events[type] || this["on" + type];
		run({ target: this, preventDefault() { prevented = true; }, ...values });
		return prevented;
	}
	click() { if (!this.disabled) return this.onclick?.(); }
	focus() { this.doc.activeElement = this; }
	scrollIntoView() {}
	setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
}
class Component {
	load() { this.cleanup = []; }
	register(fn) { this.cleanup.push(fn); }
	registerDomEvent(doc, name, run) {
		doc.events[name] = run;
		this.register(() => { doc.events[name] = null; });
	}
	unload() { this.cleanup.forEach(fn => fn()); }
}
const obsidian = {
	ItemView: class {}, Modal: class {}, Component, setIcon() {},
	MarkdownRenderer: { async render(_app, text, content) { content.createEl("p", { text }); } },
};
const { TopicStudyPanel } = loadReading("views/topic-study.ts", { obsidian });

async function interactions() {
	let mode = "inline", selection, resize, frame, saves = 0;
	const doc = {
		createElementNS: (_, tag) => new Element(doc, tag), getSelection: () => selection, events: {},
		defaultView: {
			ResizeObserver: class {
				constructor(fn) { resize = fn; }
				observe(el) { assert(el.classes.has("is-inline-expanded")); }
				disconnect() { resize = null; }
			},
			requestAnimationFrame(fn) { assert(!frame); frame = fn; return 1; },
			cancelAnimationFrame() { frame = null; },
		},
	};
	const root = new Element(doc, "div"), study = fixture(true);
	study.nodes[0].attempts[0].evidence = { materials: { mode: "selected", papers: ["note:a"] }, citations: [{ kind: "论文原文", title: "引用示例" }] };
	study.nodes.at(-1).status = "failed";
	const marks = [], requests = [];
	const service = {
		store: { async read() { return { study, errors: [], pending: [] }; } },
		async mark(_topic, _route, _head, id, state) {
			marks.push(state);
			study.nodes.find(n => n.id === id).understanding = { state };
		},
	};
	const host = { getTopicLayout: () => mode, getTopicStudy: () => service,
		getTopicModels: () => [{ id: "mock", name: "mock", model: "mock" }], getTopicDefaultProfileId: () => "mock" };
	const panel = new TopicStudyPanel({ workspace: { requestSaveLayout() { saves++; } } }, root, host, { source: () => ({}) });
	const c = panel.controller;
	c.study = study; c.ui.selectedId = "main";
	c.generate = async action => { requests.push(action); };
	panel.render();
	const card = id => root.tree.find(el => el.dataset.studyNode === id);
	const viewport = () => root.byClass("rar-study-map-scroll");
	const input = () => root.tree.find(el => el.tag === "textarea");
	const toolbar = root.byClass("rar-study-map-heading");
	for (const group of ["rar-study-map-title-group", "rar-study-map-settings", "rar-study-layout", "rar-study-map-tools"]) {
		assert.equal(root.byClass(group).parentElement, toolbar);
	}
	assert.deepEqual(root.byClass("rar-study-map-panel").children, [viewport()]);
	for (const action of ["back-topics", "layout-inline", "layout-side", "zoom-in", "zoom-out", "focus-map", "toggle-folds"]) {
		assert(toolbar.action(action).attrs["aria-label"], action);
	}
	assert.equal(toolbar.byClass("rar-study-map-stat").text, `${study.nodes.length} 节点`);
	assert.equal(toolbar.byClass("rar-study-map-help").attrs.tabindex, "0");
	assert.match(card("main").textContent, /选定文献片段 1/);
	assert.equal(card("main").action("map-select").title, study.nodes[0].title);
	assert.equal(card("main").dataset.nodeRole, "main");
	assert.equal(card("a").dataset.nodeRole, "branch");
	assert.match(card("third").textContent, /生成失败/);
	assert.equal(card("third").dataset.status, "failed");
	assert(card("third").action("quick-retry"));
	assert(!card("third").action("quick-ask")); assert(!card("tail").action("collapse"));
	const unaffected = card("parallel");
	card("a").action("collapse").click(); assert(!card("c"));
	assert.equal(card("a").dataset.collapsed, "true");
	assert.equal(card("a").action("collapse").text, "展开 (+3)");
	card("a").action("collapse").click(); assert(card("c"));
	assert.equal(card("a").dataset.collapsed, undefined);
	assert(card("b").fire("click", { target: card("b") }) === false);
	assert.equal(c.ui.selectedId, "b");
	assert(card("b").classes.has("is-inline-expanded"));
	assert.equal(card("parallel"), unaffected, "folding and selecting another branch should reuse the card");
	assert.equal(card("a").dataset.lineage, "ancestor");
	card("b").action("map-select").click();
	assert(!root.byClass("is-inline-expanded"));
	c.ui.drafts.parallel = "draft";
	c.select("a");
	assert.match(card("parallel").textContent, /草稿/);
	delete c.ui.drafts.parallel;
	c.select("main");
	assert.doesNotMatch(card("parallel").textContent, /草稿/);
	assert.equal(card("a").dataset.lineage, undefined);
	assert.equal(card("a").action("map-select").attrs["aria-current"], "false");
	for (const [id, fork, key] of [["main", false, null], ["c", false, "metaKey"], ["a", true, "ctrlKey"]]) {
		card(id).action("quick-ask").click();
		assert.equal(c.ui.selectedId, id);
		assert.equal(doc.activeElement, input());
		assert(root.byClass("rar-study-map-canvas").contains(card(id)));
		assert.equal(root.byClass("is-inline-expanded"), card(id));
		assert(!root.byClass("rar-topic-branch")); assert(card(id).byClass("rar-study-answer"));
		const ask = root.action("ask");
		assert.equal(ask.text, "追问"); assert(!root.action("fork")); assert(ask.disabled);
		assert(!input().fire("keydown", { key: "Enter", ctrlKey: true }));
		input().value = "继续 " + id; input().oninput();
		assert(!ask.disabled);
		assert(!input().fire("keydown", { key: "Enter", ctrlKey: true, isComposing: true }));
		if (key) assert(input().fire("keydown", { key: "Enter", [key]: true }));
		else ask.click();
		assert.deepEqual(requests.at(-1), { kind: "ask", parentId: id, question: "继续 " + id, newBranch: fork });
	}
	assert.equal(requests.length, 3);
	const original = input(), previous = parseFloat(card("parallel").style.top);
	card("a").offsetHeight = 1300;
	resize(); resize();
	const flush = () => { const run = frame; frame = null; run(); };
	flush();
	assert(parseFloat(card("parallel").style.top) > previous);
	const top = card("parallel").style.top;
	resize(); flush();
	assert.equal(card("parallel").style.top, top); assert(!frame);
	assert.equal(input(), original); assert.equal(doc.activeElement, original);
	for (const state of ["understood", "revisit", "question"]) {
		root.action(state).click();
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(root.action(state).attrs["aria-pressed"], "true");
		assert.equal(card("a").dataset.understanding, state);
		root.action(state).click();
		await new Promise(resolve => setImmediate(resolve));
		assert.equal(root.action(state).attrs["aria-pressed"], "false");
		assert.deepEqual(marks.slice(-2), [state, "unmarked"]);
	}

	const answer = root.byClass("rar-study-answer"), quote = root.action("selection-ask");
	const select = (text, end = answer) => {
		selection = {
			anchorNode: answer.children[0], focusNode: end, rangeCount: 1, toString: () => text,
			getRangeAt: () => ({ getBoundingClientRect: () => ({ left: 90, top: 180 }) }),
			removeAllRanges() { selection = null; },
		};
	};
	assert(quote.hidden);
	for (const invalid of [" ", "a", "x".repeat(301)]) {
		select(invalid); answer.fire("mouseup"); assert(quote.hidden);
	}
	select("跨越正文", root); doc.events.selectionchange(); assert(quote.hidden);
	input().value = ""; input().oninput();
	select("  独立评估  "); answer.fire("keyup");
	assert(!quote.hidden); assert.equal(quote.style.left, "100px");
	quote.click();
	assert.equal(input().value, "请进一步解释「独立评估」：");
	assert.equal(c.ui.drafts.a, input().value); assert.equal(input().selectionEnd, input().value.length);
	assert.equal(doc.activeElement, input()); assert(!root.action("ask").disabled); assert(quote.hidden);
	assert(!viewport().fire("keydown", { key: "ArrowRight", target: input() }));
	assert.equal(c.ui.selectedId, "a");
	assert(viewport().fire("keydown", { key: "ArrowRight", target: card("a").action("map-select") }));
	assert.equal(c.ui.selectedId, "b");
	assert.equal(doc.activeElement, card("b").action("map-select"));
	assert(viewport().fire("keydown", { key: "ArrowDown" })); assert.equal(c.ui.selectedId, "fork");
	const view = viewport();
	const zoom = (deltaY, modifiers) => view.fire("wheel", { deltaY, clientX: 50, clientY: 30, ...modifiers });
	assert(!zoom(1)); const before = saves;
	for (let i = 0; i < 20; i++) assert(zoom(-1, { ctrlKey: true }));
	assert.equal(c.ui.zoom, 1.5); assert(saves > before);
	for (let i = 0; i < 20; i++) assert(zoom(1, { metaKey: true }));
	assert.equal(c.ui.zoom, 0.4);
	const canvas = root.byClass("rar-study-map-canvas");
	view.clientWidth = parseFloat(canvas.style.width) * 0.72;
	view.clientHeight = 6000;
	root.action("fit-map").click(); assert(Math.abs(c.ui.zoom - 0.72) < 1e-6);
	view.clientWidth = 6000; root.action("fit-map").click(); assert.equal(c.ui.zoom, 1.2);
	view.clientWidth = 100; root.action("fit-map").click(); assert(c.ui.zoom < 0.4); assert.equal(view.scrollLeft, 0);
	assert.match(root.action("reset-zoom").text, /恢复原大/);
	mode = "side"; card("main").action("quick-ask").click();
	assert(c.ui.zoom >= 0.9);
	assert(!resize); assert(!root.byClass("is-inline-expanded"));
	assert.equal(root.byClass("rar-study-map-tools").parentElement, root.byClass("rar-study-map-heading"));
	assert.deepEqual(root.byClass("rar-study-map-panel").children, [viewport()]);
	assert(root.byClass("rar-study-map-canvas")); assert(!card("main").contains(input()));
	assert.equal(doc.activeElement, input());
	root.action("close-answer").click();
	// A single long answer used to force a 51% fit even on a wide pane.
	mode = "inline";
	const single = fixture();
	single.nodes = single.nodes.slice(0, 1);
	single.graph.branches = [];
	const prefix = "Learning ".repeat(17).trimEnd();
	const question = prefix + " generalization from independent observations";
	const saved = question.slice(0, 160);
	single.session.intent = { topic: saved, goal: question + "\n\n参考选段：\nprivate context" };
	Object.assign(single.nodes[0], { title: saved, question: single.session.intent.goal });
	c.study = single;
	c.ui.zoom = 0.75;
	c.message = "讲解已保存";
	panel.render();
	const heading = root.tree.find(el => el.tag === "h1");
	assert.equal(heading.text, prefix + "…");
	assert.equal(heading.title, question);
	assert.equal(card("main").action("map-select").text, prefix + "…");
	assert.equal(card("main").action("map-select").title, question);
	assert.equal(single.nodes[0].title, saved);
	assert(!root.byClass("rar-topic-root"));
	assert.equal(root.byClass("rar-study-map-settings").byClass("rar-study-status").text, c.message);
	assert.match(root.byClass("rar-study-map-shortcuts").text, /Ctrl.*⌘.*滚轮缩放.*方向键/);
	card("main").action("map-select").click();
	assert.equal(c.ui.zoom, 1);
	assert.equal(panel.getState().ui.zoom, 0.75);
	card("main").offsetHeight = 916; resize(); flush();
	const tallCanvas = root.byClass("rar-study-map-canvas");
	assert.equal(Math.round(100 * viewport().clientHeight / parseFloat(tallCanvas.style.height)), 51);
	root.action("fit-map").click();
	assert(c.ui.zoom >= 0.9);
	assert(card("main").offsetHeight < 916);
	assert(parseFloat(tallCanvas.style.height) * c.ui.zoom <= viewport().clientHeight);
	// Late Markdown can grow from an initially short answer after fitting.
	card("main").offsetHeight = 320; resize(); flush();
	assert.equal(c.ui.zoom, 1.2);
	card("main").offsetHeight = 1200; resize(); flush();
	assert(c.ui.zoom >= 0.9);
	assert(parseFloat(tallCanvas.style.height) * c.ui.zoom <= viewport().clientHeight);
	assert(!frame);
	root.action("close-answer").click();
	assert.equal(c.ui.zoom, 1.2);
	assert.equal(panel.getState().ui.zoom, 1.2);
	card("main").action("map-select").click();
	assert.equal(c.ui.zoom, 1.2);
	root.action("zoom-out").click();
	assert.equal(c.ui.zoom, 1.1);
	root.action("reset-zoom").click();
	assert.equal(c.ui.zoom, 1);
	assert.equal(card("main").style.maxHeight, undefined);
	root.action("close-answer").click();
	assert.equal(c.ui.zoom, 1.2);
	// Review pill cycling and attached passage ref split on single-node study.
	single.nodes[0].understanding = { state: "revisit" };
	panel.render();
	assert.equal(root.action("cycle-review").text, "待复习 1");
	root.action("cycle-review").click();
	assert.equal(c.ui.selectedId, "main");
	assert(card("main").classes.has("is-inline-expanded"));
	assert(root.byClass("rar-study-passage-ref"));
	root.action("close-answer").click();
	// Active lineage highlighting, breadcrumbs, fold-all, and keyboard shortcuts on multi-unit map.
	c.study = study;
	c.ui.collapsed = [];
	c.ui.selectedId = "main";
	c.ui.mainFocusId = "main";
	panel.render();
	card("c").action("map-select").click();
	assert.equal(card("main").dataset.lineage, "ancestor");
	assert.equal(card("a").dataset.lineage, "ancestor");
	assert.equal(card("b").dataset.lineage, "ancestor");
	assert.equal(card("parallel").dataset.lineage, undefined);
	const svgPaths = root.byClass("rar-study-map-canvas").children.find(el => el.tag === "svg").children;
	assert.equal(svgPaths.filter(p => (p.attrs.class || "").includes("is-active")).length, 3);
	assert.equal(svgPaths.filter(p => (p.attrs.class || "").includes("is-vertical")).length, 2);
	const crumbs = card("c").tree.filter(el => el.attrs["data-study-action"] === "breadcrumb");
	assert.deepEqual(crumbs.map(el => el.text), ["标题 main", "标题 a", "标题 b"]);
	crumbs[1].click();
	assert.equal(c.ui.selectedId, "a");
	assert(card("a").classes.has("is-inline-expanded"));
	assert(viewport().fire("keydown", { key: "Escape" }));
	assert(!root.byClass("is-inline-expanded"));
	assert(viewport().fire("keydown", { key: "Enter", target: viewport() }));
	assert(card("a").classes.has("is-inline-expanded"));
	viewport().clientWidth = parseFloat(root.byClass("rar-study-map-canvas").style.width) * 0.72;
	viewport().clientHeight = 6000;
	assert(viewport().fire("keydown", { key: "f" }));
	assert(Math.abs(c.ui.zoom - 0.72) < 1e-6);
	assert(viewport().fire("keydown", { key: "0" }));
	assert.equal(c.ui.zoom, 1);
	assert(viewport().fire("keydown", { key: "+" }));
	assert.equal(c.ui.zoom, 1.1);
	assert(viewport().fire("keydown", { key: "-" }));
	assert.equal(c.ui.zoom, 1);
	assert(viewport().fire("keydown", { key: "Home" }));
	assert.equal(c.ui.selectedId, "main");
	assert.equal(doc.activeElement, card("main").action("map-select"));
	root.action("toggle-folds").click();
	assert(!card("a"));
	assert(!card("other"));
	assert.equal(root.action("toggle-folds").attrs["aria-label"], "展开全部支线");
	root.action("toggle-folds").click();
	assert(card("c"));
	assert(card("other"));
	for (mode of ["side", "inline"]) for (const chain of [true, false]) {
		const wide = fixture();
		wide.nodes.length = 1; wide.graph.branches.length = 0;
		for (let i=1; i<=12; i++) {
			const id = "wide-" + i, parentId = chain ? wide.nodes.at(-1).id : "main", branchId = chain ? "chain" : id;
			wide.nodes.push({...wide.nodes[0],id,parentId,branchId});
			if (chain && i>1) wide.graph.branches[0].nodeIds.push(id);
			else wide.graph.branches.push({ id:branchId,parentNodeId:parentId,nodeIds:[id] });
		}
		c.study = wide; c.ui.selectedId = "main"; panel.expanded = false; panel.render();
		const viewportWidth = mode === "side" ? 480 : 1200;
		viewport().clientWidth = viewportWidth; viewport().clientHeight = 650;
		root.action("fit-map").click();
		const canvas = root.byClass("rar-study-map-canvas");
		assert(parseFloat(canvas.style.width)*c.ui.zoom <= viewportWidth + 0.01);
		assert(parseFloat(canvas.style.height)*c.ui.zoom <= 650.01);
		card("wide-12").action("map-select").click();
		assert(c.ui.zoom >= 0.9); assert(input());
	}
	panel.dispose();
	assert(!doc.events.selectionchange);
}

geometry();
folds();
interactions().then(() => console.log("TOPIC_STAGE2_MAP_OK: geometry, folding, navigation, inline answers, follow-ups, marks, selection and zoom"))
	.catch(error => { console.error(error); process.exitCode = 1; });
