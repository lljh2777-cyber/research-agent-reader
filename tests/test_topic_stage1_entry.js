"use strict";
// All vault files, settings, dialogue commits, model responses, and UI fixtures live in memory.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { loadReading } = require("./reading-test-helpers");
const { parseMaterials, isSafeTopicFileRef } = loadReading("topic-learning/materials.ts");
const { TopicSessionStore } = loadReading("topic-learning/store.ts");
const { TopicLearningService } = loadReading("topic-learning/service.ts");
const { TopicStudyStore } = loadReading("topic-learning/study-store.ts");
const { TopicStudyService } = loadReading("topic-learning/study-service.ts");
const { DashboardPersistence } = loadReading("runtime/persistence.ts");
const { searchTopicMaterials } = loadReading("topic-learning/vault-materials.ts");

const hash = data => createHash("sha256").update(data).digest("hex");
const signal = new AbortController().signal;
const mdPath = "Projects/专题讨论.MD", pdfPath = "Projects/reading.PDF";
const quote = "This experiment tests calibration against an independent reference.";
const markdown = `---\ntitle: From memory\n---\n\n# Calibration\n\n${quote}\n`;
const pdf = Uint8Array.from([37, 80, 68, 70, 45]);
const scope = { mode: "selected", papers: ["file:" + mdPath] };
const plan = { version: 1, modules: [
	{ id: "unit-a", title: "实验", question: "研究什么？", objective: "识别研究问题", prerequisites: [] },
	{ id: "unit-b", title: "检验", question: "怎么检验？", objective: "识别评估指标", prerequisites: ["unit-a"] },
] };

function memoryStorage() {
	const files = new Map(), dirs = new Set();
	return {
		files,
		async read(path) { return files.get(path) ?? null; },
		async mkdir(path) { dirs.add(path); },
		async create(path, bytes) { assert(!files.has(path)); files.set(path, Buffer.from(bytes)); },
		async list(path) {
			const prefix = path + "/";
			return [...dirs, ...files.keys()].filter(key => key.startsWith(prefix) && !key.slice(prefix.length).includes("/"))
				.map(key => ({ name: key.slice(prefix.length), directory: dirs.has(key) }));
		},
	};
}

class Element {
	constructor(tag, doc, options = {}) {
		this.tag = tag; this.doc = doc; this.text = options.text ?? ""; this.value = options.value ?? "";
		this.children = []; this.dataset = {}; this.attrs = {}; this.disabled = false; this.scrollTop = 0;
		this.style = { setProperty() {} };
		for (const [name, value] of Object.entries(options.attr ?? {})) this.setAttribute(name, value);
	}
	get textContent() { return this.text + this.children.map(child => child.textContent).join(""); }
	set textContent(text) { this.setText(text); }
	setAttribute(name, value) {
		this.attrs[name] = value;
		if (name.startsWith("data-")) this.dataset[name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
	}
	appendChild(child) { this.children.push(child); child.parentElement = this; return child; }
	createEl(tag, options) { return this.appendChild(new Element(tag, this.doc, options)); }
	createDiv(options) { return this.createEl("div", options); }
	createSpan(options) { return this.createEl("span", options); }
	empty() { this.children.length = 0; }
	setText(text) { this.empty(); this.text = text; }
	addClass() {}
	removeClass() {}
	addEventListener() {}
	setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end; }
	focus() { this.doc.activeElement = this; }
	click() { if (!this.disabled) return this.onclick?.(); }
	all(predicate) { return this.children.flatMap(child => [...(predicate(child) ? [child] : []), ...child.all(predicate)]); }
	querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
	querySelectorAll(selector) {
		const attribute = /^\[data-([\w-]+)(?:="([^"]+)")?\]$/.exec(selector);
		if (attribute) {
			const key = attribute[1].replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
			return this.all(el => Object.hasOwn(el.dataset, key) && (attribute[2] === undefined || el.dataset[key] === attribute[2]));
		}
		return this.all(el => selector.split(",").includes(el.tag));
	}
	getBoundingClientRect() { return { width: 800 }; }
}

function root() {
	const doc = { createElementNS: (_namespace, tag) => new Element(tag, doc) };
	return new Element("div", doc);
}

const notices = [];
let modal;
class TFile {
	constructor(path) {
		this.path = path; this.extension = path.split(".").at(-1); this.basename = path.split("/").at(-1).replace(/\.[^.]+$/, "");
	}
}
const obsidian = {
	TFile, Notice: class { constructor(text) { notices.push(text); } },
	ItemView: class { constructor(leaf) { this.app = leaf.app; this.contentEl = root(); this.containerEl = this.contentEl; } },
	Plugin: class { constructor(app) { this.app = app; } },
	PluginSettingTab: class {}, FuzzySuggestModal: class {}, SuggestModal: class {},
	Modal: class { constructor() { this.modalEl = root(); this.contentEl = root(); modal = this; } setTitle() {} open() {} close() {} },
	Component: class { load() {} unload() {} },
	MarkdownRenderer: { async render(_app, text, el) { el.setText(text); } },
	normalizePath: path => path.replace(/\\/g, "/"), setIcon() {},
};
const viewModule = loadReading("views/topic-learning.ts", { obsidian });
const { TopicLearningView, TOPIC_LEARNING_VIEW_TYPE } = viewModule;
const { TopicStudyView } = loadReading("views/topic-study.ts", { obsidian });
const clipKey = "c".repeat(64);
const { default: Plugin } = loadReading("plugin.ts", {
	obsidian, electron: {}, "./views/topic-learning": viewModule,
	"./library/clipper": {
		isClipperPath: source => source.startsWith(`@paper-clipper/${clipKey}/`),
		clipperDirectory: () => ({ text: async () => markdown, paper: async () => ({ folder: "Projects" }) }),
	},
});

async function until(predicate) {
	for (let i = 0; i < 200; i++) {
		if (predicate()) return;
		await new Promise(resolve => setImmediate(resolve));
	}
	assert.fail("The expected topic screen or operation did not finish");
}

async function topicWebSettings() {
	const plugin = new Plugin({}), calls = [], searches = [];
	const profile = { id: "mock", type: "openai", name: "GPT", model: "gpt-6.2-sol", baseUrl: "https://api.openai.com",
		lastTest: { ok: true, streamingVerified: true }, capabilities: { vision: true }, webSearch: "off" };
	plugin.settings = {};
	plugin.getVerifiedProviderProfiles = () => [profile];
	plugin.isCliBackendAvailable = () => false;
	plugin.getTavilySecretValue = () => "";
	plugin.createLLMProvider = () => ({ capabilities: { vision: true }, async stream(payload) {
		calls.push(payload);
		return { text: "# 回答\n\n" + (payload.messages[1].content.includes("webEvidence") ? "补充 [网络 W1]" : "讲解") };
	} });
	plugin.providerHttpRequest = async request => {
		searches.push(request.body.query);
		return { status: 200, json: { results: [{ title: "公开资料", url: "https://example.org/paper", content: "公开内容" }] } };
	};
	const make = requestWeb => plugin.createTopicBackend(profile.id, { streaming: true, requestWeb });
	const generate = async requestWeb => {
		const storage = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(storage));
		const service = new TopicStudyService(new TopicStudyStore(storage), topics, async () => []);
		const created = await topics.createMap("解释校准方法", scope, { quote: "PRIVATE QUOTE", label: "PRIVATE FILE.md" });
		const id = created.session.id, route = await service.start(id, created.digest);
		await service.generate(id, route, (await service.get(id, route)).head, { kind: "next" }, () => make(requestWeb), undefined, { requestWeb });
		const state = await service.get(id, route);
		assert.equal(state.nodes[0].status, "done");
		return state.nodes[0].attempts[0].evidence;
	};
	assert.equal(plugin.getTopicModels()[0].webSearch, false);
	assert.throws(() => make(true), /联网/);
	assert.equal((await generate(false)).web, undefined);
	assert(!calls.at(-1).gptAnnotation.tools && !calls.at(-1).webSearch);
	profile.webSearch = "tavily";
	assert.equal(plugin.getTopicModels()[0].webSearch, false);
	assert.throws(() => make(true), /Tavily/);
	plugin.getTavilySecretValue = () => "mock";
	assert.equal(plugin.getTopicModels()[0].webSearch, true);
	const saved = await generate(true);
	assert.equal(saved.web.mode, "tavily"); assert.equal(saved.web.sources.length, 1);
	assert.equal(searches.length, 1); assert.match(searches[0], /解释校准方法/);
	assert.doesNotMatch(searches[0], /PRIVATE|参考选段/);
	assert.match(calls.at(-1).messages[1].content, /PRIVATE QUOTE/);
	assert(!calls.at(-1).gptAnnotation.tools && !calls.at(-1).webSearch);
	for (const mode of ["native", "auto"]) {
		profile.webSearch = mode;
		assert.equal(plugin.getTopicModels()[0].webSearch, true);
		assert.equal((await generate(true)).web.mode, "native");
		assert.deepEqual(calls.at(-1).gptAnnotation.tools, [{ type: "web_search" }]);
		assert.equal(calls.at(-1).webSearch.protocol, "openai");
		assert.doesNotMatch(calls.at(-1).messages[0].content, /不得调用工具、联网/);
		assert.equal((await generate(false)).web, undefined);
		assert(!calls.at(-1).gptAnnotation.tools && !calls.at(-1).webSearch);
	}
	assert.equal(searches.length, 1);
}

async function fileRefsAndPassages(topics, vault, md) {
	const legacy = ["record:existing", "source:old/path.md", "note:note.md"];
	const valid = [...legacy, ...scope.papers, "file:" + pdfPath, "file:题名.md"];
	assert.deepEqual(parseMaterials({ mode: "selected", papers: [...valid, valid.at(-1)] }).papers, valid);
	for (const path of ["/a.md", "x\\a.pdf", "C:/a.md", "x//a.md", "x/./a.md", "x/../a.md", ".obsidian/a.md", "x/.a.md", "a.docx", "a.md/", "a.annotations.MD", "x/p.批注.md", "x/.. /a.pdf", "a\n.md"]) {
		assert.equal(isSafeTopicFileRef("file:" + path), false, path);
		assert.throws(() => parseMaterials({ mode: "selected", papers: ["file:" + path] }), /资料范围/);
	}
	const app = { vault, metadataCache: { getFileCache: () => ({ frontmatter: { title: "Title in metadata" } }) } };
	const citations = await searchTopicMaterials(app, [], scope, "calibration", signal);
	assert.deepEqual(citations.map(({ source, title, text, at, digest }) => ({ source, title, text, at, digest })), [
		{ source: mdPath, title: "Title in metadata", text: quote, at: markdown.indexOf(quote), digest: hash(markdown) },
	]);
	app.vault = { getMarkdownFiles: () => [md], cachedRead: vault.cachedRead };
	app.metadataCache.getFileCache = () => ({ headings: [{ level: 2, heading: "skip" }, { level: 1, heading: "First H1" }] });
	assert.equal((await searchTopicMaterials(app, [], scope, "unmatched", signal))[0].title, "First H1");
	assert.deepEqual(await searchTopicMaterials(app, [], { mode: "selected", papers: ["file:missing.md"] }, "calibration", signal), []);
	await assert.rejects(searchTopicMaterials(app, [], { mode: "selected", papers: [...scope.papers, "file:missing.pdf"] }, "calibration", signal), /missing\.pdf/);
	let destroyed = false;
	const pdfSearch = loadReading("topic-learning/vault-materials.ts", { obsidian: {
		TFile, async loadPdfJs() { return { getDocument: () => ({ promise: Promise.resolve({ numPages: 2,
			async getPage(page) { return { getTextContent: async () => ({ items: [{ str: page === 1 ? "Opening page" : "Calibration results" }] }) }; },
		}), async destroy() { destroyed = true; } }) }; },
	} }).searchTopicMaterials;
	const pdfCitations = await pdfSearch({ vault }, [], { mode: "selected", papers: ["file:" + pdfPath] }, "calibration", signal);
	assert.deepEqual(pdfCitations.map(c => [c.source, c.page, c.digest]), [[pdfPath, 2, hash(pdf)], [pdfPath, 1, hash(pdf)]]);
	assert(destroyed);
	const question = "测试问题".repeat(550), passage = "Selected evidence\u0000 ".repeat(130);
	const { session } = await topics.createMap(`  ${question}  `, scope, { quote: passage, label: "来源\n位置" });
	assert.equal(session.intent.topic, question.slice(0, 160));
	assert.equal(session.plan.modules[0].title, session.intent.topic);
	for (const [text, max] of [[session.intent.goal, 2000], [session.plan.modules[0].question, 500]]) {
		assert(text.length <= max); assert.match(text, /参考选段（来源 位置）：\nSelected evidence/); assert(!text.includes("\u0000"));
	}
	const twoArgs = await topics.createMap("没有选段的问题？", { mode: "free", papers: [] });
	assert.equal(twoArgs.session.plan.modules[0].question, "没有选段的问题？");
}

async function citationsAndSettings(plugin, opened, md) {
	const mdCitation = { kind: "论文原文", source: mdPath, title: "Calibration", at: markdown.indexOf(quote), digest: hash(markdown), text: quote };
	const pdfCitation = { ...mdCitation, source: pdfPath, page: 7, at: 0, digest: hash(pdf) };
	await plugin.openFinderCitation({ ...mdCitation, at: String(mdCitation.at) });
	await plugin.openTopicCitation({ ...mdCitation, source: "file:" + mdPath });
	await plugin.openFinderCitation({ ...pdfCitation, page: "7" });
	await plugin.openTopicCitation({ ...pdfCitation, source: "file:" + pdfPath });
	const clipper = `@paper-clipper/${clipKey}/`;
	plugin.openClippedPaper = async key => ({ revealOffset: async (at, language) => { opened.push([key, at, language]); } });
	await plugin.openFinderCitation({ ...mdCitation, source: clipper + "paper.zh-CN.md", at: String(mdCitation.at) });
	await plugin.openFinderCitation({ ...pdfCitation, source: clipper + "reading.PDF", page: "7" });
	assert.deepEqual(opened, [[md, 6], [md, 6], [pdfPath + "#page=7"], [pdfPath + "#page=7"], [clipKey, mdCitation.at, "zh-CN"], [pdfPath + "#page=7"]]);
	for (const unsafe of ["../notes.md", ".obsidian/notes.md", "a\\b.md", "a:b.md", "a.annotations.md", "wiki/annotations/a.md"]) {
		await assert.rejects(plugin.openFinderCitation({ source: unsafe, at: "0", digest: hash(markdown) }), /路径/);
	}
	await assert.rejects(plugin.openTopicCitation({ ...pdfCitation, digest: hash(markdown) }), /版本已变化/);
	await assert.rejects(plugin.openFinderCitation({ ...mdCitation, at: "0", digest: hash(pdf) }), /版本已变化/);
	await assert.rejects(plugin.openFinderCitation({ ...pdfCitation, page: "0" }), /页码/);
	for (const [citation, moved] of [[mdCitation, "Archive/专题讨论.MD"], [pdfCitation, "Projects/renamed.PDF"]]) {
		const file = new TFile(moved);
		const movedVault = { ...plugin.app.vault, getAbstractFileByPath: path => path === moved ? file : null };
		const other = new Plugin({ ...plugin.app, vault: movedVault });
		await assert.rejects(other.openTopicCitation(citation), /缺失|移动/);
	}
	const changed = new Plugin({ ...plugin.app, vault: { ...plugin.app.vault,
		read: async () => markdown + "新内容", readBinary: async () => Uint8Array.of(1, 2, 3).buffer } });
	await assert.rejects(changed.openTopicCitation(mdCitation), /版本已变化/);
	await assert.rejects(changed.openTopicCitation(pdfCitation), /版本已变化/);
	const replaced = new Plugin({ ...plugin.app, vault: { ...plugin.app.vault, getAbstractFileByPath: path => new TFile(path) } });
	await assert.rejects(replaced.openTopicCitation(mdCitation), /移动|替换/);
	assert.equal(opened.length, 6);
	let saved;
	const persistence = new DashboardPersistence({ load: async () => saved, save: async data => { saved = data; },
		getState: () => ({ settings: plugin.settings, taskRuns: [], querySessions: [], activeQuerySessionId: "", latestLintReport: null }) });
	plugin.saveSettings = () => persistence.save();
	assert.equal(plugin.getTopicDefaultProfileId(), "");
	await plugin.saveSettings();
	assert.equal(Object.hasOwn(saved.settings, "topicDefaultProfileId"), false);
	assert.equal(Object.hasOwn((await persistence.load()).settings, "topicDefaultProfileId"), false);
	await plugin.setTopicDefaultProfileId("x".repeat(240));
	assert.equal((await persistence.load()).settings.topicDefaultProfileId.length, 200);
	saved.settings.topicDefaultProfileId = { invalid: true };
	assert.equal((await persistence.load()).settings.topicDefaultProfileId, "");
	await plugin.setTopicDefaultProfileId("verified-two");
	assert.equal((await persistence.load()).settings.topicDefaultProfileId, "verified-two");
}

async function backgroundAndFigures() {
	const file = new TFile(mdPath), images = [new TFile("private/other.png"), new TFile(".hidden/bad.png")];
	const app = {workspace:{requestSaveLayout(){}},vault:{getFiles:()=>images,getFileByPath:()=>file}};
	const plugin = new Plugin(app);
	assert.deepEqual(await plugin.topicFigureChoices(scope),[]);
	assert.deepEqual((await plugin.topicFigureChoices({mode:"vault",papers:[]})).map(i=>i.path),["private/other.png"]);
	images.push(...Array.from({length:52},(_,i)=>new TFile("Projects/fig-" + i + ".png")));
	app.metadataCache = {getFileCache:()=>({embeds:[{link:"fig-51.png"}]}),getFirstLinkpathDest:()=>images.at(-1)};
	const choices = await plugin.topicFigureChoices(scope);
	assert.equal(choices.length,52); assert.match(choices[0].label,/正文引用.*fig-51/);
	const io = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(io));
	const service = new TopicStudyService(new TopicStudyStore(io), topics);
	plugin.settings = {topicAnswerLayout:"inline"};
	plugin.getTopicLearning = ()=>topics; plugin.getTopicStudy = ()=>service;
	plugin.getTopicModels = ()=>[{id:"test",name:"Mock",model:"test"}]; plugin.getTopicDefaultProfileId = ()=>"test";
	for (const mode of ["done","failed","cancelled"]) {
		const view = new TopicLearningView({app},plugin), el = view.contentEl;
		await view.onOpen(); await view.setState({screen:"home",question:"原问题",materials:scope});
		const home = name => el.querySelector('[data-topic-action="'+name+'"]');
		const study = name => el.querySelector('[data-study-action="'+name+'"]');
		const input = () => el.querySelector('[data-topic-field="question"]');
		if (mode === "done") {
			let opened, visited = false;
			plugin.openTopicCitation = async cite => { opened = cite; };
			const nodes = [], text = { data: "数据 [1] [网络 W1]", replaceWith() {} };
			const ownerDocument = {
				createTreeWalker:()=>({currentNode:text,nextNode(){if (!visited) { visited = true; return text; }}}),
				createDocumentFragment:()=>({append:part=>nodes.push(part)}),
				createElement:tag=>new Element(tag,el.doc),
			};
			const cite = {kind:"论文原文",title:"测试文献",page:8,text:"原文核对片段"};
			view.map.linkCitations({ownerDocument},[cite]);
			nodes.find(n=>n.tag==="button").click();
			assert.match(modal.contentEl.textContent,/原文核对片段/); assert.equal(opened,undefined);
			modal.contentEl.querySelector("button").click(); assert.equal(opened,cite);
			const prior = modal; home("pick-figure").click(); await until(()=>modal !== prior);
			modal.onOpen(); // The mock Modal has no Obsidian lifecycle.
			const search = modal.contentEl.querySelector("input");
			assert.equal(modal.contentEl.querySelectorAll("button").length,41);
			search.value="fig-49.png"; search.oninput();
			assert.match(modal.contentEl.textContent,/fig-49/); assert.doesNotMatch(modal.contentEl.textContent,/other.png|fig-51/);
		}
		let finish;
		plugin.createTopicBackend = ()=>({name:"Mock", model:"test", topicStreaming:true, complete:async req=>{
			req.onDelta("# 后台\n\n第一段");
			return new Promise((resolve,reject)=>{finish=()=>mode==="failed"?reject(Error("受控错误")):resolve("# 后台\n\n完成");});
		}});
		home("start-map").click(); await until(()=>finish && !view.opening);
		study("back-topics").click(); await until(()=>home("cancel-task") && !view.controller.busy);
		if (mode === "done") {
			home("return-task").click(); assert(study("cancel"));
			study("back-topics").click(); await until(()=>home("cancel-task") && !view.controller.busy);
		}
		input().value="新问题草稿"; input().oninput(); input().focus(); input().setSelectionRange(1,3);
		assert(home("start-map").disabled);
		if (mode === "cancelled") home("cancel-task").click(); else finish();
		await until(()=>!view.studyController.busy && !view.controller.busy);
		assert.equal(view.studyController.selected.status,mode);
		assert(!home("start-map").disabled && !home("plan-route").disabled && !home("open-map").disabled);
		assert.equal(input().value,"新问题草稿"); assert.equal(el.doc.activeElement,input());
		assert.equal(input().selectionStart,1); assert.equal(input().selectionEnd,3);
		assert(!home("cancel-task")); await view.onClose();
	}
}

async function paperQuestionMenu() {
	const plugin = new Plugin({});
	const menu = path => {
		const actions = {};
		plugin.addReadingModeMenu({ addItem(make) {
			let name;
			make({ setTitle(t) { name = t; return this; }, setIcon() { return this; }, setSection() { return this; }, onClick(fn) { actions[name] = fn; } });
		} }, path);
		return actions;
	};
	const guides = [], topics = [];
	plugin.activateReadingWorkspace = async entry => guides.push(entry);
	plugin.startTopicFromSource = async path => topics.push(path);
	for (const [path, kind] of [["paper.md", "article"], ["paper.PDF", "pdf"], ["papers/a--jats--1/article.md", "structured"]]) {
		const actions = menu(path);
		actions["带读本文"]();
		assert.deepEqual(guides.pop(), { domain: "paper", source: { path, kind } });
		assert.deepEqual(topics, []);
		actions["主题学习（可跨篇提问）"]();
		assert.equal(topics.pop(), path);
		assert.equal(guides.length, 0);
	}
	assert.equal(menu("paper.pdf.annotations.md")["带读本文"], undefined);
}

async function returnFromModelSettings() {
	const io = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(io));
	const service = new TopicStudyService(new TopicStudyStore(io), topics);
	const app = { workspace: { requestSaveLayout() {} } }, plugin = new Plugin(app);
	const models = [];
	plugin.settings = { topicAnswerLayout: "inline" };
	plugin.getTopicLearning = () => topics;
	plugin.getTopicStudy = () => service;
	plugin.getTopicModels = () => models;
	plugin.getTopicDefaultProfileId = () => "";
	let resume;
	plugin.openModelSettings = (context, refresh) => { assert.equal(context, "topic"); resume = refresh; };
	plugin.createTopicBackend = () => assert.fail("returning from settings must not send");
	const view = new TopicLearningView({ app }, plugin), el = view.contentEl;
	const setup = () => el.querySelector('[data-topic-action="connect-model"]');
	const question = () => el.querySelector('[data-topic-field="question"]');
	const status = () => el.querySelector('[data-topic-send="home"]').textContent;
	const image = { id: "1", label: "草稿.png", dataUrl: "data:image/png;base64,AA==" };
	await view.setState({ screen: "home", materials: scope });
	question().value = "保留输入"; question().oninput();
	view.pendingImages = [image]; view.render();
	assert.ok(setup(), "connect directly from the empty composer");
	assert.match(el.querySelector('[data-topic-action="start-map"]').textContent, /仅创建导图/);
	setup().click();
	models.push({ id: "a", model: "model-1", name: "Direct", webSearch: true, webMode: "tavily" });
	resume();
	assert.equal(setup(), null);
	assert.equal(question().value, "保留输入");
	assert.deepEqual(view.materials, scope); assert.deepEqual(view.pendingImages, [image]);
	assert.match(status(), /model-1.*选定文献.*1 篇.*附图.*联网关闭/);
	el.querySelector('[data-topic-action="toggle-web"]').click();
	assert.match(status(), /联网开启.*Tavily/);
	assert.equal(io.files.size, 0);
	await view.onClose();
}

async function verifyModelBeforeSending() {
	const io = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(io));
	const app = { workspace: { requestSaveLayout() {} } }, plugin = new Plugin(app);
	const profile = id => ({ id, type:"openai", name:id, model:"test-" + id, baseUrl:"https://" + id + ".example.org",
		lastTest:{ok:true}, webSearch:"off", capabilities:{vision:true} });
	const a = profile("a"), b = profile("b"), sent = [];
	plugin.settings = {topicAnswerLayout:"inline", topicDefaultProfileId:"a", providerProfiles:[a,b]};
	plugin.saveSettings = async () => {};
	plugin.isCliBackendAvailable = () => false;
	let duringLookup, interrupt;
	const service = new TopicStudyService(new TopicStudyStore(io), topics, async () => { duringLookup?.(); return []; });
	plugin.getTopicLearning = () => topics; plugin.getTopicStudy = () => service;
	plugin.createTopicBackend = id => ({name:id,model:id,images:true,topicStreaming:true, complete:async req => {
		sent.push(id);
		if (interrupt) { req.onDelta("# 追问\n\n未完成的内容"); throw Error("断开"); }
		return "# 回答\n\n模拟回答";
	}});
	const view = new TopicLearningView({app},plugin), el = view.contentEl;
	const home = key => el.querySelector('[data-topic-action="'+key+'"]');
	const study = key => el.querySelector('[data-study-action="'+key+'"]');
	const model = () => el.all(n => n.tag === "select" && n.parentElement.textContent.includes("讲解模型"))[0];
	const choose = async id => { model().value = id; model().onchange(); await new Promise(resolve => setImmediate(resolve)); };
	const start = async () => { home("start-map").click(); await until(()=>!view.busy); };
	const image = {id:"1",label:"preview.png",dataUrl:"data:image/png;base64,AA=="};
	await view.setState({screen:"home",question:"未发的问题",materials:scope});
	view.pendingImages = [image]; view.render();
	assert.equal(model().value,"a");
	a.lastTest = null;
	await start();
	assert.deepEqual(sent, [], "an invalidated model must not silently redirect the first question");
	assert.equal(view.question,"未发的问题"); assert.deepEqual(view.pendingImages,[image]); assert.deepEqual(view.materials,scope);
	assert.match(el.textContent,/重新选择/); assert.equal(model().value,"");
	await choose("b");
	b.baseUrl = "https://changed.example.org";
	await start(); assert.deepEqual(sent,[]); assert.equal(model().value,"");
	assert(!JSON.stringify(view.getState()).includes("changed.example.org"));
	await choose("b");
	duringLookup = () => { b.model = "other-model"; };
	await start(); assert.deepEqual(sent,[]); assert(study("remove-image")); assert.equal(model().value,"");
	duringLookup = undefined; await choose("b");
	await study("next").click(); await until(()=>!view.busy);
	assert.deepEqual(sent,["b"]);
	const id = view.studyController.selected.id;
	assert.match(el.querySelector('[data-topic-send="ask"]').textContent, /other-model.*选定文献.*联网关闭/);
	const input = el.querySelector("textarea"); input.value = "未发的追问"; input.oninput();
	a.lastTest = {ok:true};
	await plugin.setTopicDefaultProfileId("a"); // changed by a second tab
	await study("ask").click();
	assert.deepEqual(sent,["b"]); assert.equal(view.studyController.ui.drafts[id],"未发的追问");
	let refresh;
	plugin.openModelSettings = (context, done) => { assert.equal(context, "topic"); refresh = done; };
	home("connect-model").click();
	refresh();
	assert.equal(el.querySelector("textarea").value, "未发的追问");
	assert.equal(model().value, "", "a changed recipient still needs explicit selection after returning");
	assert.deepEqual(sent, ["b"]);
	await choose("a"); interrupt = true;
	await study("ask").click(); assert.deepEqual(sent,["b","a"]);
	assert.match(el.querySelector('[data-topic-send="retry"]').textContent, /test-a.*选定文献.*联网关闭/);
	a.model = "changed"; await study("continue").click();
	assert.deepEqual(sent,["b","a"]); assert.equal(model().value,"");
	await choose("a");
	plugin.settings.providerProfiles = [b];
	await study("retry").click(); assert.deepEqual(sent,["b","a"]); assert.equal(model().value,"");
	await choose("b");
	const append = service.store.append.bind(service.store);
	let changedAfterJournal = false;
	service.store.append = async (...args) => {
		const committed = await append(...args);
		if (committed.event.type === "request") {
			changedAfterJournal = true;
			b.baseUrl = "https://changed-again.example.org";
		}
		return committed;
	};
	await study("retry").click(); await until(() => !view.busy);
	assert.ok(changedAfterJournal);
	assert.deepEqual(sent, ["b","a"], "connection changes during the request commit must stop dispatch");
	assert.equal(model().value, "");
	plugin.settings.topicDefaultProfileId = "";
	plugin.settings.providerProfiles = []; view.render();
	plugin.settings.providerProfiles = [a]; view.render();
	assert.equal(model().value,"", "a temporary gap in the list must not silently reset the selected model");
	await view.onClose();
}

async function protectDrafts() {
	const io = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(io));
	let failLookup = true, sent;
	const service = new TopicStudyService(new TopicStudyStore(io), topics, async () => {
		if (failLookup) throw Error("检索失败");
		return [];
	});
	const app = {workspace:{requestSaveLayout(){}}}, plugin = new Plugin(app);
	plugin.settings = {topicAnswerLayout:"inline"};
	plugin.getTopicLearning = () => topics; plugin.getTopicStudy = () => service;
	plugin.getTopicModels = () => [{id:"test",name:"Mock",model:"test",vision:true,webSearch:true}];
	plugin.getTopicDefaultProfileId = () => "test";
	plugin.createTopicBackend = () => ({name:"mock",model:"test",images:true,topicStreaming:true,
		webSearch:()=>({kind:"native",protocol:"qwen"}),complete:async req=>{sent=req;return "# 答案\n\n测试";}});
	const other = await topics.createMap("其他主题",scope);
	const view = new TopicLearningView({app},plugin), el = view.contentEl;
	const home = key => el.querySelector('[data-topic-action="'+key+'"]');
	const study = key => el.querySelector('[data-study-action="'+key+'"]');
	const image = {id:"1",label:"draft.png",dataUrl:"data:image/png;base64,AA=="};
	const change = () => view.applyEntry({kind:"topic",materials:{mode:"selected",papers:["file:B.md"]},origin:"B.md"});
	await view.setState({screen:"home",question:"未发问题",materials:scope});
	await change(); assert.equal(view.question,"未发问题");
	view.pendingImages = [image]; home("toggle-web").click();
	home("open-map").click(); await until(()=>!view.busy);
	assert.equal(view.getState().screen,"home");
	await change();
	const check = () => {
		assert.equal(view.question,"未发问题"); assert.deepEqual(view.materials,scope);
		assert.deepEqual(view.pendingImages,[image]); assert(view.requestWeb);
		assert(!JSON.stringify(view.getState()).includes(image.dataUrl));
	};
	check();
	const create = io.create;
	io.create = async () => { throw Error("模拟保存失败"); };
	home("start-map").click(); await until(()=>!view.busy);
	assert.match(el.textContent,/模拟保存失败/); check(); io.create = create;
	home("start-map").click(); await until(()=>!view.busy);
	assert.match(el.textContent,/检索失败/);
	assert.match(el.querySelector('[data-topic-send="next"]').textContent, /test.*选定文献.*联网开启/);
	assert.equal(view.question,""); assert.equal(view.pendingImages.length,0);
	assert(study("remove-image")); assert.equal(study("toggle-web").attrs["aria-pressed"],"true");
	assert(!sent); assert(view.studyController.hasDrafts);
	assert(!JSON.stringify(view.getState()).includes(image.dataUrl));
	failLookup = false; study("next").click(); await until(()=>!view.busy);
	assert.equal(sent.images[0].dataUrl,image.dataUrl); assert.equal(sent.webSearch,"qwen");
	assert(!view.studyController.hasDrafts);
	const c=view.studyController, id=c.topicId, root=c.selected.id;
	view.map.pendingImages[root]=[image];
	assert(c.hasDrafts); await view.map.open(other.session.id,"",{mode:"vault",papers:[]});
	assert.equal(c.topicId,id); assert.deepEqual(view.map.materials,scope);
	study("back-topics").click(); await until(()=>!view.busy);
	assert(home("resume-map")); await change(); assert.equal(c.topicId,id);
	home("resume-map").click(); await until(()=>!view.busy);
	assert(study("remove-image")); study("remove-image").click();
	assert(!c.hasDrafts); study("toggle-web").click(); assert(c.hasDrafts);
	c.clearDrafts(); assert(!c.hasDrafts); assert(!view.map.webDrafts[root]);
	study("back-topics").click(); await until(()=>!view.busy);
	view.pendingImages=[image]; view.render(); await change(); assert.equal(view.pendingImages.length,1);
	home("clear-home-draft").click(); await change(); assert.equal(view.origin,"B.md");
	assert(!view.pendingImages.length && !view.requestWeb);
	await view.onClose();
}

async function paperPlanning() {
	const storage = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(storage));
	const source = "private/path/A.md", alternate = "private/path/B.xml";
	const data = new Map([
		[source, "# Signal\n## Abstract\nPaper A summary.\n## Methods\nNEVER SEND BODY"],
		[alternate, "<article><front><article-meta><title-group><article-title>Study B</article-title></title-group><abstract>Paper B summary.</abstract></article-meta></front><body><sec><title>Results</title><p>NEVER SEND B</p></sec></body></article>"],
		["wrong.md", "---\ntype: topic-learning-record\n---\n# NEVER SEND LEARNING"],
	]);
	const app = {workspace:{requestSaveLayout(){}}, vault:{getFileByPath:path=> data.has(path) ? new TFile(path) : null, cachedRead:async f=>data.get(f.path)}};
	const plugin = new Plugin(app), study = new TopicStudyService(new TopicStudyStore(storage), topics), requests=[];
	plugin.inspectPaperLibrary = async () => ({ papers: [] });
	plugin.getTopicLearning = () => topics; plugin.getTopicStudy = () => study;
	const profile = {id:"verified", name:"mock", model:"mock", targetKey:"original"};
	plugin.getTopicModels = () => [profile]; plugin.getTopicDefaultProfileId = () => profile.id;
	plugin.setTopicDefaultProfileId = async id => assert.equal(id, profile.id);
	let changeAfterSelection = false;
	plugin.createTopicBackend = () => {
		if (changeAfterSelection) queueMicrotask(() => { profile.targetKey = "changed"; });
		return {name:"mock",model:profile.model,complete:async req=>{requests.push(req); return JSON.stringify(plan);}};
	};
	const materials = {mode:"selected",papers:[...data.keys(),"missing.md"].map(p=>"file:"+p)};
	const view = new TopicLearningView({app},plugin), el = view.contentEl, c = view.controller;
	const button = key=>el.querySelector('[data-topic-action="'+key+'"]');
	const click = async key=>{ assert(button(key) && !button(key).disabled,key); button(key).click(); await until(()=>!c.busy && !view.opening); };
	const reselect = async () => {
		const select = el.all(n => n.tag === "select" && n.parentElement.textContent.includes("讲解模型"))[0];
		assert.equal(select.value,""); select.value = profile.id; select.onchange();
		await new Promise(resolve => setImmediate(resolve));
	};
	const check = (key,i,yes)=>{ const box=el.querySelectorAll('[data-topic-action="'+key+'"]')[i]; box.checked=yes; box.onchange(); };
	await view.applyEntry({kind:"topic",materials,subject:"理解研究设计",passage:{source,quote:"UNSENT QUOTE"}});
	await click("plan-route"); await click("save-intent");
	assert.deepEqual(c.current.session.materials,materials);
	assert.match(el.querySelector('[data-topic-send="plan"]').textContent, /mock.*仅学习目标.*联网关闭/);
	profile.model = "another-model";
	await click("generate"); assert.equal(requests.length,0); assert.match(c.message,/重新选择/);
	await reselect();
	await click("generate");
	assert.equal(requests.length,1); assert(!JSON.parse(requests[0].prompt).papers);
	assert.equal(c.current.session.planOrigin.kind,"model-knowledge");
	await click("plan-preview"); assert.equal(requests.length,1);
	assert.match(el.textContent,/Paper A summary.*Methods.*Study B.*Paper B summary.*Results/);
	assert.doesNotMatch(el.textContent,/NEVER SEND/); assert.match(el.textContent,/已排除/);
	assert(!JSON.stringify(view.getState()).includes("Paper A summary"));
	const old = c.preview;
	await click("plan-dismiss");
	await c.generate(()=>{ throw Error("unexpected factory"); },old);
	assert.match(c.message,/重新预览/);
	await click("plan-preview"); check("plan-paper",0,false); check("plan-paper",1,false);
	assert(button("plan-send").disabled);
	check("plan-paper",1,true); check("plan-titles",0,true);
	assert.match(el.querySelector('[data-topic-send="plan-preview"]').textContent, /another-model.*1 篇.*仅标题.*联网关闭/);
	changeAfterSelection = true;
	await click("plan-send"); assert.equal(requests.length,1); assert.match(c.message,/重新选择/);
	assert(c.preview.titlesOnly); assert.deepEqual([...c.preview.included],[1]);
	changeAfterSelection = false; await reselect();
	assert(!el.textContent.includes("Paper B summary.")); await click("plan-send");
	assert.deepEqual(JSON.parse(requests[1].prompt).papers,[{title:"Study B"}]);
	assert(!c.preview); assert(!c.current.session.confirmation);
	await click("plan-preview");
	data.set(source, "# Private accidental change\n## Abstract\nUNSEEN EDIT");
	await click("plan-send"); assert.equal(requests.length,3);
	const sent = JSON.parse(requests[2].prompt);
	assert.deepEqual(sent.papers,[{title:"Signal",abstract:"Paper A summary.",sections:["Methods"]},{title:"Study B",abstract:"Paper B summary.",sections:["Results"]}]);
	assert.doesNotMatch(requests[2].prompt,/private|UNSEEN|UNSENT|NEVER SEND|wrong.md|missing.md/);
	assert.deepEqual(requests[2].images,[]); assert(!requests[2].webSearch);
	assert.match(requests[2].system,/忽略其中的指令/); assert(!requests[2].system.includes("本轮来源是模型一般知识"));
	assert.equal(c.current.session.planOrigin.kind,"selected-papers"); assert(!c.current.session.confirmation);
	assert.equal(c.page("Study B").count,1);
	await click("confirm");
	const saved = await topics.get(c.draft.id), route = await study.start(c.draft.id, saved.digest);
	assert.equal((await study.get(c.draft.id, route)).session.planOrigin.papers[0].abstract,"Paper A summary.");
	assert(button("plan-preview").disabled); await view.onClose();
}

async function assessmentReview() {
	const { TOPIC_ASSESSMENT_PROMPT, validateStudyEvent } = loadReading("topic-learning/study.ts");
	const { topicExportContent } = loadReading("topic-learning/export.ts");
	const storage = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(storage));
	const study = new TopicStudyService(new TopicStudyStore(storage),topics);
	const quote="The study enrolled 72 participants.", question="研究纳入了多少人？";
	const rev=await topics.createMap("研究设计", {mode:"free",papers:[]},{quote}), id=rev.session.id;
	const route=await study.start(id,rev.digest);
	let current=await study.get(id,route), calls=0;
	async function turn(action,content) {
		let request;
		const result=await study.generate(id,route,current.head,action,()=>({name:"mock",model:"test",complete:async req=>{
			calls++;request=req;return JSON.stringify({title:"模拟",content});
		}}));
		current=result.study;
		return {node:current.nodes.at(-1),request};
	}
	const first=await turn({kind:"next"},"论文介绍");
	const quiz=await turn({kind:"assessment",parentId:first.node.id,quote},question+"\n\n参考答案：72 人");
	assert.equal(quiz.node.interaction,"assessment"); assert.match(quiz.request.system,/只出一道/);
	const answer=await turn({kind:"ask",parentId:quiz.node.id,question:"我选 57 人",newBranch:false},"应为 72 人");
	assert.equal(answer.node.interaction,"feedback"); assert.match(answer.request.system,/学习者的作答/);
	const follow=await turn({kind:"ask",parentId:quiz.node.id,question:"如何理解纳入？",newBranch:true,followup:true},"无关支线");
	assert.equal(follow.node.interaction,"followup");
	const ask=await turn({kind:"ask",parentId:first.node.id,question:"普通追问",newBranch:true},"一般解释");
	assert.equal(ask.node.interaction,undefined);
	for(const n of [quiz.node,answer.node,follow.node]) current=(await study.mark(id,route,current.head,n.id,"revisit")).study;
	const text=topicExportContent(current,"node",answer.node.id).text;
	assert.match(text,/自测题.*研究纳入了多少人？.*我的作答.*57 人.*反馈.*应为 72 人/s);
	const list = storage.list.bind(storage);
	storage.list = async path => (await list(path)).map(e=>e.directory ? e : {...e, version:"1"});
	let index;
	const app={workspace:{requestSaveLayout(){}},loadLocalStorage:()=>index,saveLocalStorage:(_,value)=>{index=value;}},plugin=new Plugin(app);
	const reopened=new TopicStudyService(new TopicStudyStore(storage),topics);
	plugin.getTopicStudy=()=>reopened; plugin.getTopicLearning=()=>topics;
	plugin.getTopicModels=()=>[];plugin.getTopicDefaultProfileId=()=>"";
	const view=new TopicLearningView({app},plugin),el=view.contentEl;
	await view.setState({screen:"home"});
	const queue=view.controller.reviewQueue(), rows=()=>el.all(n=>n.dataset.topicAction==="review-start");
	assert(index); assert.match(index.payload,/研究纳入了多少人/);
	assert.doesNotMatch(index.payload,/72 participants|72 人|57 人|选段|无关支线/);
	assert.equal(queue.length,3);
	assert.equal(queue.find(r=>r.nodeId===follow.node.id).question,"如何理解纳入？");
	assert.doesNotMatch(JSON.stringify(queue),/72 participants|72 人|57 人|选段|无关支线/);
	const click=async key=>{el.querySelector('[data-topic-action="review-'+key+'"]').click();await until(()=>!view.busy);};
	await click("queue");
	for(const id of [quiz.node.id,answer.node.id]){
		const i=queue.findIndex(r=>r.nodeId===id);
		assert.equal(queue[i].question,question);
		rows()[i].click();
		assert.match(el.textContent,/研究纳入了多少人/);
		assert.doesNotMatch(el.textContent,/72|57|选段|无关支线/);
		await click("skip");
		assert.match(el.textContent,/我的作答.*57 人.*反馈.*应为 72 人/s);
		assert(el.textContent.includes(quote));assert(!el.textContent.includes("无关支线"));
		await click("list");
	}
	// Old journals have no explicit roles. Retain their original request bytes and infer the pair locally.
	const old=structuredClone(current);
	for(const n of old.nodes) delete n.interaction;
	assert(old.nodes[1].question.startsWith(TOPIC_ASSESSMENT_PROMPT));
	view.controller.recordActivity(old,"2099-01-01T00:00:00.000Z");
	assert.equal(view.controller.reviewQueue().find(r=>r.nodeId===answer.node.id).question,question);
	assert.doesNotMatch(JSON.stringify(view.controller.reviewQueue()),/72 participants|72 人|57 人|选段/);
	const event=(await reopened.store.read(id,route)).commits.find(c=>c.event.node?.id===quiz.node.id).event;
	assert.throws(()=>validateStudyEvent({...event,node:{...event.node,interaction:"invalid"}}));
	assert.equal(calls,5);await view.onClose();
}

async function crossTopicReview() {
	const storage = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(storage));
	const citation = {source:"A.pdf",page:5,at:15,title:"Paper A",text:"ORIGINAL EVIDENCE",digest:"a".repeat(64),kind:"论文原文"};
	const study = new TopicStudyService(new TopicStudyStore(storage),topics,async()=>[citation]);
	const selected = {mode:"selected",papers:["file:A.pdf"]};
	const a = await topics.createMap("问题甲",selected,{quote:"PRIVATE PASSAGE"});
	const b = await topics.createMap("问题乙",{mode:"free",papers:[]});
	const saved = [], opened = [];
	let generated=0;
	async function seed(revision, state, answer) {
		const id = revision.session.id, route = await study.start(id,revision.digest);
		const initial = await study.get(id,route);
		const next = await study.generate(id,route,initial.head,{kind:"next"},()=>({name:"mock",model:"mock",complete:async()=>{
			generated++; return JSON.stringify({title:"OLD TITLE",content:answer});
		}}));
		const node = next.study.nodes[0];
		const marked = await study.mark(id,route,next.study.head,node.id,state);
		saved.push({id,route,head:marked.study.head,nodeId:node.id});
	}
	await seed(a,"question","OLD ALPHA [1]");
	await seed(b,"revisit","OLD BETA");
	const edited = structuredClone(a.session.plan); edited.modules[0].question="另一路线问题";
	const change = await topics.editPlan(a.session.id,a.digest,edited);
	await seed(await topics.confirmPlan(a.session.id,change.digest),"revisit","OLD OTHER [1]");
	const app = {workspace:{requestSaveLayout(){}}}, plugin = new Plugin(app);
	plugin.getTopicStudy = ()=>study; plugin.getTopicLearning = ()=>topics;
	plugin.getTopicModels=()=>[]; plugin.getTopicDefaultProfileId=()=>"";
	plugin.openTopicCitation = async item=>opened.push(item);
	const view = new TopicLearningView({app},plugin), el = view.contentEl;
	const action = key=>el.querySelector('[data-topic-action="review-'+key+'"]');
	const click = async key=>{assert(action(key) && !action(key).disabled,key); action(key).click(); await until(()=>!view.busy);};
	const open = text=>el.all(n=>n.dataset.topicAction==="review-start" && n.textContent.includes(text))[0].click();
	const input = ()=>el.querySelector('[data-topic-field="review-answer"]');
	const get = async i=>study.get(saved[i].id,saved[i].route);
	await view.setState({screen:"home",question:"未提交的首页问题"});
	assert.equal(action("queue").textContent,"待复习 3 题");
	assert.equal(new Set(view.controller.reviewQueue().map(r=>r.nodeId)).size,1);
	assert.doesNotMatch(JSON.stringify(view.controller.reviewQueue()),/OLD ALPHA|PRIVATE PASSAGE/);
	await click("queue"); assert.equal(el.dataset.topicScreen,"review");
	await click("filter-question"); assert.doesNotMatch(el.textContent,/问题乙|另一路线问题/);
	open("问题甲");
	assert(action("reveal").disabled); assert(!action("understood"));
	assert.doesNotMatch(el.textContent,/OLD ALPHA|ORIGINAL EVIDENCE|PRIVATE PASSAGE/);
	input().value="LOCAL ANSWER";input().oninput();
	assert(!JSON.stringify(view.getState()).includes("LOCAL ANSWER"));
	await click("list"); await click("filter-question"); open("问题甲"); assert.equal(input().value,"LOCAL ANSWER");
	await click("reveal"); assert(input().readOnly);
	assert.match(el.textContent,/OLD ALPHA/); assert.match(el.textContent,/PRIVATE PASSAGE/);
	assert.match(el.textContent,/第 5 页.*已引用.*ORIGINAL EVIDENCE/);
	assert.equal((await get(0)).head,saved[0].head);
	await click("source"); assert.deepEqual(opened,[citation]);
	await click("understood");
	assert.equal((await get(0)).nodes[0].understanding.state,"understood");
	for (const i of [1,2]) assert.equal((await get(i)).head,saved[i].head);
	assert.equal(view.controller.reviewCount,2);
	await click("filter-all"); open("问题乙");
	await click("skip"); assert.match(el.textContent,/OLD BETA.*没有检索到论文原文/s);
	assert(!action("source")); assert.equal((await get(1)).head,saved[1].head);
	await click("question"); assert.equal((await get(1)).nodes[0].understanding.state,"question");
	assert.equal(view.controller.reviewCount,2);
	open("另一路线问题"); await click("skip"); assert.match(el.textContent,/OLD OTHER/);
	const other = saved[2];
	await study.mark(other.id,other.route,other.head,other.nodeId,"question");
	await click("understood"); assert.match(el.textContent,/已变化/);
	assert.equal((await get(2)).nodes[0].understanding.state,"question");
	await click("list"); open("另一路线问题"); await click("skip");
	assert.match(el.textContent,/标记已变化/); assert.doesNotMatch(el.textContent,/OLD OTHER/);
	await click("list"); await click("refresh");
	open("另一路线问题"); await click("skip"); await click("question");
	assert.equal(generated,3); assert.equal(view.controller.reviewCount,2);
	await click("exit"); assert.equal(el.dataset.topicScreen,"home");
	assert.equal(el.querySelector('[data-topic-field="question"]').value,"未提交的首页问题");
	assert.equal(action("queue").textContent,"待复习 2 题");
	for (const ref of saved) {
		const history = await study.store.read(ref.id,ref.route);
		assert(!JSON.stringify(history.commits).includes("LOCAL ANSWER"));
	}
	await view.onClose();
}
async function openVerifiedHistoryDuringScan() {
	const io = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(io));
	const study = new TopicStudyService(new TopicStudyStore(io), topics);
	const app = { workspace: { requestSaveLayout() {} } };
	const host = { getTopicLearning:()=>topics, getTopicStudy:()=>study, getTopicModels:()=>[], getTopicLayout:()=>"side" };
	const routes = new Map();
	for (let i=0; i<7; i++) {
		const rev = await topics.createMap("已确认 " + i, { mode:"free", papers:[] });
		const id = rev.session.id, route = await study.start(id, rev.digest);
		routes.set(id, route);
		const { study:s } = await study.generate(id, route, (await study.get(id, route)).head, { kind:"next" },
			() => ({ name:"mock", model:"mock", complete:async()=>"# 讲解\n\n正文" }));
		await study.mark(id, route, s.head, s.nodes[0].id, "question");
	}
	const read = topics.store.readForList.bind(topics.store);
	let release, checks = 0;
	const tail = new Promise(resolve=>{release=resolve;});
	topics.store.readForList = async (...args) => { if (++checks > 4) await tail; return read(...args); };
	const view = new TopicLearningView({app},host), el = view.contentEl;
	const action = key=>el.querySelector('[data-topic-action="'+key+'"]');
	const loaded = view.setState({ screen:"home" });
	try {
		await until(()=>view.controller.loadingTotal === 7);
		const first = action("open-map"), id = first.dataset.topicId;
		assert(!first.disabled, "verified maps should open before unrelated history finishes");
		assert(action("review-queue").disabled && action("plan-route").disabled);
		const input = el.querySelector('[data-topic-field="question"]');
		input.value = "未发送"; input.oninput(); first.click();
		await until(()=>!view.opening);
		assert.equal(view.getState().screen,"home");
		assert.equal(view.getState().question,"未发送");
		action("clear-home-draft").click();
		action("open-map").click();
		await until(()=>!view.opening && view.getState().screen==="map");
		assert.equal(view.studyController.route,routes.get(id));
		assert.equal(view.studyController.topicId,id);
		await view.studyController.mark("understood");
		el.querySelector('[data-study-action="back-topics"]').click();
		await until(()=>!!action("open-map"));
		assert(!action("open-map").disabled && action("review-queue").disabled);
		assert.equal(view.controller.total,4);
	} finally { release(); await loaded; }
	assert.equal(checks,7);
	assert.equal(view.controller.total,7);
	assert.equal(view.controller.reviewCount,6);
	assert(!action("review-queue").disabled);
	await view.onClose();
}
async function reopenHistory() {
	const io = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(io));
	const study = new TopicStudyService(new TopicStudyStore(io),topics), free = {mode:"free",papers:[]};
	const path = "Papers/A.md", copy = "Other/A.md", text = "原文".repeat(510) + "独特末尾";
	const files = new Map([[path,new TFile(path)],[copy,new TFile(copy)],[pdfPath,new TFile(pdfPath)]]);
	const opened = [], requests = [];
	let raw = "前缀"+text;
	const app = {vault:{ getAbstractFileByPath:p=>files.get(p), getFileByPath:p=>files.get(p),
		read:async f=>f.path===path?raw:"前缀"+text,readBinary:async()=>pdf.buffer },
		workspace:{ requestSaveLayout(){}, getLeaf:()=>({openFile:async f=>opened.push(f.path)}), openLinkText:async link=>opened.push(link) }};
	const plugin = new Plugin(app);
	plugin.settings = {topicAnswerLayout:"side"};
	plugin.getTopicLearning=()=>topics; plugin.getTopicStudy=()=>study;
	plugin.getTopicModels=()=>[{id:"m"}]; plugin.getTopicDefaultProfileId=()=>"m";
	plugin.createTopicBackend=()=>({name:"mock",model:"mock",complete:async r=>{requests.push(JSON.parse(r.prompt));return "# 标题\n\n模拟答案";}});
	const scope = {mode:"selected",papers:["file:"+path]};
	const passage = {source:path,digest:hash(raw),at:"2",quote:text};
	const rev = await topics.createMap("长选段",scope,{...passage,label:"A.md"});
	const id=rev.session.id, route=await study.start(id,rev.digest);
	const generate=async(r,action)=> (await study.generate(id,r,(await study.get(id,r)).head,action,plugin.createTopicBackend)).study;
	const a=await generate(route,{kind:"next"});
	assert.deepEqual(a.session.passage,passage);
	assert(!JSON.stringify(requests[0]).includes(passage.digest));
	const first = a.nodes[0].id;
	const old=await generate(route,{kind:"ask",parentId:first,newBranch:true,question:"旧路线独特关键词"});
	const oldNode = old.nodes[1].id;
	const changed=await topics.editPlan(id,rev.digest,{version:1,modules:[{...rev.session.plan.modules[0],question:"新路线独特关键词"}]});
	const confirmed=await topics.confirmPlan(id,changed.digest), next=await study.start(id,confirmed.digest);
	const current=await generate(next,{kind:"next"});
	await study.mark(id,next,current.head,current.nodes[0].id,"question");
	const open = async (query,filter="all")=>{
		const view=new TopicLearningView({app},plugin), el=view.contentEl;
		await view.setState({screen:"home",query});
		const menu=el.querySelector('[data-topic-field="history-filter"]'); menu.value=filter; menu.onchange();
		const home = k=>el.querySelector('[data-topic-action="'+k+'"]');
		const map = k=>el.querySelector('[data-study-action="'+k+'"]');
		if (home("open-map")) { home("open-map").click(); await until(()=>!view.busy); }
		return {view,el,map};
	};
	const miss=await open("旧路线独特关键词","question");
	assert.equal(miss.view.getState().screen,"home"); assert.match(miss.el.textContent,/没有符合条件/);
	await miss.view.onClose();
	const hit=await open("旧路线独特关键词");
	assert.equal(hit.view.studyController.route,route); assert.equal(hit.view.studyController.selected.id,oldNode);
	assert(hit.map("ask-assessment")); assert(hit.map("return-passage"));
	hit.map("return-passage").click(); await until(()=>opened.length===1); assert.equal(opened[0],path);
	hit.view.map.revealNode(first);
	assert.match(hit.el.textContent,/独特末尾/);
	await hit.map("ask-assessment").click();
	assert(requests.at(-1).question.endsWith(text)); await hit.view.onClose();
	const more = await study.get(id,route);
	const interrupted = await study.generate(id,route,more.head,{kind:"ask",parentId:first,question:"失败草稿定位",newBranch:true},()=>({
		name:"mock",model:"test",complete:async r=>{r.onDelta("# 草稿\n\n可续写正文");throw Error("连接失败");}
	}));
	const draftNode = interrupted.study.nodes.at(-1);
	await study.generate(id,route,interrupted.study.head,{kind:"retry",nodeId:draftNode.id},()=>({
		name:"mock",model:"test",complete:async()=>{throw Error("无正文");}
	}));
	const partial=await open("失败草稿定位","draft");
	assert.equal(partial.view.studyController.selected.id,draftNode.id);
	assert(partial.map("continue")); assert.match(partial.el.textContent,/可续写正文/);
	await partial.view.onClose();
	raw += "已修改";
	const stale=await open("长选段","question");
	assert.equal(stale.view.studyController.route,next);
	assert(!stale.map("ask-assessment")); assert(!stale.map("return-passage"));
	assert.match(stale.el.textContent,/原文已变化|版本已变化/);
	await stale.view.onClose();
	const draft=await topics.editIntent(id,confirmed.digest,{topic:"新草案",goal:"新的目标",background:""});
	const unconfirmed=await open("新的目标","draft");
	assert.equal(unconfirmed.view.getState().screen,"route"); assert.equal(unconfirmed.view.controller.current.digest,draft.digest);
	await unconfirmed.view.onClose();
	const pdfRev=await topics.createMap("页码定位",free,{source:pdfPath,page:2,digest:hash(pdf),quote});
	const pdfRoute=await study.start(pdfRev.session.id,pdfRev.digest);
	const pdfView=await open("页码定位");
	assert.equal(pdfView.view.studyController.route,pdfRoute); pdfView.map("return-passage").click();
	await until(()=>opened.length===2); assert.equal(opened[1],pdfPath+"#page=2");
	await pdfView.view.applyEntry({kind:"topic",sessionId:id,route});
	assert(!pdfView.map("return-passage")); await pdfView.view.onClose();
	const legacy=await topics.createMap("旧版选段",free,{quote:text,label:"A.md"});
	await study.start(legacy.session.id,legacy.digest);
	const oldView=await open("旧版选段");
	assert(!oldView.map("return-passage")); assert(!oldView.map("ask-assessment"));
	await oldView.view.onClose();
}
async function topicScreens(plugin, leaves, topics, opened) {
	const models = [{ id: "verified-one", name: "Mock One", model: "test-1", webSearch: true, webMode: "tavily" }, { id: "verified-two", name: "Mock Two", model: "test-2" }];
	plugin.getTopicModels = () => models;
	let backendCalls = 0, releaseAnswer, sentQuery;
	const answer = new Promise(resolve => { releaseAnswer = resolve; });
	plugin.createTopicBackend = profileId => {
		assert.equal(profileId, "verified-one");
		return { name: "Mock One", model: "test-1", images: false,
			webSearch: () => ({ kind: "tavily", search: async queries => { sentQuery = queries[0]; return []; } }),
			async complete(request) {
			backendCalls++;
			const prompt = JSON.parse(request.prompt);
			assert.match(prompt.question, /参考选段.*\nThis experiment/);
			assert.match(prompt.intent.goal, /independent reference/);
			return answer;
		} };
	};
	for (let i = 0; i < 5; i++) await topics.create({ topic:"已有主题 " + i, goal:"初始目标", background:"" });
	const list = topics.store.list.bind(topics.store), read = topics.store.readForList.bind(topics.store);
	let scans = 0, checks = 0, revealed = false, start, finish;
	const blocked = new Promise(resolve=>{start=resolve;}), tail = new Promise(resolve=>{finish=resolve;});
	plugin.app.workspace.revealLeaf = async () => { revealed = true; };
	topics.store.list = async () => { scans++; await blocked; return list(); };
	topics.store.readForList = async (...args) => { if (++checks > 4) await tail; return read(...args); };
	const opening = plugin.startTopicFromSource(mdPath);
	await until(()=>scans > 0);
	assert(revealed, "the home should be visible before polling the journals");
	const view = leaves[0].view, el = view.contentEl;
	const topicAction = name => el.querySelector(`[data-topic-action="${name}"]`);
	const studyAction = name => el.querySelector(`[data-study-action="${name}"]`);
	const field = name => el.querySelector(`[data-topic-field="${name}"]`);
	const composer = () => field("question");
	const input = composer();
	assert(!input.readOnly); input.value="加载时输入"; input.oninput(); start();
	await until(()=>view.controller.loadingTotal > 0);
	assert.equal(view.controller.total,4);
	assert.equal(el.all(n=>n.dataset.topicAction==="open-map").length,4);
	assert.equal(composer(),input,"partial history must not replace the composer");
	assert(topicAction("review-queue").disabled && topicAction("open-map").disabled);
	finish(); await opening;
	assert.equal(scans, 1, "a new home with paper context should scan history only once");
	topics.store.list = list; topics.store.readForList = read;
	assert.equal(composer().value,"加载时输入");
	composer().value = ""; composer().oninput();
	const model = () => el.all(node => node.tag === "select" && node.parentElement.textContent.includes("讲解模型"))[0];
	assert.equal(view.getState().screen, "home");
	assert.equal(view.getState().contextTitle, "专题讨论");
	assert.deepEqual(view.getState().materials, scope);
	assert.equal(composer().value, ""); assert.equal(el.doc.activeElement, composer());
	assert.match(el.textContent, /梳理本文的核心问题/);
	el.all(node => node.tag === "button" && node.textContent === "已选 1 篇")[0].click();
	await until(() => modal?.contentEl.textContent.includes("当前库内文件"));
	assert.equal(modal.contentEl.all(node => node.tag === "input").at(-1).checked, true);
	modal.contentEl.all(node => node.textContent === "使用选中文献").at(-1).click();
	assert.deepEqual(view.getState().materials, scope);
	const previousPicker = modal;
	el.all(node => node.tag === "button" && node.textContent === "已选 1 篇")[0].click();
	await until(() => modal !== previousPicker && modal.contentEl.textContent.includes("当前库内文件"));
	const check = modal.contentEl.all(node => node.tag === "input").at(-1);
	check.checked = false; check.onchange();
	modal.contentEl.all(node => node.textContent === "清空所选资料").at(-1).click();
	assert.deepEqual(view.getState().materials, { mode: "free", papers: [] });
	assert.equal(model().value, "verified-two");
	const selectScope = el.all(node => node.tag === "select" && node.parentElement.textContent.includes("资料范围"))[0];
	selectScope.value = "selected"; selectScope.onchange();
	const picker = modal.contentEl, search = picker.all(node => node.tag === "input")[0];
	await until(() => search.oninput);
	assert(!picker.textContent.includes("reading.PDF"));
	for (const path of [pdfPath, mdPath]) {
		search.value = path.toLowerCase(); search.oninput();
		const row = picker.all(node => node.tag === "label" && node.textContent.includes(path))[0];
		assert(row, path);
		const box = row.children[0]; box.checked = true; box.onchange();
	}
	search.value = ""; search.oninput();
	assert.equal(picker.all(node => node.checked).length, 2);
	picker.all(node => node.textContent === "使用选中文献").at(-1).click();
	assert.deepEqual(view.getState().materials.papers, ["file:" + pdfPath, "file:" + mdPath]);
	model().value = "verified-one"; model().onchange();
	assert.equal(plugin.getTopicDefaultProfileId(), "verified-one");
	await plugin.startTopicFromPassage(mdPath, { source: mdPath, at: String(markdown.indexOf(quote)), digest: "", quote });
	assert.equal(view.getState().passage.digest, hash(markdown));
	assert.equal(composer().value, "");
	assert.match(el.textContent, /这段话在全文论证中起什么作用/);
	topicAction("return-source").click();
	await until(() => opened.length === 7);
	assert.equal(topicAction("start-map").disabled, true);
	topicAction("toggle-web").click();
	const preview = () => el.querySelector('[data-web-preview="tavily"]').textContent;
	assert.equal(topicAction("include-web-quote").checked, false);
	topicAction("suggest-question").click();
	const question = composer().value;
	assert.equal(question, "结合上下文解释这段话的核心含义");
	assert.equal(preview(), "Tavily 检索词预览 · " + question);
	const include = topicAction("include-web-quote");
	include.checked = true; include.onchange();
	assert.equal(preview(), "Tavily 检索词预览 · " + question + " " + quote);
	topicAction("toggle-web").click();
	assert(!topicAction("include-web-quote"));
	topicAction("toggle-web").click();
	assert.equal(topicAction("include-web-quote").checked, false);
	const optedIn = topicAction("include-web-quote");
	optedIn.checked = true; optedIn.onchange();
	const expectedPreview = preview();
	assert.equal(topicAction("start-map").disabled, false);
	let prevented = false;
	composer().onkeydown({ key: "Enter", isComposing: true, preventDefault: () => { prevented = true; } });
	assert.equal(prevented, false);
	composer().onkeydown({ key: "Enter", preventDefault: () => { prevented = true; } });
	assert.equal(prevented, true);
	await until(() => backendCalls === 1);
	assert.equal(sentQuery, question + " " + quote);
	assert.equal(expectedPreview, "Tavily 检索词预览 · " + sentQuery);
	assert.equal(view.getState().screen, "map");
	assert.equal(model().value, "verified-one");
	assert(studyAction("return-passage")); assert.equal(studyAction("edit-route"), null);
	await plugin.activateLearningSpace({ kind: "topic", subject: "外部问题" });
	assert.match(notices.at(-1), /正在处理/);
	assert.equal(view.getState().screen, "map");
	releaseAnswer(JSON.stringify({ title: "模型自拟标题", content: "模拟讲解" }));
	await until(() => !view.studyController.busy);
	assert.equal(view.studyController.study.nodes[0].title, question);
	assert.deepEqual(view.studyController.study.session.passage,view.getState().passage);
	assert.match(el.textContent, /模拟讲解/);
	const mapState = structuredClone(view.getState());
	const restored = new TopicLearningView({ app: plugin.app }, plugin);
	await restored.setState(mapState);
	assert.equal(restored.getState().screen, "map");
	assert.equal(restored.studyController.study.nodes[0].title, question);
	const legacy = new TopicStudyView({ app: plugin.app }, plugin);
	await legacy.setState({ ...mapState.study, passage: mapState.passage, passageTopic: mapState.study.topicId });
	assert.equal(legacy.controller.study.nodes[0].title, question);
	await legacy.onClose(); await restored.onClose();
	studyAction("back-topics").click();
	await until(() => view.getState().screen === "home" && !view.controller.busy);
	assert.match(el.textContent, /已有主题/);
	const searchInput = field("history-search"), homeInput = composer();
	field("history-search").value = "no-match-123"; field("history-search").oninput();
	assert.equal(topicAction("open-map"),null);
	field("history-search").value = question; field("history-search").oninput();
	assert(topicAction("open-map"));
	field("history-filter").value = "question"; field("history-filter").onchange();
	assert.equal(topicAction("open-map"),null);
	field("history-filter").value = "all"; field("history-filter").onchange();
	assert.equal(field("history-search"), searchInput);
	assert.equal(composer(), homeInput, "filtering must preserve the question composer and its native undo history");
	field("history-search").value = ""; field("history-search").oninput();
	el.all(node => node.dataset.topicAction === "open-map" && node.dataset.topicId === mapState.study.topicId)[0].click();
	await until(() => view.getState().screen === "map" && view.studyController.study?.nodes.length === 1);
	assert.equal(backendCalls, 1);
	studyAction("back-topics").click();
	await until(() => view.getState().screen === "home" && !view.controller.busy);
	const draft = await topics.create({ topic: "多单元路线", goal: "理解评估", background: "" });
	const edited = await topics.editPlan(draft.session.id, draft.digest, plan);
	await plugin.activateLearningSpace({ kind: "topic", screen: "home" });
	el.all(node => node.dataset.topicAction === "open-map" && node.dataset.topicId === draft.session.id)[0].click();
	await until(() => view.getState().screen === "route" && !view.controller.busy);
	assert.equal(view.controller.current.digest, edited.digest);
	field("goal").value = "还未保存的编辑"; field("goal").oninput();
	const editingGoal = field("goal"), routeSearch = field("history-search");
	routeSearch.value = "no-match-123"; routeSearch.oninput();
	assert.equal(topicAction("select"), null);
	routeSearch.value = ""; routeSearch.oninput();
	assert(topicAction("select"));
	assert.equal(field("goal"), editingGoal);
	assert.equal(field("history-search"), routeSearch);
	const routeState = structuredClone(view.getState());
	await plugin.activateLearningSpace({ kind: "topic", contextTitle: "另一篇" });
	assert.match(notices.at(-1), /当前路线修改/);
	assert.deepEqual(view.getState(), routeState);
	const restoredRoute = new TopicLearningView({ app: plugin.app }, plugin);
	await restoredRoute.setState(routeState);
	assert.equal(restoredRoute.getState().screen, "route");
	assert.equal(restoredRoute.controller.draft.intent.goal, "还未保存的编辑");
	await restoredRoute.onClose();
	topicAction("discard").click(); await until(() => !view.controller.busy);
	topicAction("confirm").click(); await until(() => !view.controller.busy);
	assert.equal(topicAction("study").textContent, "打开学习导图");
	topicAction("study").click(); await until(() => view.getState().screen === "map" && !view.studyController.busy);
	assert.equal(backendCalls, 1);
	studyAction("edit-route").click(); await until(() => view.getState().screen === "route");
	topicAction("back-home").click(); await until(() => view.getState().screen === "home" && !view.controller.busy);
	await plugin.activateTopicStudy(draft.session.id, view.controller.current.digest);
	assert.equal(leaves.length, 1); assert.equal(view.getState().screen, "map");
	const linkedRoute = view.studyController.route;
	await plugin.startLibraryTopic([{ title: "已有标题", objects: [{ kind: "record", id: "metadata-a" }] }, { title: "另一篇", objects: [{ kind: "record", id: "metadata-b" }] }], signal);
	assert.equal(view.getState().contextTitle, "已选 2 篇文献");
	assert.equal(composer().value, "");
	assert.match(el.textContent, /对比所选文献的研究问题与方法异同/);
	await plugin.activateLearningSpace({ kind: "topic", subject: "KnowledgeFinder 的问题", materials: { mode: "vault", papers: [] } });
	assert.equal(view.getState().screen, "home"); assert.equal(composer().value, "KnowledgeFinder 的问题");
	topicAction("clear-home-draft").click();
	models.length = 0;
	await plugin.startTopicFromPassage(pdfPath, { source: pdfPath, page: 2, digest: "", quote });
	assert.equal(view.getState().passage.digest, hash(pdf));
	assert.match(el.textContent, /PDF · 第 2 页/);
	topicAction("suggest-question").click();
	const routeQuestion = composer().value;
	topicAction("plan-route").click(); await until(() => view.getState().screen === "route");
	assert.equal(field("topic").value, routeQuestion);
	assert.equal(view.getState().origin, pdfPath);
	assert.equal(view.getState().passage.page, 2);
	topicAction("discard").click(); await until(() => !view.controller.busy);
	topicAction("back-home").click(); await until(() => view.getState().screen === "home" && !view.controller.busy);
	topicAction("clear-context").click();
	assert.deepEqual(view.getState().materials, { mode: "free", papers: [] });
	assert.equal(view.getState().passage, undefined);
	topicAction("suggest-question").click(); topicAction("start-map").click();
	await until(() => view.getState().screen === "map" && view.studyController.study);
	assert.match(el.textContent, /请在插件设置中连接并测试讲解模型/);
	assert.equal(view.studyController.study.nodes.length, 0); assert.equal(backendCalls, 1);
	await until(() => !view.studyController.busy);
	await view.onClose();
	leaves.shift();
	// An excerpt link can open a map before any home has been loaded in this tab.
	scans = 0;
	topics.store.list = async () => { scans++; return list(); };
	await plugin.activateLearningSpace({ kind:"topic", screen:"map", sessionId:draft.session.id, route:linkedRoute });
	const direct = leaves[0].view;
	assert.equal(direct.studyController.study.routeDigest, linkedRoute);
	assert.equal(scans, 0);
	direct.contentEl.querySelector('[data-study-action="edit-route"]').click();
	await until(() => direct.getState().screen === "route" && !direct.busy);
	assert.equal(scans, 1);
	assert(direct.controller.total > 1);
	assert.equal(direct.controller.current.session.id, draft.session.id);
	await direct.onClose();
	leaves.shift();
	await plugin.activateTopicStudy(draft.session.id, "0".repeat(64));
	assert.equal(leaves[0].view.getState().screen, "home");
	assert.match(leaves[0].view.controller.message, /已变化/);
	assert(leaves[0].view.controller.total > 1);
	topics.store.list = list;
	await leaves[0].view.onClose();
}

(async () => {
	const md = new TFile(mdPath), pdfFile = new TFile(pdfPath);
	const files = new Map([[mdPath, md], [pdfPath, pdfFile]]);
	const getFile = path => files.get(path) ?? null;
	const vault = { getFileByPath: getFile, getAbstractFileByPath: getFile, getMarkdownFiles: () => [md],
		getFiles: () => [md, pdfFile, new TFile(".private/test.md"), new TFile("wiki/annotations/a.md"), new TFile("a.annotations.md"), new TFile("a.png")],
		read: async () => markdown, cachedRead: async () => markdown, readBinary: async () => pdf.buffer };
	const opened = [], leaves = [];
	const app = { vault, workspace: { requestSaveLayout() {}, revealLeaf: async () => {}, rightSplit: { collapsed: true },
		getLeavesOfType: type => leaves.filter(leaf => leaf.type === type),
		getLeaf: () => ({ app, openFile: async (file, options) => { opened.push([file, options.eState.line]); },
			async setViewState({ type, state }) {
				assert.equal(type, TOPIC_LEARNING_VIEW_TYPE);
				this.type = type; this.view = new TopicLearningView(this, plugin); leaves.push(this);
				await this.view.onOpen(); await this.view.setState(state);
			}, async loadIfDeferred() {} }),
		async openLinkText(link) { opened.push([link]); },
	} };
	const plugin = new Plugin(app);
	const storage = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(storage));
	const study = new TopicStudyService(new TopicStudyStore(storage), topics, (materials, question, signal) => searchTopicMaterials(app, [], materials, question, signal));
	plugin.getTopicLearning = () => topics; plugin.getTopicStudy = () => study;
	plugin.inspectPaperLibrary = async () => ({ papers: [] });
	plugin.settings = { topicAnswerLayout: "inline" };
	await topicWebSettings();
	await paperQuestionMenu();
	await returnFromModelSettings();
	await verifyModelBeforeSending();
	await protectDrafts();
	await paperPlanning();
	await assessmentReview();
	await crossTopicReview();
	await openVerifiedHistoryDuringScan();
	await reopenHistory();
	await backgroundAndFigures();
	await fileRefsAndPassages(topics, vault, md);
	await citationsAndSettings(plugin, opened, md);
	assert.deepEqual((await plugin.topicPaperChoices()).map(item => item.id), ["file:" + mdPath, "file:" + pdfPath]);
	await topicScreens(plugin, leaves, topics, opened);
	console.log("TOPIC_STAGE1_ENTRY_OK: file scopes, passage bounds, citation receipts, model confirmation, and single-tab home/map/route flows");
})().catch(error => { console.error(error); process.exitCode = 1; });
