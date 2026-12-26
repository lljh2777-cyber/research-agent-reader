"use strict";
// The default is memory-only. --files uses a fresh, retained journal under the given fixture directory.
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { loadReading } = require("./reading-test-helpers");
const { TopicSessionStore } = loadReading("topic-learning/store.ts");
const { TopicLearningService } = loadReading("topic-learning/service.ts");
const { TopicStudyStore } = loadReading("topic-learning/study-store.ts");
const { TopicStudyService } = loadReading("topic-learning/study-service.ts");
const { TopicStudyController } = loadReading("topic-learning/study-workspace.ts");

function journal() {
	const files = new Map(), dirs = new Set(), versions = new Map();
	let revision = 0;
	const change = (path, bytes) => { files.set(path, Buffer.from(bytes)); versions.set(path, String(++revision)); };
	return {
		files, change, reads: 0, lists: 0, entries: 0,
		async read(path) { this.reads++; return files.get(path) || null; },
		async mkdir(path) { dirs.add(path); },
		async create(path,bytes) { assert(!files.has(path)); change(path,bytes); },
		async list(root, withVersions) {
			this.lists++;
			const prefix = root + "/";
			const result = [...dirs,...files.keys()].filter(p => p.startsWith(prefix) && !p.slice(prefix.length).includes("/"))
				.map(p => ({ name:p.slice(prefix.length), directory:dirs.has(p), version:withVersions ? versions.get(p) : undefined }));
			this.entries += result.length;
			return result;
		},
	};
}

async function diskJournal(parent) {
	const fs = require("node:fs/promises"), path = require("node:path");
	const { FileSourceStorage } = loadReading("sources/storage.ts");
	const root = await fs.mkdtemp(path.join(path.resolve(parent),"rar-topic-performance-"));
	console.log("Retained file fixture",root);
	const io = new FileSourceStorage(root);
	return {
		reads:0,lists:0,entries:0,
		create: io.create.bind(io), mkdir: io.mkdir.bind(io),
		read(...args) { this.reads++; return io.read(...args); },
		async list(...args) { this.lists++; const rows = await io.list(...args); this.entries += rows.length; return rows; },
	};
}

(async () => {
	const storage = process.argv[2] === "--files" ? await diskJournal(process.argv[3]) : journal();
	const topics = new TopicLearningService(new TopicSessionStore(storage));
	const scope = {mode:"free", papers:[]}, rev = await topics.createMap("活动记录",scope), id = rev.session.id;
	const store = new TopicStudyStore(storage), service = new TopicStudyService(store,topics), route = await service.start(id,rev.digest);
	let first, last;
	const c = new TopicStudyController(service, () => {}, live => { if (live.phase === "streaming") first = performance.now(); });
	const backend = () => ({name:"mock",model:"short",topicStreaming:true,async complete(req) {
		const answer = "# 模拟\n\n固定短回答";
		req.onDelta(answer); last = performance.now(); return answer;
	}});
	await c.open(id,route);
	await c.generate({kind:"next"}, backend);
	const metrics = [];
	for (let count=1; count<=100; count++) {
		const action = {kind:"ask",parentId:c.study.nodes[0].id,question:"追问 " + count,newBranch:true};
		storage.reads = storage.lists = storage.entries = 0;
		const start = performance.now();
		await c.generate(action,backend);
		const finish = performance.now();
		assert.equal(c.study.nodes.length,count+1,c.message);
		assert.equal(c.selected.status,"done");
		assert.equal(c.busy,false);
		assert.equal(storage.reads,4,"only the two new records and their ready markers should be read");
		assert.equal(storage.lists,5);
		if ([1,20,50,100].includes(count)) metrics.push({
			nodes:count,reads:storage.reads,lists:storage.lists,entries:storage.entries,
			firstDeltaMs:+(first-start).toFixed(2),afterDeltaMs:+(finish-last).toFixed(2),
		});
	}
	console.log(JSON.stringify(metrics));
	const snapshot = await store.read(id,route), expected = structuredClone(snapshot);
	snapshot.study.nodes[0].content = "caller mutation";
	snapshot.commits[0].event.session.intent.topic = "mutated";
	snapshot.study.nodes[0].attempts[0].result.content = "changed result";
	snapshot.study.graph.branches[0].nodeIds.push("changed branch");
	assert.deepEqual(await store.read(id,route),expected);
	assert.deepEqual(await new TopicStudyStore(storage).read(id,route),expected);
	const { stamp } = await store.readForList(id,route);
	assert(stamp);
	const freshStore = new TopicStudyStore(storage);
	storage.reads = 0;
	assert.equal(await freshStore.readForList(id,route,stamp),undefined);
	assert.equal(storage.reads,0);
	if (!storage.change) { console.log("TOPIC_STUDY_FILE_PERFORMANCE_OK"); return; }
	for (const ext of [".json",".ready"]) {
		const path = [...storage.files.keys()].find(p=>p.includes("topic-learning-dialogues/") && p.endsWith(ext));
		const old = storage.files.get(path), damaged = Buffer.from(old);
		damaged[0] ^= 1; storage.change(path,damaged);
		await assert.rejects(store.readForList(id,route,stamp));
		assert((await store.read(id,route)).errors.length);
		await assert.rejects(service.generate(id,route,expected.study.head,{kind:"next"},backend),/校验|核验|标记|JSON|无效|不一致/);
		storage.change(path,old);
		assert.deepEqual(await store.read(id,route),expected);
	}
	// Without version support a store must verify bytes every time.
	const list = storage.list.bind(storage);
	storage.list = root => list(root,false);
	storage.reads = 0;
	assert.deepEqual(await store.read(id,route),expected);
	assert.equal(storage.reads,expected.commits.length*2);
	await routePicker(backend);
	console.log("TOPIC_STUDY_PERFORMANCE_OK");
})().catch(error => { console.error(error); process.exitCode=1; });

async function routePicker(backend) {
	const io = journal(), topics = new TopicLearningService(new TopicSessionStore(io));
	let rev = await topics.createMap("多路线", { mode:"free", papers:[] });
	const id = rev.session.id, routes = [], service = new TopicStudyService(new TopicStudyStore(io), topics);
	for (let i = 0; i < 8; i++) {
		if (i) {
			rev = await topics.editPlan(id, rev.digest, { ...rev.session.plan, modules:[{ ...rev.session.plan.modules[0], question:"单元问题 " + i }] });
			rev = await topics.confirmPlan(id, rev.digest);
		}
		const route = await service.start(id, rev.digest);
		routes.push(route);
		let study = await service.get(id, route);
		for (let j = 0; j < 10; j++) {
			const action = j ? { kind:"ask", parentId:study.nodes[0].id, question:"追问 " + j, newBranch:true } : { kind:"next" };
			study = (await service.generate(id, route, study.head, action, backend)).study;
		}
	}
	const c = new TopicStudyController(new TopicStudyService(new TopicStudyStore(io), topics), () => {});
	const target = routes.sort()[0];
	io.reads = io.lists = 0;
	const read = io.read.bind(io);
	let active = 0, peak = 0;
	io.read = async path => {
		peak = Math.max(peak, ++active);
		try { return await read(path); } finally { active--; }
	};
	await c.open(id, target);
	assert(peak > 1 && peak <= 4, "parallel reads must stay bounded on cold open");
	assert.equal(c.study.nodes.length, 10, c.message);
	assert.equal(io.reads, 42); assert.equal(io.lists, 1); assert.deepEqual(c.routes, []);
	io.reads = io.lists = 0;
	await c.refresh();
	assert.equal(io.reads, 0); assert.equal(io.lists, 1);
	const clone = global.structuredClone;
	let fullCopies = 0;
	global.structuredClone = (value, ...args) => {
		if (value?.study?.nodes || value?.nodes) fullCopies++;
		return clone(value, ...args);
	};
	try {
		await c.generate({ kind:"ask", parentId:c.study.nodes[0].id, question:"更多细节", newBranch:true }, backend);
		assert.equal(c.study.nodes.length, 11, c.message);
		assert(fullCopies <= 2, "only the input and final public snapshots need a deep copy");
	} finally { global.structuredClone = clone; }
	await c.open(id, "");
	assert.deepEqual(c.routes.map(r => r.digest), routes);
	assert(c.routes.every(r => r.title === "多路线"));
	await c.open(id, c.routes[1].digest);
	assert.equal(c.study.routeDigest, routes[1]); assert.deepEqual(c.routes, []);
	const list = io.list.bind(io);
	io.list = root => list(root, false);
	io.reads = 0;
	await c.refresh();
	assert.equal(io.reads, 42, "without versions only the chosen route is reverified");
	// Several damaged events may finish out of order. Report every error, deterministically.
	const broken = [...io.files.keys()].filter(p => p.includes("/" + target + "/") && p.endsWith(".ready")).sort().slice(0, 3);
	for (const path of broken) io.change(path, Buffer.from("0".repeat(64)));
	io.read = async path => {
		if (path === broken[0]) await new Promise(resolve => setImmediate(resolve));
		return read(path);
	};
	const damaged = await c.service.store.read(id, target);
	assert.equal(damaged.study, undefined);
	assert.deepEqual(damaged.errors.map(e => e.split("：")[0]), broken.map(path => path.split("/").at(-1).slice(0, -6)));
}
