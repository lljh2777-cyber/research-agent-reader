"use strict";
// Run via the Obsidian CLI in a test vault. See docs/topic-study-performance.md.
// Only the two synthetic fixture directories are read. Index and cancellation writes stay in memory.
const path = require("node:path");
const fs = require("node:fs");
const assert = require("node:assert/strict");

function sample(name, prefix) {
	const parent = path.resolve(__dirname, "..", ".agent-trash");
	assert.match(name, new RegExp("^" + prefix + "[a-zA-Z0-9]+$"));
	const root = path.join(parent, name);
	assert.equal(fs.realpathSync(root), root);
	return root;
}

function overlay(source) {
	const writes = new Map();
	return {
		reads: 0,
		async mkdir() {},
		async create(file, bytes) {
			assert(!writes.has(file));
			writes.set(file, Buffer.from(bytes));
		},
		async read(file, limit) {
			if (writes.has(file)) return writes.get(file);
			this.reads++;
			return source.read(file, limit);
		},
		async list(folder, versions) {
			const entries = await source.list(folder, versions);
			for (const name of writes.keys()) if (path.posix.dirname(name) === folder)
				entries.push({ name: path.posix.basename(name), directory: false, version: "sample" });
			return entries;
		},
	};
}

module.exports = async function benchmark(app, vaultName, historyName, mapName) {
	assert.equal(app.vault.getName(), vaultName);
	const historyRoot = sample(historyName, "topic-home-");
	const mapRoot = sample(mapName, "rar-topic-performance-");
	const factory = app.viewRegistry.getViewCreatorByType("research-topic-learning");
	const plugin = app.plugins.plugins["research-agent-reader"];
	const topics = plugin.getTopicLearning(), studies = plugin.getTopicStudy();
	const Files = topics.store.storage.constructor;
	const cache = new Map();
	const index = {
		loadLocalStorage: key => cache.has(key) ? JSON.parse(cache.get(key)) : null,
		saveLocalStorage: (key, value) => cache.set(key, JSON.stringify(value)),
	};
	const leaf = app.workspace.openPopoutLeaf({ size: { width: 1120, height: 800 } });
	try {
		const win = leaf.getContainer().win;
		const now = () => win.performance.now();
		const elapsed = t => Math.round(now() - t);
		const frame = () => new Promise((resolve, reject) => {
			const timeout = setTimeout(() => reject(Error("QA window stopped painting")), 5000);
			win.requestAnimationFrame(() => { clearTimeout(timeout); resolve(); });
		});
		async function waitFor(test, label) {
			const start = now();
			while (!test()) {
				if (elapsed(start) > 20000 || win.closed) throw Error("Timed out: " + label);
				await frame();
			}
		}
		await waitFor(() => win.document.visibilityState === "visible", "visible QA window");
		await frame();
		const View = factory(leaf).constructor;
		async function measure(root, run) {
			const io = overlay(new Files(root));
			const t = new topics.constructor(new topics.store.constructor(io));
			const s = new studies.constructor(new studies.store.constructor(io), t);
			const host = { getTopicLearning: () => t, getTopicStudy: () => s, getTopicLayout: () => "side", getTopicModels: () => [] };
			const v = new View(leaf, host);
			v.persist = v.map.persist = () => {};
			v.controller.index.storage = index;
			const el = v.contentEl;
			const mount = win.document.body.createDiv("workspace-leaf-content");
			mount.style.cssText = "position:fixed;inset:0;z-index:1000;pointer-events:none;background:var(--background-primary)";
			mount.dataset.type = "research-topic-learning";
			mount.appendChild(el);
			try {
				await frame();
				return await run(v, el, io, s.store);
			} finally {
				await v.onClose();
				mount.detach();
			}
		}
		async function home(v, el, io) {
			const start = now();
			await v.onOpen();
			const ready = v.setState({ screen: "home" });
			await frame();
			const first = () => el.querySelector('[data-topic-action="open-map"]');
			const review = () => el.querySelector('[data-topic-action="review-queue"]');
			const timing = {};
			await waitFor(() => {
				const input = el.querySelector('[data-topic-field="question"]');
				if (input && !input.readOnly && input.offsetWidth) timing.input ??= elapsed(start);
				const row = first();
				if (row?.offsetWidth) {
					assert(!row.disabled, "Verified history is visible but still blocked");
					timing.visible ??= elapsed(start);
					if (!row.disabled) timing.open ??= elapsed(start);
				}
				return timing.open !== undefined && !review().disabled && v.controller.total === 80;
			}, "history and review");
			await ready;
			timing.ready = elapsed(start);
			assert.equal(v.controller.reviewCount, 80);
			const search = el.querySelector('[data-topic-field="history-search"]');
			const query = now();
			search.value = "追问 0-9";
			search.dispatchEvent(new win.Event("input"));
			await frame();
			assert.equal(el.querySelectorAll('[data-topic-action="open-map"]').length, 1);
			assert.match(first().textContent, /主题 #0/);
			timing.search = elapsed(query);
			const queue = now();
			review().click();
			await frame();
			assert(el.querySelector(".rar-review-list")?.offsetWidth);
			timing.review = elapsed(queue);
			return { ...timing, reads: io.reads };
		}
		async function map(v, el, io, store) {
			const [topicId] = await v.controller.service.store.list();
			const [route] = await store.list(topicId);
			const start = now();
			await v.setState({ screen: "map", study: { topicId, route } });
			await frame();
			const c = v.studyController;
			assert.equal(c.study?.nodes.length, 101);
			const box = el.querySelector(".rar-study-map-scroll");
			assert(box?.offsetHeight > 0 && box.scrollHeight > box.clientHeight);
			const open = elapsed(start), reads = io.reads;
			const frames = [];
			for (let i = 1; i <= 60; i++) {
				const before = now();
				box.scrollTop = (box.scrollHeight - box.clientHeight) * i / 60;
				await frame();
				frames.push(now() - before);
			}
			assert(box.scrollTop > 0);
			frames.sort((a,b) => a-b);
			let requested = false, aborted = false;
			const generating = c.generate({ kind: "ask", question: "取消响应", parentId: c.study.nodes[0].id, newBranch: true },
				() => ({ name: "mock", model: "test", complete: ({ signal }) => new Promise((_, reject) => {
					signal.addEventListener("abort", () => { aborted = true; reject(signal.reason); }, { once: true });
					requested = true;
				}) }));
			try {
				await waitFor(() => requested || !c.busy, "simulated generation");
				assert(requested);
				const cancel = now();
				el.querySelector('[data-study-action="cancel"]').click();
				assert(aborted);
				const signal = elapsed(cancel);
				const node = await generating;
				await frame();
				assert.equal(node?.status, "cancelled");
				assert(!c.busy);
				return { open, reads, p50: Math.round(frames[29]), p95: Math.round(frames[56]), signal, cancel: elapsed(cancel) };
			} finally { c.cancel(); }
		}
		const output = {};
		for (const pass of ["cold", "warm"]) {
			output[pass] = { home: await measure(historyRoot, home), map: await measure(mapRoot, map) };
			assert.equal(output[pass].home.reads, pass === "cold" ? 3680 : 0);
			assert.equal(output[pass].map.reads, 406);
		}
		return JSON.stringify(output);
	} finally { leaf.detach(); }
};
