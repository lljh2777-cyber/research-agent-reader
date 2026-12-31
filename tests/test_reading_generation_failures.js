"use strict";
const assert = require("node:assert/strict");
const path = require("node:path");
const { test } = require("node:test");
const { loadReading, memoryStorage, temporaryFileStorage } = require("./reading-test-helpers");
const { ReadingRepository } = loadReading("reading/store.ts");
const { ReadingEngine } = loadReading("reading/engine.ts");
const { ReadingWorkspaceService } = loadReading("reading/workspace.ts");
const { createReadingSession, addReadingNode } = loadReading("reading/session.ts");
const { openCodeProject } = loadReading("code-reading/source.ts");
class Base {}
const obsidian = {
	ItemView: Base, Component: class { load() {} unload() {} }, Modal: Base, SuggestModal: Base, FuzzySuggestModal: Base,
	Notice: Base, setIcon() {}, MarkdownRenderer: { render: async (_app, text, el) => { el.textContent = text; } },
};
const { ReadingWorkspaceView } = loadReading("views/reading-workspace.ts", { electron: {}, obsidian });
const { InlinePaperReading } = loadReading("views/inline-paper-reading.ts", {
	obsidian, "./reading-citations": { renderReadingCitations() {} },
});
const paper = { kind: "article", title: "Paper", path: "paper.md", fingerprint: "a".repeat(64) };
const { readingRecipient } = loadReading("reading/question-status.ts");
const profile = { id: "test", name: "Mock", model: "mock", type: "openai-compatible", baseUrl: "https://example.invalid/v1" };
const models = { profiles: () => [profile], resolve: () => profile.id };
const evidence = { id: "text-1-0", kind: "paper", path: paper.path, label: "Intro", text: "Evidence" };
const paperDoc = { source: paper, evidence: [evidence], catalog: "text-1-0 Intro", verify: async () => {} };
const answer = JSON.stringify({ title: "Intro", content: "Answer [text-1-0]", evidenceIds: ["text-1-0"],
	outline: ["Intro"], mainSummary: "Answer", completed: false });
const modelError = new Error("provider response truncated");
const tick = () => new Promise(resolve => setImmediate(resolve));

async function fixture(doc = paperDoc, completed = false, storage = memoryStorage()) {
	const repo = new ReadingRepository(storage);
	const service = new ReadingWorkspaceService({}, ".", ".");
	service.repository = repo;
	service.document = async () => doc;
	const session = createReadingSession(doc.source);
	session.outline = ["Intro"];
	const node = addReadingNode(session, null);
	if (completed) { node.status = "done"; node.content = "Background"; }
	await repo.add(session);
	const backend = { name: "test", model: "mock", images: false, async complete(req) {
		if (!JSON.parse(req.prompt).output) return JSON.stringify({ action: "ready" });
		throw modelError;
	} };
	const engine = new ReadingEngine(service, () => backend);
	return { service, repo, storage, session, id: node.id, engine, backend, current: () => repo.get(session.id).nodes[0] };
}

function viewFor(f) {
	return Object.assign(Object.create(ReadingWorkspaceView.prototype), {
		service: f.service, sessionId: f.session.id, plugin: { getReadingEngine: () => f.engine, paperProfileId: models.resolve, getVerifiedProviderProfiles: models.profiles },
		app: { workspace: { getLeavesOfType: () => [] } }, renderer: { unload() {} }, modeMotion: { stop() {} },
		outcomeEvents: [], modals: [], draftTimers: [], scrollTimers: [], scrollEdits: [], localDrafts: [], renderCitations() {},
	});
}

function render(f, view = viewFor(f)) {
	const elements = [];
	const previous = global.document;
	global.document = { createElement(tag) {
		const el = { tag, isConnected: true, dataset: {}, appendChild() {}, setAttribute() {} };
		elements.push(el); return el;
	} };
	try { view.renderAnswer({ appendChild() {} }, view.session.nodes.find(node => node.id === f.id)); }
	finally { global.document = previous; }
	return { text: elements.map(e => e.textContent).join(" "), retry: elements.find(e => e.title === "重试") };
}

async function foregroundView(storage, session, lifecycleTest) {
	const service = new ReadingWorkspaceService({}, ".", ".");
	service.repository = new ReadingRepository(storage);
	await service.ready();
	return mountForegroundView(service, session, lifecycleTest);
}

async function mountForegroundView(service, session, lifecycleTest, runningEngine) {
	const view = viewFor({ service, session });
	view.service = undefined;
	view.plugin.getReadingWorkspace = () => service;
	const buttons = [];
	function element(tag) {
		const children = [];
		const el = Object.assign(new EventTarget(), { dataset: {}, isConnected: true, style: { setProperty() {} }, classList: { add() {}, toggle() {} },
			setAttribute(key, value) { this[key] = value; }, appendChild(child) { children.push(child); }, replaceChildren() { children.length = 0; }, contains: () => false,
			querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
			querySelectorAll(selector) {
				if (selector !== "[data-answer-id]" && selector !== ".reading-answer-content") return [];
				return children.flatMap(child => {
					const matches = selector === "[data-answer-id]" ? child.dataset.answerId : child.className === "reading-answer-content";
					return matches ? [child] : child.querySelectorAll(selector);
				});
			} });
		if (tag === "button") buttons.push(el);
		return el;
	}
	Object.assign(view, { leaf: {}, domain: "paper", contentEl: element("div"),
		renderHeader() {}, renderMode() {}, renderOutcomes() {}, drag() {} });
	if (!runningEngine) view.renderAnswer = () => {};
	const previous = global.document;
	global.document = Object.assign(new EventTarget(), { createElement: element, createElementNS: (_ns, tag) => element(tag) });
	if (lifecycleTest) {
		const engine = runningEngine ?? new ReadingEngine(service, () => ({}));
		view.plugin.getReadingEngine = () => engine;
		view.plugin.getCurationService = () => ({ subscribe: () => () => {} });
		view.app.vault = { on() {}, offref() {} };
		view.renderer.load = () => {};
		view.scheduleOutcomes = () => {};
		const state = lifecycleTest.mock.method(view, "render");
		const stream = lifecycleTest.mock.method(view.contentEl, "querySelectorAll");
		await view.onOpen();
		return { service, engine, view, buttons, stateCalls: () => state.mock.callCount(),
			streamCalls: () => stream.mock.calls.filter(call => call.arguments[0] === "[data-answer-id]").length };
	}
	try { await view.setState({ sessionId: session.id, domain: "paper" }); }
	finally { global.document = previous; }
	return { service, buttons };
}

for (const orderly of [true, false]) {
	test("real onOpen isolates repository and stream updates after " + (orderly ? "onClose" : "abnormal close"), async t => {
		const previousDocument = global.document;
		t.after(() => { global.document = previousDocument; });
		const notices = t.mock.method(obsidian, "Notice");
		const storage = memoryStorage(), session = createReadingSession(paper);
		const node = addReadingNode(session, null); node.status = "done";
		await new ReadingRepository(storage).add(session);
		const old = await foregroundView(storage, session, t);
		const publish = (mount, text) => {
			const repo = mount.service.repository;
			const update = structuredClone(repo.get(session.id));
			update.nodes[0].title = text;
			repo.sessions.set(session.id, update);
			repo.emit(session.id);
			mount.engine.emit(session.id, node.id, text);
		};
		const before = old.stateCalls();
		publish(old, "before unload");
		assert.equal(old.stateCalls(), before + 1);
		assert.equal(old.streamCalls(), 1);
		if (orderly) await old.view.onClose();
		await old.service.dispose();
		const fresh = await foregroundView(storage, session, t);
		const freshBefore = fresh.stateCalls();
		const writes = t.mock.method(storage, "write");
		publish(old, "late old update");
		assert.equal(fresh.stateCalls(), freshBefore);
		assert.equal(fresh.streamCalls(), 0);
		if (orderly) {
			assert.equal(old.stateCalls(), before + 1);
			assert.equal(old.streamCalls(), 1);
		}
		const oldState = old.stateCalls(), oldStream = old.streamCalls();
		publish(fresh, "new update");
		assert.equal(fresh.stateCalls(), freshBefore + 1);
		assert.equal(fresh.streamCalls(), 1);
		assert.equal(old.stateCalls(), oldState);
		assert.equal(old.streamCalls(), oldStream);
		await tick();
		assert.equal(writes.mock.callCount(), 0);
		assert.equal(notices.mock.callCount(), 0);
		await fresh.view.onClose();
		if (!orderly) await old.view.onClose();
		await fresh.service.dispose();
	});
}

test("foreground and background recognize the old storage rejection, including a terminal save error", async t => {
	const notices = t.mock.method(obsidian, "Notice");
	const f = await fixture(paperDoc, true);
	const { service, buttons } = await foregroundView(f.storage, f.session);
	const advance = buttons.find(button => button["aria-label"] === "继续下一步主线");
	await service.dispose();
	const [closed] = await Promise.allSettled([service.repository.transact(f.session.id, () => {})]);
	assert.equal(closed.status, "rejected");
	assert.match(closed.reason.message, /存储已关闭/);
	const failures = [];
	service.repository.subscribe((_, failure) => { if (failure) failures.push(failure); });
	for (const error of [closed.reason, Object.assign(new Error("terminal save failed"), { saveError: closed.reason })]) {
		service.advance = async () => { throw error; };
		advance.onclick();
		await service.repository.reportGenerationError(f.session.id, f.id, error);
		await tick();
		assert.equal(notices.mock.callCount(), 0);
		assert.deepEqual(failures, []);
	}
	const diskError = Object.assign(new Error("terminal save failed: disk full"), { saveError: new Error(closed.reason.message) });
	service.advance = async () => { throw diskError; };
	advance.onclick();
	await tick();
	assert.deepEqual(notices.mock.calls.map(call => call.arguments), [[diskError.message]]);
});

for (const delivery of ["foreground", "background"]) {
	test("a timed-out " + delivery + " generation stays silent even with the old view still subscribed", async t => {
		t.mock.timers.enable({ apis: ["setTimeout"] });
		t.mock.method(console, "warn", () => {});
		const notices = t.mock.method(obsidian, "Notice");
		const previousDocument = global.document;
		t.after(() => { global.document = previousDocument; });
		const storage = memoryStorage(), session = createReadingSession({ ...paper, kind: "pdf", path: "paper.pdf" });
		await new ReadingRepository(storage).add(session);
		const { service, view, buttons } = await foregroundView(storage, session, t);
		let started, finish;
		const opening = new Promise(resolve => { started = resolve; });
		const pdf = new Promise(resolve => { finish = resolve; });
		service.loader.open = () => { started(); return pdf; };
		const failureEvents = [];
		service.repository.subscribe((_, failure) => { if (failure) failureEvents.push(failure); });
		let task;
		if (delivery === "foreground") {
			const advance = t.mock.method(service, "advance");
			buttons.find(button => button["aria-label"] === "带读本文").onclick();
			task = advance.mock.calls[0].result;
		} else {
			const id = await service.repository.transact(session.id, draft => addReadingNode(draft, null).id);
			task = service.generate(session.id, id, "background");
		}
		const outcome = Promise.allSettled([task]);
		await opening;
		const disposal = service.dispose();
		t.mock.timers.tick(5000);
		await disposal;
		const reopened = new ReadingRepository(storage);
		await reopened.load();
		const writes = t.mock.method(storage, "write");
		finish({ destroy: async () => {} });
		const [result] = await outcome;
		await tick();
		if (delivery === "foreground") {
			assert.equal(result.status, "rejected");
			assert.equal(result.reason.cause, service.closeReason);
			assert.match(result.reason.saveError.message, /存储已关闭/);
		} else assert.equal(result.status, "fulfilled");
		assert.equal(service.repository.get(session.id).nodes.at(-1).status, "interrupted");
		assert.equal(reopened.get(session.id).nodes.at(-1).status, "interrupted");
		assert.deepEqual(failureEvents, []);
		assert.equal(notices.mock.callCount(), 0);
		assert.equal(writes.mock.callCount(), 0);
		await view.onClose();
	});
}

for (const entry of ["chat start", "map start", "continue"]) {
	test(entry + " stores an interrupted node without a foreground close Notice", async t => {
		const notices = t.mock.method(obsidian, "Notice");
		const session = createReadingSession(paper);
		if (entry === "continue") addReadingNode(session, null).status = "done";
		const storage = memoryStorage();
		await new ReadingRepository(storage).add(session);
		const { service, buttons } = await foregroundView(storage, session);
		const advance = t.mock.method(service, "advance");
		const start = buttons.filter(button => button["aria-label"] === "带读本文");
		const button = entry === "continue" ? buttons.find(button => button["aria-label"] === "继续下一步主线")
			: start[entry === "chat start" ? 0 : 1];
		button.onclick();
		const unloading = service.dispose();
		await assert.rejects(advance.mock.calls[0].result, error => error === service.closeReason);
		await unloading;
		assert.equal(JSON.parse(await storage.read(session.id)).nodes.at(-1).status, "interrupted");
		assert.equal(notices.mock.callCount(), 0);
	});
}

test("a distinct foreground error with the same text still produces one Notice", async t => {
	const notices = t.mock.method(obsidian, "Notice");
	const f = await fixture(paperDoc, true);
	const { service, buttons } = await foregroundView(f.storage, f.session);
	// The write can fail after shutdown has started, independently of the close rejection.
	const write = t.mock.method(f.storage, "write", async () => {
		service.close();
		throw new Error(service.closeReason.message);
	});
	buttons.find(button => button["aria-label"] === "继续下一步主线").onclick();
	await tick();
	assert.equal(write.mock.callCount(), 1);
	assert.deepEqual(notices.mock.calls.map(call => call.arguments), [[service.closeReason.message]]);
});

test("a real terminal disk error still produces one foreground Notice during normal unload", async t => {
	const notices = t.mock.method(obsidian, "Notice");
	const f = await fixture(paperDoc, true);
	const { service, buttons } = await foregroundView(f.storage, f.session);
	const write = f.storage.write.bind(f.storage), diskError = new Error("interruption write denied");
	f.storage.write = (id, text) => {
		if (JSON.parse(text).nodes.at(-1).status === "interrupted") throw diskError;
		return write(id, text);
	};
	const advance = t.mock.method(service, "advance");
	buttons.find(button => button["aria-label"] === "继续下一步主线").onclick();
	const disposal = service.dispose();
	await assert.rejects(advance.mock.calls[0].result, error => error.saveError === diskError);
	await disposal;
	await tick();
	assert.equal(notices.mock.callCount(), 1);
	assert.match(notices.mock.calls[0].arguments[0], /interruption write denied/);
});

test("a new view after re-enable can advance and reports its own foreground errors", async t => {
	const notices = t.mock.method(obsidian, "Notice");
	const f = await fixture(paperDoc, true);
	const old = await foregroundView(f.storage, f.session);
	const unloading = old.service.dispose();
	old.buttons.find(button => button["aria-label"] === "继续下一步主线").onclick();
	await unloading;
	await tick();
	assert.equal(notices.mock.callCount(), 0);
	const reopened = await foregroundView(f.storage, f.session);
	const { service, buttons } = reopened;
	const advance = t.mock.method(service, "advance");
	service.generateHandler = (id, nodeId) => service.repository.transact(id, session => {
		const node = session.nodes.find(node => node.id === nodeId);
		node.status = "done"; node.content = "Answer after re-enable";
	});
	const next = buttons.find(button => button["aria-label"] === "继续下一步主线");
	next.onclick();
	await advance.mock.calls[0].result;
	assert.equal(JSON.parse(await f.storage.read(f.session.id)).nodes.at(-1).content, "Answer after re-enable");
	assert.equal(notices.mock.callCount(), 0);
	service.generateHandler = async () => { throw modelError; };
	next.onclick();
	await assert.rejects(advance.mock.calls[1].result, error => error === modelError);
	assert.deepEqual(notices.mock.calls.map(call => call.arguments), [[modelError.message]]);
	await service.dispose();
});

test("inline continue suppresses only its own workspace close Notice", async t => {
	const notices = t.mock.method(obsidian, "Notice");
	const f = await fixture(paperDoc, true);
	const buttons = new Map();
	function element() {
		return { isConnected: true, dataset: {}, createDiv: element, createEl(tag, options) {
			const child = element();
			if (tag === "button") buttons.set(options.text, child);
			return child;
		} };
	}
	const pane = Object.assign(Object.create(InlinePaperReading.prototype), {
		workspace: f.service, key: paper.path, models, profileSelect: { value: profile.id }, displayedKey: readingRecipient(profile).key,
		reader: { options: { document: { files: { en: { revision: { digest: paper.fingerprint } } } } } },
		turns: new Map(), guideLinks: new Map([[f.id, []]]), answerLayouts: [],
	});
	pane.renderThread(element(), undefined, f.session, undefined, undefined, f.current());
	await Promise.all(pane.answerLayouts);
	f.service.open = async () => ({ id: f.session.id, created: false });
	const next = buttons.get("继续主线");
	next.onclick();
	await f.service.dispose();
	await tick();
	assert.equal(notices.mock.callCount(), 0);
	f.service.open = async () => { throw modelError; };
	next.onclick();
	await tick();
	assert.deepEqual(notices.mock.calls.map(call => call.arguments), [[String(modelError)]]);
});

test("a persisted generation failure exposes the model reason and retry", async () => {
	const f = await fixture();
	await assert.rejects(f.service.generate(f.session.id, f.id), e => e === modelError);
	assert.equal(f.current().status, "failed");
	assert.equal(JSON.parse(f.storage.files.get(f.session.id)).nodes[0].status, "failed");
	const ui = render(f);
	assert.match(ui.text, /provider response truncated/);
	assert.ok(ui.retry);
});

test("model, usage-write and terminal-write failures remain visible; the next save restores a failed node", async () => {
	const f = await fixture();
	const write = f.storage.write.bind(f.storage);
	const usageError = new Error("usage write denied"), terminalError = new Error("terminal write denied");
	f.storage.write = (id, text) => {
		const node = JSON.parse(text).nodes[0];
		if (node.status === "failed") throw terminalError;
		if (node.usage?.at(-1)?.state === "failed") throw usageError;
		return write(id, text);
	};
	await assert.rejects(f.service.generate(f.session.id, f.id), e => {
		assert.match(e.message, /provider response truncated/);
		assert.match(e.message, /usage write denied/);
		assert.match(e.message, /terminal write denied/);
		assert.equal(e.cause.cause, modelError);
		assert.equal(e.cause.saveError, usageError);
		assert.equal(e.saveError, terminalError);
		return true;
	});
	assert.equal(f.current().status, "failed");
	assert.equal(JSON.parse(f.storage.files.get(f.session.id)).nodes[0].status, "running");
	await viewFor(f).onClose();
	const ui = render(f);
	for (const reason of [/provider response truncated/, /usage write denied/, /terminal write denied/, /未保存|尚未.*保存/]) assert.match(ui.text, reason);
	assert.ok(ui.retry);
	f.storage.write = write;
	await f.repo.transact(f.session.id, s => { s.title = "Saved"; });
	const restored = new ReadingRepository(f.storage); await restored.load();
	const saved = restored.get(f.session.id).nodes[0];
	assert.equal(saved.status, "failed");
	assert.match(saved.error, /provider response truncated/);
	assert.doesNotMatch(render(f).text, /terminal write denied/);
});

for (const offline of [false, true]) test("a rejected answer commit never publishes success; terminal write " + (offline ? "fails" : "succeeds"), async () => {
	const f = await fixture();
	const write = f.storage.write.bind(f.storage), published = [];
	f.repo.subscribe(() => published.push(f.current().status));
	f.backend.complete = async req => JSON.parse(req.prompt).output ? answer : '{"action":"ready"}';
	f.storage.write = async (id, text) => {
		if (JSON.parse(text).nodes[0].status === "done") throw new Error("answer write denied");
		if (offline && JSON.parse(text).nodes[0].status === "failed") throw new Error("terminal write denied");
		await write(id, text);
	};
	await assert.rejects(f.service.generate(f.session.id, f.id), /answer write denied/);
	assert.equal(f.current().status, "failed");
	assert.ok(!published.includes("done"));
	const ui = render(f);
	assert.match(ui.text, /生成结果保存失败/);
	assert.match(ui.text, /answer write denied/);
	if (offline) assert.match(ui.text, /terminal write denied/);
	assert.ok(ui.retry);
});

test("retry while offline re-enters generation and handles the rejected task", async () => {
	const f = await fixture();
	f.storage.fail = true;
	await assert.rejects(f.service.generate(f.session.id, f.id), /disk full/);
	const ui = render(f);
	assert.ok(ui.retry, "retry missing while disk is unwritable");
	let task;
	const generate = f.service.generate.bind(f.service);
	f.service.generate = (...args) => (task = generate(...args));
	ui.retry.onclick();
	assert.ok(task);
	await tick();
	await task;
	assert.equal(f.current().status, "failed");
	assert.match(render(f).text, /disk full/);
});

for (const entry of ["ask", "correct", "attachAnnotation", "askCode"]) {
	test(entry + " publishes its background rejection with session and node identity", async () => {
		const bytes = Buffer.from("print(3)\n");
		const doc = entry === "askCode" ? await openCodeProject(path.resolve("example.py"), {
			stat: async () => ({ file: true, size: bytes.length }), realpath: async p => p, read: async () => bytes,
		}) : paperDoc;
		const f = await fixture(doc, true), events = [];
		f.repo.subscribe((id, failure) => { if (failure) events.push({ id, ...failure }); });
		f.service.open = async () => ({ id: f.session.id, created: false });
		f.backend.complete = async () => { throw modelError; };
		let nodeId;
		if (entry === "askCode") nodeId = await f.service.askCode(f.session.id, f.id, doc.evidence[0].id, 0, 5, "Why?");
		else if (entry === "attachAnnotation") ({ nodeId } = await f.service.attachAnnotation(paper.path,
			{ id: "ann", path: "paper.md", chinese: false, at: 0, englishStart: 0, digest: paper.fingerprint,
				englishDigest: paper.fingerprint, selected: "text", question: "Why?", note: "", quotes: [] }, new AbortController().signal));
		else nodeId = await f.service[entry](f.session.id, f.id, "Why?");
		await tick(); await f.repo.flush();
		assert.equal(events.length, 1, "background failure was not published exactly once");
		assert.equal(events[0].id, f.session.id);
		assert.equal(events[0].nodeId, nodeId);
		assert.equal(events[0].error, modelError);
		assert.equal(f.repo.get(f.session.id).nodes.at(-1).status, "failed");
	});
}

test("a background handler that rejects before marking running leaves a retryable terminal node", async () => {
	const f = await fixture(paperDoc, true), events = [];
	f.service.generateHandler = async () => { throw modelError; };
	f.repo.subscribe((_, failure) => { if (failure) events.push(failure); });
	const nodeId = await f.service.ask(f.session.id, f.id, "Why?");
	await tick(); await f.repo.flush();
	const node = f.repo.get(f.session.id).nodes.find(node => node.id === nodeId);
	assert.equal(node.status, "failed");
	assert.equal(node.error, modelError.message);
	assert.deepEqual(events, [{ nodeId, error: modelError }]);
});

function holdAnswer(f) {
	let enter, release;
	const started = new Promise(resolve => { enter = resolve; });
	const gate = new Promise(resolve => { release = resolve; });
	const calls = { selection: 0, answer: 0 };
	f.backend.complete = async request => {
		if (!JSON.parse(request.prompt).output) { calls.selection++; return '{"action":"ready"}'; }
		calls.answer++; enter(request.signal);
		await gate;
		request.signal.throwIfAborted();
		return answer;
	};
	return { started, release, calls };
}

async function startAnswerWithOpenView(t) {
	const previousDocument = global.document;
	t.after(() => { global.document = previousDocument; });
	const storage = await temporaryFileStorage();
	const service = new ReadingWorkspaceService({}, ".", ".");
	const repo = service.repository = new ReadingRepository(storage);
	await service.ready();
	const loads = t.mock.method(repo, "load");
	const session = createReadingSession(paper);
	session.outline = ["Intro"];
	await repo.add(session);
	service.document = async () => paperDoc;
	const backend = { name: "test", model: "mock", images: false };
	const engine = new ReadingEngine(service, () => backend);
	const pending = holdAnswer({ backend });
	const openView = async () => (await mountForegroundView(service, session, t, engine)).view;
	const old = await openView();
	const generation = service.advance(session.id);
	const finish = async () => { pending.release(); await generation; };
	t.after(finish);
	await Promise.race([pending.started, generation.then(() => { throw new Error("Generation ended before the answer request"); })]);
	const nodeId = repo.get(session.id).mainIds[0];
	assert.equal(repo.get(session.id).nodes[0].status, "running");
	assert.equal(old.contentEl.querySelector("[data-answer-id]").dataset.answerId, nodeId);
	return { old, openView, nodeId, finish, calls: pending.calls, loads, storage, session };
}

test("reopening during generation displays progress and the same node's final answer through its subscription", async t => {
	const { old, openView, nodeId, finish, loads } = await startAnswerWithOpenView(t);
	await old.onClose();
	const reopened = await openView();
	const displayed = () => reopened.contentEl.querySelector("[data-answer-id]");
	assert.equal(displayed().dataset.answerId, nodeId);
	assert.match(displayed().querySelector(".reading-answer-content").textContent, /正在生成讲解/);
	await finish();
	assert.equal(displayed().dataset.answerId, nodeId);
	assert.match(displayed().querySelector(".reading-answer-content").textContent, /^Answer \[text-1-0\]\s*$/);
	assert.equal(loads.mock.callCount(), 0);
	await reopened.onClose();
});

test("closing, reopening and closing during generation saves exactly one answer with its original node ID", async t => {
	const { old, openView, nodeId, finish, calls, loads, storage, session } = await startAnswerWithOpenView(t);
	await old.onClose();
	const reopened = await openView();
	assert.equal(reopened.contentEl.querySelector("[data-answer-id]").dataset.answerId, nodeId);
	await reopened.onClose();
	await finish();
	const saved = JSON.parse(await storage.read(session.id));
	assert.equal(calls.answer, 1);
	assert.deepEqual(saved.mainIds, [nodeId]);
	assert.equal(saved.nodes.length, 1);
	assert.equal(saved.nodes[0].id, nodeId);
	assert.equal(saved.nodes[0].status, "done");
	assert.equal(saved.nodes[0].content, "Answer [text-1-0]");
	assert.equal(loads.mock.callCount(), 0);
});

test("closing the last view lets the answer finish on disk and reopen without regeneration", async () => {
	const f = await fixture(), pending = holdAnswer(f);
	const task = f.service.generate(f.session.id, f.id, "background");
	const signal = await pending.started;
	try {
		await viewFor(f).onClose();
		assert.equal(signal.aborted, false, "closing the last view aborted the answer");
	} finally { pending.release(); await task; }
	const restored = new ReadingRepository(f.storage);
	await restored.load();
	assert.equal(restored.get(f.session.id).nodes[0].status, "done");
	f.service.repository = restored;
	assert.match(render(f).text, /Answer \[text-1-0\]/);
	assert.deepEqual(pending.calls, { selection: 1, answer: 1 });
});

test("two retry clicks on the same failed node run one generation", async () => {
	const f = await fixture();
	await assert.rejects(f.service.generate(f.session.id, f.id), e => e === modelError);
	const { retry } = render(f), pending = holdAnswer(f), tasks = [];
	const generate = f.service.generate.bind(f.service);
	f.service.generate = (...args) => { const task = generate(...args); tasks.push(task); return task; };
	retry.onclick(); retry.onclick();
	await pending.started;
	pending.release(); await Promise.all(tasks);
	assert.equal(tasks.length, 2);
	assert.deepEqual(pending.calls, { selection: 1, answer: 1 });
	assert.equal(f.current().status, "done");
});

test("a reloaded or quarantined session discards warnings from its previous in-memory snapshot", async () => {
	const f = await fixture();
	for (const quarantine of [false, true]) {
		f.storage.fail = true;
		await assert.rejects(f.service.generate(f.session.id, f.id), /disk full/);
		assert.match(render(f).text, /终态尚未保存/);
		f.storage.fail = false;
		const original = f.storage.files.get(f.session.id);
		if (quarantine) f.storage.files.set(f.session.id, "{broken");
		await f.repo.load();
		if (quarantine) {
			assert.equal(f.repo.sessions.has(f.session.id), false);
			assert.equal(f.storage.files.get(f.session.id), "{broken");
			f.storage.files.set(f.session.id, original);
			await f.repo.load();
		}
		assert.doesNotMatch(render(f).text, /终态尚未保存/);
	}
});

for (const action of ["stop", "unload workspace"]) {
	test(action + " interrupts the node without a failure event", async () => {
		const f = await fixture(), events = [];
		let begin, signal;
		const started = new Promise(resolve => { begin = resolve; });
		f.backend.complete = req => new Promise((_, reject) => {
			signal = req.signal; begin();
			signal.addEventListener("abort", () => reject(signal.reason), { once: true });
		});
		f.repo.subscribe((id, failure) => { if (failure) events.push(failure); });
		const task = f.service.generate(f.session.id, f.id, "background");
		await started;
		try {
			if (action === "stop") f.service.stop(f.session.id, f.id);
			else await f.service.dispose();
			assert.ok(signal.aborted);
		} finally { if (!signal.aborted) f.service.stop(f.session.id, f.id); await task; }
		assert.equal(f.current().status, "interrupted");
		const saved = JSON.parse(await f.storage.read(f.session.id)).nodes[0];
		assert.equal(saved.status, "interrupted");
		assert.equal(saved.usage.at(-1).state, "interrupted");
		assert.deepEqual(events, []);
	});
}

test("a closing view flushes its draft to disk while dispose waits", async t => {
	const storage = await temporaryFileStorage(), f = await fixture(paperDoc, true, storage);
	const view = viewFor(f);
	view.localDrafts = new Map([[f.session.id + "|main", "尚未防抖保存"]]);
	const notices = t.mock.method(obsidian, "Notice");
	let finish;
	const pending = new Promise(resolve => { finish = resolve; });
	f.service.generateHandler = () => pending;
	const task = f.service.generate(f.session.id, f.id);
	let disposed = false;
	const disposal = f.service.dispose().then(() => { disposed = true; });
	try {
		await view.onClose();
		assert.equal(disposed, false);
		assert.equal(JSON.parse(await storage.read(f.session.id)).ui.drafts.main, "尚未防抖保存");
		assert.equal(notices.mock.callCount(), 0);
	} finally { finish(); await Promise.all([task, disposal]); }
});

test("已知边界：onClose after dispose rejects the draft flush with a Notice and preserves the saved file", async t => {
	const storage = await temporaryFileStorage(), f = await fixture(paperDoc, true, storage);
	await f.repo.transact(f.session.id, s => { s.ui.drafts.main = "已保存"; });
	const saved = await storage.read(f.session.id);
	const view = viewFor(f);
	view.localDrafts = new Map([[f.session.id + "|main", "尚未保存"]]);
	await f.service.dispose();
	const notices = t.mock.method(obsidian, "Notice"), writes = t.mock.method(storage, "write");
	const transact = t.mock.method(f.repo, "transact");
	const unhandled = t.mock.fn();
	process.on("unhandledRejection", unhandled);
	t.after(() => process.off("unhandledRejection", unhandled));
	await view.onClose();
	await tick();
	assert.equal(unhandled.mock.callCount(), 0);
	assert.equal(transact.mock.callCount(), 1);
	await assert.rejects(transact.mock.calls[0].result, e => f.repo.isCloseError(e));
	assert.deepEqual(notices.mock.calls.map(c => c.arguments), [["Error: 阅读会话存储已关闭"]]);
	assert.equal(writes.mock.callCount(), 0);
	assert.equal(await storage.read(f.session.id), saved);
	assert.equal(JSON.parse(saved).ui.drafts.main, "已保存");
});

test("sealed startup recovery rejects without Notices, logs, failure records or corruption reports", async t => {
	const f = await fixture();
	await f.service.dispose();
	const view = viewFor(f);
	view.plugin.getReadingWorkspace = () => f.service;
	const notices = t.mock.method(obsidian, "Notice");
	const logs = ["log", "info", "debug", "warn", "error"].map(name => t.mock.method(console, name, () => {}));
	const failures = [];
	f.repo.subscribe((id, failure) => { if (failure) failures.push(failure); });
	const writes = t.mock.method(f.storage, "write");
	await assert.rejects(view.onOpen(), e => f.repo.isCloseError(e));
	assert.equal(notices.mock.callCount(), 0);
	for (const log of logs) assert.equal(log.mock.callCount(), 0);
	assert.deepEqual(failures, []);
	assert.equal(f.repo.unsavedGenerationErrors.has(f.repo.get(f.session.id)), false);
	assert.equal(f.repo.loadIssues.size, 0);
	assert.deepEqual(f.repo.errors, []);
	assert.equal(writes.mock.callCount(), 0);
});

const { InlinePaperReading: InlineWithCitations } = loadReading("views/inline-paper-reading.ts", { obsidian });

async function answerCallbackFixture(t) {
	const f = await fixture(paperDoc, true);
	const node = f.current();
	Object.assign(node, { title: "Results", content: "Answer [text-1-0]", evidence: [{ ...evidence, start: 0 }] });
	const view = viewFor(f);
	delete view.renderCitations; // Exercise the real citation renderer in both views.
	const controller = new AbortController();
	const pending = [];
	function element(tag) {
		return {
			tagName: tag.toUpperCase(), dataset: {}, children: [], textContent: "", parent: null,
			get isConnected() { return this === root || !!this.parent?.isConnected; },
			appendChild(child) { this.children.push(child); child.parent = this; return child; },
			createEl(tag, options = {}) { const child = this.appendChild(element(tag)); child.textContent = options.text || ""; return child; },
			createDiv() { return this.createEl("div"); },
			remove() { this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; },
			setAttribute() {}, closest() { return null; },
		};
	}
	const root = element("body"), host = root.createDiv();
	const oldDocument = global.document, oldFilter = global.NodeFilter;
	global.NodeFilter = { SHOW_TEXT: 4 };
	global.document = {
		createElement: element,
		createDocumentFragment: () => ({ children: [], append(child) { this.children.push(child); } }),
		createTreeWalker(target) {
			target.access.push("walk citations");
			let text = { data: node.content, parentElement: target, replaceWith(fragment) { target.citation = fragment.children[1]; } };
			return { nextNode() { const next = text; text = null; return next; } };
		},
	};
	t.after(() => {
		if (oldDocument === undefined) delete global.document; else global.document = oldDocument;
		if (oldFilter === undefined) delete global.NodeFilter; else global.NodeFilter = oldFilter;
	});
	t.mock.method(obsidian.MarkdownRenderer, "render", (_app, _markdown, target) => {
		assert.equal(target.isConnected, true, "answer mounted before Markdown render");
		const heading = target.createEl("h2", { text: node.title });
		target.access = [];
		Object.defineProperties(target, {
			firstElementChild: { get() { this.access.push("read heading"); return this.children[0]; } },
			textContent: { set(value) { this.access.push("write fallback"); this.fallback = value; } },
		});
		return new Promise((resolve, reject) => { pending.push({ target, heading, resolve, reject }); });
	});
	const pane = Object.assign(Object.create(InlineWithCitations.prototype), {
		workspace: f.service, key: paper.path, models,
		reader: { options: { signal: controller.signal, document: { files: { en: { text: evidence.text, revision: { digest: paper.fingerprint } } } } } },
		paths: [paper.path], turns: new Map(), answerLayouts: [],
		guideLinks: new Map([[node.id, [{ kind: "text", start: 0, label: evidence.label }]]]),
	});
	return {
		host,
		workspaceAnswer() { view.renderAnswer(host, node); return pending.at(-1); },
		inlineAnswer() { pane.renderThread(host, undefined, view.session, undefined, undefined, node); return pending.at(-1); },
		async closeWorkspace() { await view.onClose(); host.remove(); },
		closeInline() { controller.abort(); host.remove(); },
	};
}

test("closed workspace ignores a late Markdown success", async t => {
	const f = await answerCallbackFixture(t), old = f.workspaceAnswer();
	await f.closeWorkspace();
	assert.equal(old.target.isConnected, false);
	old.resolve(); await tick();
	assert.deepEqual(old.target.access, []);
	assert.equal(old.heading.parent, old.target);
});

test("closed workspace ignores a late Markdown rejection", async t => {
	const f = await answerCallbackFixture(t), old = f.workspaceAnswer();
	await f.closeWorkspace();
	old.reject(new Error("late Markdown failure")); await tick();
	assert.deepEqual(old.target.access, []);
});

test("closed inline reading ignores a late Markdown success", async t => {
	const f = await answerCallbackFixture(t), old = f.inlineAnswer();
	f.closeInline();
	assert.equal(old.target.isConnected, false);
	old.resolve(); await tick();
	assert.deepEqual(old.target.access, []);
});

test("mounted answers still remove duplicate workspace headings and render citations in both views", async t => {
	const f = await answerCallbackFixture(t);
	const workspace = f.workspaceAnswer(), inline = f.inlineAnswer();
	workspace.resolve(); inline.resolve(); await tick();
	assert.equal(workspace.heading.parent, null);
	assert.equal(workspace.target.citation.children[0].textContent, "1");
	assert.equal(inline.target.citation.children[0].textContent, "原文");
	const failed = f.workspaceAnswer();
	failed.reject(new Error("Markdown failure")); await tick();
	assert.equal(failed.target.fallback, "Answer [text-1-0]");
});

test("a replacement workspace answer renders while the late callback leaves the old answer untouched", async t => {
	const f = await answerCallbackFixture(t), old = f.workspaceAnswer();
	for (const article of [...f.host.children]) article.remove();
	const current = f.workspaceAnswer();
	current.resolve(); await tick();
	old.resolve(); await tick();
	assert.equal(f.host.isConnected, true);
	assert.equal(old.target.isConnected, false);
	assert.deepEqual(old.target.access, []);
	assert.equal(current.heading.parent, null);
	assert.equal(current.target.citation.children[0].textContent, "1");
});
