"use strict";
// Memory by default. --files creates a fresh, retained sample under the project's .agent-trash.
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const { loadReading } = require("./reading-test-helpers");
const { TopicSessionStore, TOPIC_DIRECTORY } = loadReading("topic-learning/store.ts");
const { TopicLearningService } = loadReading("topic-learning/service.ts");
const { TopicStudyStore, TOPIC_STUDY_DIRECTORY } = loadReading("topic-learning/study-store.ts");
const { TopicStudyService } = loadReading("topic-learning/study-service.ts");
const { TopicWorkspaceController } = loadReading("topic-learning/workspace.ts");
const { TopicHomeIndex } = loadReading("topic-learning/home-index.ts");

function journal() {
	const files = new Map(), dirs = new Map();
	let version = 0;
	function add(path, directory) {
		const i = path.lastIndexOf("/"), parent = path.slice(0, i), name = path.slice(i + 1);
		if (!dirs.has(parent)) dirs.set(parent, new Map());
		dirs.get(parent).set(name, { name, directory, version: directory ? undefined : String(++version) });
	}
	function change(path, bytes) { files.set(path, Buffer.from(bytes)); add(path, false); }
	return {
		files, change, hidden: new Set(), versions: true,
		async read(path) { return files.get(path) ?? null; },
		async mkdir(path) { add(path, true); },
		async create(path, bytes) { assert(!files.has(path)); change(path, bytes); },
		async list(path, versions) {
			return Array.from(dirs.get(path)?.values() || []).filter(e => !this.hidden.has(path + "/" + e.name))
				.map(e => versions && this.versions ? e : { name: e.name, directory: e.directory });
		},
	};
}

async function seed(io, dense = false) {
	const topics = new TopicLearningService(new TopicSessionStore(io));
	let sequence = 0;
	const sources = async () => Array.from({length:8}, () => {
		const n = ++sequence;
		return { kind:"论文原文", title:"Research sample " + n + " " + "article".repeat(6),
			source:"papers/" + String(n).padStart(64, "0") + "/article.md", digest:"a".repeat(64), at:10, text:"PRIVATE EVIDENCE" };
	});
	const study = new TopicStudyService(new TopicStudyStore(io), topics, dense ? sources : undefined), sessions = [];
	const backend = () => ({ name:"mock", model:"test", complete: async () => JSON.stringify({ title:"模拟", content:"PRIVATE ANSWER" }) });
	for (let i = 0; i < 80; i++) {
		const rev = await topics.createMap("主题 #" + i, dense ? {mode:"vault", papers:[]} : { mode:"selected", papers:["file:Paper-" + i + ".pdf"] },
			!dense && i === 0 ? { quote:"PRIVATE PASSAGE", label:"ExampleSource.md" } : undefined);
		const id = rev.session.id, route = await study.start(id, rev.digest);
		let s = await study.get(id, route);
		for (let n = 0; n < 10; n++) {
			const action = !n ? { kind:"next" } : { kind:"ask", parentId:s.nodes[0].id, question:"追问 " + i + "-" + n, newBranch:true };
			s = (await study.generate(id, route, s.head, action, backend)).study;
		}
		await study.mark(id, route, s.head, s.nodes[0].id, i ? "question" : "revisit");
		sessions.push({ id, route, rev });
	}
	if (dense) assert.equal(sequence, 6400);
	return { topics, study, sessions };
}

async function diskSample(files) {
	const fs = require("node:fs/promises"), path = require("node:path");
	const { FileSourceStorage } = loadReading("sources/storage.ts");
	const parent = path.resolve(__dirname, "..", ".agent-trash");
	await fs.mkdir(parent, { recursive:true });
	if (!((await fs.lstat(parent)).isDirectory()) || await fs.realpath(parent) !== parent) throw Error("Expected a local .agent-trash directory");
	const root = await fs.mkdtemp(path.join(parent, "topic-home-"));
	console.log("Retained file fixture", root);
	const rows = [...files];
	for (const dir of new Set(rows.map(([name]) => path.dirname(name)))) await fs.mkdir(path.join(root,dir), { recursive:true });
	for (let i = 0; i < rows.length; i += 12) {
		await Promise.all(rows.slice(i,i+12).map(([name,bytes]) => fs.writeFile(path.join(root,name),bytes,{flag:"wx"})));
	}
	return new FileSourceStorage(root);
}

// Emulate Obsidian's vault-scoped JSON round trip, without sharing objects between windows.
function vault() {
	return {
		writes: 0, searchLoads: 0,
		loadLocalStorage(key) {
			if (key.endsWith(":search")) { this.searchLoads++; return this.search; }
			return this.key === key ? JSON.parse(this.value) : null;
		},
		saveLocalStorage(key, value) {
			this.writes++;
			if (key.endsWith(":search")) this.search = value;
			else { this.key = key; this.value = JSON.stringify(value); }
		},
	};
}

async function editorReads() {
	const io = journal(), read = io.read;
	let reads = 0;
	io.read = async path => { reads++; return read(path); };
	const topics = new TopicLearningService(new TopicSessionStore(io));
	let revision = await topics.createMap("路线编辑", { mode:"free", papers:[] });
	const id = revision.session.id;
	for (let i = 1; i < 25; i++) {
		revision = await topics.editPlan(id, revision.digest, { ...revision.session.plan,
			modules:[{ ...revision.session.plan.modules[0], question:"问题 " + i }] });
	}
	const editor = new TopicWorkspaceController(topics, () => {});
	await editor.refresh();
	await editor.select(id);
	editor.draft.intent.goal = "新目标";
	reads = 0;
	await editor.saveIntent();
	assert.equal(editor.history.revisions.length, 26, editor.message);
	assert.equal(reads, 2, "read only the new revision and its marker");
	const clean = structuredClone(editor.history);
	editor.current.session.intent.goal = "caller mutation";
	assert.deepEqual(await topics.store.read(id), clean);
	for (const ext of [".json", ".ready"]) {
		const path = [...io.files.keys()].find(p => p.endsWith(ext)), bytes = io.files.get(path);
		const broken = Buffer.from(bytes); broken[0] ^= 1; io.change(path, broken);
		const failed = await topics.store.read(id);
		assert(failed.errors.length && !failed.current);
		failed.revisions[0].session.intent.goal = "failed history mutation";
		io.change(path, bytes);
		assert.deepEqual(await topics.store.read(id), clean);
	}
	const other = new TopicLearningService(new TopicSessionStore(io));
	await other.editIntent(id, clean.current.digest, { ...clean.current.session.intent, goal:"其他窗口" });
	await editor.refresh();
	assert(editor.stale);
	assert.equal(editor.current.session.intent.goal, "其他窗口");
	io.versions = false;
	reads = 0;
	await editor.refresh();
	assert.equal(reads, 54, "without versions every revision and marker must be checked");
}

(async () => {
	const memory = journal(), { topics, study, sessions } = await seed(memory);
	const disk = process.argv[2] === "--files";
	const local = vault();
	let io = disk ? await diskSample(memory.files) : memory;
	const metrics = [], reads = [];
	let lists, entries, start, first;
	const counted = {
		async read(name, limit) { reads.push(name); return io.read(name, limit); },
		async list(...args) { lists++; const result = await io.list(...args); entries += result.length; return result; },
	};
	function open(storage = local) {
		const c = new TopicWorkspaceController(new TopicLearningService(new TopicSessionStore(counted)), () => {
			if (c.loadingTotal && !first) {
				assert.equal(c.page("").count, c.total);
				assert.equal(c.page("","question").count + c.page("","revisit").count, c.reviewCount);
				first = { count:c.total, ms:Math.round(performance.now()-start) };
			}
		}, new TopicStudyStore(counted), storage);
		return c;
	}
	async function refresh(c, state) {
		lists = entries = reads.length = 0; first = undefined; start = performance.now();
		await c.refresh();
		assert.equal(c.message, ""); assert(!c.busy && !c.loadingTotal);
		if (state) metrics.push({ state, reads:reads.length, lists, entries, first, ms:Math.round(performance.now()-start) });
		return c;
	}

	const initial = await refresh(open(), "cold");
	assert.equal(reads.length, 3680); assert(first && first.count < initial.total);
	assert.equal(initial.total,80); assert.equal(initial.items.length,40);
	assert.equal(initial.reviewCount,80); assert.equal(local.writes,1);
	assert.doesNotMatch(local.value, /private passage|private answer|参考选段/i);
	await refresh(initial, "refresh"); assert.equal(reads.length,0);
	const legacy = JSON.parse(local.value);
	local.value = JSON.stringify({ version:2, digest:legacy.digest, payload:legacy.payload });
	const warm = await refresh(open(), "reopen");
	assert.equal(reads.length,0); assert.equal(local.writes,1);
	assert.deepEqual(warm.page(""), initial.page(""));
	assert.deepEqual(warm.reviewQueue(), initial.reviewQueue());
	const { id, route } = sessions[0];
	assert(!warm.items.some(item => item.id === id));
	for (const query of ["paper-0.pdf","ExampleSource.md"]) assert.equal(warm.page(query,"revisit").items[0].id, id);
	assert.equal(warm.page("追问 0-9").items[0].id,id);
	assert.equal(warm.page("追问 0-9","revisit").count,0,"a mark on another node must not satisfy a question query");
	assert.equal(warm.page("","question").count,79);
	console.log(JSON.stringify(metrics));
	if (disk) { console.log("TOPIC_HOME_FILE_PERFORMANCE_OK"); return; }

	await editorReads();
	// A second window appends one mark and edits another topic. Nothing else should be replayed.
	const before = await study.get(id,route);
	await study.mark(id,route,before.head,before.nodes[0].id,"understood");
	const changed = await refresh(open());
	assert.equal(reads.length,46); assert(reads.every(p => p.startsWith(TOPIC_STUDY_DIRECTORY+"/"+id+"/"+route+"/")));
	assert.equal(changed.items[0].id,id); assert.equal(changed.reviewCount,79);
	const other = sessions[1];
	await topics.editIntent(other.id,other.rev.digest,{ topic:"新的主题",goal:"修改目标",background:"" });
	const edited = await refresh(open());
	assert.equal(reads.length,4); assert(reads.every(p=>p.startsWith(TOPIC_DIRECTORY+"/"+other.id+"/")));
	assert.equal(edited.page("修改目标","draft").items[0].id, other.id);
	await edited.select(id);
	assert(edited.current.session.intent.goal.includes("PRIVATE PASSAGE"), "editing reads the full session");
	edited.draft.intent.goal = "未保存输入";
	await refresh(edited);
	assert(edited.dirty); assert.equal(edited.draft.intent.goal,"未保存输入");

	// Damaged content and publication markers must invalidate cached summaries independently.
	for (const root of [TOPIC_DIRECTORY, TOPIC_STUDY_DIRECTORY]) {
		for (const ext of [".json",".ready"]) {
			const target = sessions[2].id;
			const path = [...io.files.keys()].find(p=>p.startsWith(root+"/"+target+"/") && p.endsWith(ext));
			const bytes = io.files.get(path), broken = Buffer.from(bytes);
			broken[0] ^= 1; io.change(path,broken);
			const c = await refresh(open()), item = c.page(target).items[0];
			assert(reads.includes(path)); assert.match(item.status,/需处理/);
			if (root === TOPIC_STUDY_DIRECTORY) {
				assert.equal(c.page("追问 2-9").count,0);
				assert(!c.reviewQueue().some(r=>r.topicId===target));
			}
			io.change(path,bytes);
			assert.equal((await refresh(open())).page(target).items[0].status,"路线已确认");
		}
	}
	// Removal of a route must also roll its activity date back to the session's own date.
	io.hidden.add(TOPIC_STUDY_DIRECTORY+"/"+id+"/"+route);
	const rolled = await refresh(open());
	assert.equal(rolled.page(id).items[0].updatedAt, sessions[0].rev.session.updatedAt);
	assert.equal(rolled.page("追问 0-9").count,0);
	io.hidden.add(TOPIC_DIRECTORY+"/"+other.id);
	assert.equal((await refresh(open())).total,79);

	const expected = [...memory.files.keys()].filter(path =>
		!path.includes("/"+other.id+"/") && !path.startsWith(TOPIC_STUDY_DIRECTORY+"/"+id+"/")).length;
	local.value = local.value.replace("主题 #3", "错误标题");
	const rebuilt = await refresh(open());
	assert.equal(reads.length,expected); assert.equal(rebuilt.page("错误标题").count,0);
	assert.equal((await refresh(open())).total,79); assert.equal(reads.length,0);
	const unavailable = { loadLocalStorage(){ throw Error("unavailable"); }, saveLocalStorage(){ throw Error("quota"); } };
	assert.equal((await refresh(open(unavailable))).total,79); assert.equal(reads.length,expected);
	const bounded = new TopicHomeIndex(vault());
	bounded.save([{...rebuilt.items[0], goal:"x".repeat(600000)},rebuilt.items[1]]);
	assert.deepEqual(bounded.load().map(row=>row.id),[rebuilt.items[1].id]);
	const longText = "x".repeat(600000);
	bounded.save([{...rebuilt.items[0], search:longText},rebuilt.items[1]]);
	const both = bounded.load();
	assert.equal(both.length, 2); assert.equal(bounded.searchText(both[0].search), longText);
	assert.equal(bounded.searchText(both[1].search), rebuilt.items[1].search);
	io.versions = false;
	const fallback = await refresh(open());
	assert.equal(reads.length,expected);
	await refresh(fallback); assert.equal(reads.length,expected);

	io = journal();
	const dense = await seed(io, true), storage = vault();
	const cold = await refresh(open(storage), "dense-cold");
	assert.equal(reads.length, 3680); assert(first && first.count < 80);
	const payload = JSON.parse(storage.value).payload, cached = JSON.parse(payload);
	assert.equal(cached.length, 80);
	assert.doesNotMatch(payload, /research sample|private evidence|private answer/i);
	assert(payload.length + storage.search.length <= 512 * 1024);
	await refresh(cold, "dense-refresh"); assert.equal(reads.length, 0);
	const reopened = await refresh(open(storage), "dense-reopen");
	assert.equal(reads.length, 0); assert(first && first.count < 80);
	assert.equal(reopened.total, 80); assert.equal(reopened.reviewCount, 80);
	assert.deepEqual(reopened.reviewQueue(), cold.reviewQueue());
	assert.equal(reopened.page("", "question").count, 79);
	assert.equal(storage.searchLoads, 0, "sort, filters and review do not load long search terms");
	const oldest = dense.sessions[0], query = "Research sample 1 article";
	assert(!reopened.items.some(item => item.id === oldest.id));
	const searchStart = performance.now(), found = reopened.page(query, "revisit");
	const searchMs = Math.round(performance.now() - searchStart);
	assert.equal(found.items[0].id, oldest.id); assert.equal(found.items[0].match.route, oldest.route);
	assert.equal(reopened.page(query, "question").count, 0);
	assert.equal(reopened.page("private evidence").count, 0);
	assert.equal(reopened.page("Research sample 6400 article").items[0].id, dense.sessions[79].id);
	assert.equal(storage.searchLoads, 1); assert.equal(reads.length, 0);
	console.log(JSON.stringify({ dense:metrics.slice(-3), searchMs, listChars:payload.length, searchChars:storage.search.length }));

	// A damaged search block cannot suppress a hit or force a full rebuild on open.
	const blocks = JSON.parse(storage.search);
	const key = cached.find(row => row.id === oldest.id).activity[0].search.digest;
	blocks[key] = blocks[Object.keys(blocks).find(k => k !== key)];
	storage.search = JSON.stringify(blocks);
	const repaired = await refresh(open(storage));
	assert.equal(reads.length, 0); assert.equal(repaired.reviewCount, 80);
	assert(repaired.page(query).pending);
	await new Promise(resolve => setImmediate(resolve));
	assert(!repaired.busy); assert.equal(repaired.page(query).items[0].id, oldest.id);
	assert.equal(reads.length, 44);
	assert(reads.every(p => p.startsWith(TOPIC_STUDY_DIRECTORY + "/" + oldest.id + "/" + oldest.route + "/")));
	const recovered = await refresh(open(storage));
	assert.equal(recovered.page(query).items[0].id, oldest.id); assert.equal(reads.length, 0);
	const prior = await dense.study.get(oldest.id, oldest.route);
	await dense.study.mark(oldest.id, oldest.route, prior.head, prior.nodes[0].id, "understood");
	const beforeUpdate = storage.searchLoads;
	const updated = await refresh(open(storage));
	assert.equal(reads.length, 46); assert.equal(updated.reviewCount, 79);
	assert.equal(storage.searchLoads, beforeUpdate, "updating a mark alone must not read the search store");
	assert.equal(updated.page(query, "revisit").count, 0); assert.equal(updated.page(query).items[0].id, oldest.id);
	console.log("TOPIC_HOME_PERFORMANCE_OK");
})().catch(error => { console.error(error); process.exitCode=1; });
