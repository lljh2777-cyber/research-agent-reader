"use strict";
const assert = require("node:assert/strict"), fs = require("node:fs/promises"), path = require("node:path"), os = require("node:os");
const load = require("../scripts/load-storage-validator.cjs"), { validateStorageSnapshot, FileSourceStorage } = load();
const { fixture } = require("./storage-validation-fixtures.cjs"), { rehearse, readBundle } = require("../scripts/storage-rehearsal.cjs");
const { loadReading } = require("./reading-test-helpers"), { draftRevision } = loadReading("curation/draft-store.ts");
const bytes = v => Buffer.from(JSON.stringify(v)), read = (map, p) => JSON.parse(map.get(p).toString());
let count = 0;
async function test(name, run) { await run(); count++; console.log("PASS storage validation: " + name); }
(async () => {
	const f = await fixture(), root = await fs.mkdtemp(path.join(os.tmpdir(), "rar-r42-validation-")), source = path.join(root, "vault"), pluginDir = ".obsidian/plugins/research-agent-reader";
	const original = [...f.files].map(([p, b]) => [p, Buffer.from(b)]), clean = await validateStorageSnapshot(f.files, f.inbound);
	await test("all candidate families use production validators and leave source bytes unchanged", async () => {
		assert.deepEqual(clean.issues, []); assert.equal(clean.summary.invalid, 0);
		for (const kind of ["reading", "paper-history", "assistant", "curation-review", "curation-revision", "draft-history", "page-plan", "topic-history", "topic-dialogue", "answer-excerpt"]) assert.ok(clean.checks.some(c => c.kind === kind), kind);
		assert.deepEqual([...f.files], original); assert.doesNotMatch(JSON.stringify(clean), /PRIVATE_MEMO|PRIVATE_DRAFT|PRIVATE_QUESTION|PRIVATE_ANSWER|PRIVATE_REVISION/); assert.equal(clean.migrationExecutable, false);
	});
	await test("syntactically valid JSON with wrong version or filename identity fails", async () => {
		const map = new Map(f.files), p = `reading-sessions/${f.session.id}.json`, raw = read(map, p); raw.version = 99; map.set(p, bytes(raw));
		const audit = await validateStorageSnapshot(map, f.inbound); assert.ok(audit.checks.some(c => c.key === p && c.status === "invalid")); assert.ok(audit.issues.some(i => i.code === "RECORD_DEPENDENCY_UNAVAILABLE"));
		raw.version = 1; raw.id = "r-" + "f".repeat(36); map.set(p, bytes(raw)); assert.ok((await validateStorageSnapshot(map)).summary.invalid);
	});
	await test("equal saved marker and digest cannot hide tampered paper contents", async () => {
		const map = new Map(f.files), p = `paper-records/${f.paper.record.paperId}/${f.paper.revisionId}.json`, raw = read(map, p); raw.record.title = "tampered"; map.set(p, bytes(raw));
		assert.ok((await validateStorageSnapshot(map)).checks.some(c => c.kind === "paper-history" && c.status === "invalid"));
	});
	await test("missing parents and divergent draft heads fail production history checks", async () => {
		for (const parent of ["f".repeat(64), f.draft.digest]) {
			const map = new Map(f.files), extra = draftRevision({ ...f.draft.draft, body: "Alternate" }, parent), root = `knowledge-drafts/${extra.draft.id}/`;
			map.set(root + extra.digest + ".json", bytes(extra)); map.set(root + extra.digest + ".ready", Buffer.from(extra.digest));
			if (parent === f.draft.digest) { const sibling = draftRevision({ ...f.draft.draft, body: "Sibling" }, parent); map.set(root + sibling.digest + ".json", bytes(sibling)); map.set(root + sibling.digest + ".ready", Buffer.from(sibling.digest)); }
			assert.ok((await validateStorageSnapshot(map)).checks.some(c => c.kind === "draft-history" && c.status === "invalid"));
		}
	});
	await test("topic dialogues require the saved route revision, not just a directory", async () => {
		const map = new Map([...f.files].filter(([p]) => !p.startsWith("topic-learning-sessions/")));
		assert.ok((await validateStorageSnapshot(map)).checks.some(c => c.kind === "topic-dialogue" && c.status === "invalid"));
	});
	await test("curation undo/writes and completed page markers are verified", async () => {
		const map = new Map(f.files), p = `knowledge-reviews/revisions/${f.prepared.plan.id}.json`, r = read(map, p);
		r.writes[0].after += " forged"; r.writes[0].afterHash = require("node:crypto").createHash("sha256").update(r.writes[0].after).digest("hex"); map.set(p, bytes(r));
		map.set(`knowledge-pages/${f.draft.draft.id}.complete`, Buffer.from("f".repeat(64)));
		const audit = await validateStorageSnapshot(map); for (const kind of ["curation-revision", "page-plan"]) assert.ok(audit.checks.some(c => c.kind === kind && c.status === "invalid"));
	});
	await test("incoming answer excerpts and assistant actions require actual source nodes", async () => {
		const map = new Map(f.files), p = `reading-sessions/${f.session.id}.json`, s = read(map, p); s.nodes = []; s.mainIds = []; s.branches = []; map.set(p, bytes(s));
		const audit = await validateStorageSnapshot(map, f.inbound); assert.ok(audit.issues.some(i => i.key.startsWith("vault:") && i.code === "ANSWER_NODE_MISSING"));
		assert.ok(audit.issues.some(i => i.key.startsWith("reading-assistant-runs/") && i.code === "ANSWER_NODE_MISSING"));
	});
	await test("incomplete records remain visible, and unknown payloads are not ignored", async () => {
		const map = new Map([...f.files].filter(([p]) => !p.endsWith(".complete"))); map.set("reading-sessions/unknown.pending", Buffer.from("partial"));
		const audit = await validateStorageSnapshot(map); assert.ok(audit.issues.some(i => i.code === "UNFINISHED_PAGE_RETAINED")); assert.ok(audit.checks.some(c => c.kind === "unsupported"));
	});
	const put = async (p, b) => { await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, b, { flag: "wx" }); };
	await put(path.join(source, pluginDir, "manifest.json"), bytes({ id: "research-agent-reader", version: "0.81.1" }));
	await put(path.join(source, pluginDir, "data.json"), bytes({ settings: { apiKey: "PRIVATE_TOKEN" }, querySessions: [{ body: "PRIVATE_QUESTION" }] }));
	for (const [p, b] of f.files) await put(path.join(source, pluginDir, p), b);
	for (const [p, b] of f.inbound) await put(path.join(source, p), b);
	for (const [p, text] of f.vault) await put(path.join(source, p), text);
	const saved = await Promise.all([...f.files.keys(), "data.json"].map(async p => { const full = path.join(source, pluginDir, p); return { p, raw: await fs.readFile(full), stat: await fs.stat(full) }; }));
	const out = path.join(root, "retained-copy");
	await test("new private copy restores in a fresh process with byte-preserved source and no settings", async () => {
		const result = await rehearse({ vault: source, pluginDir, outputDir: out }); assert.equal(result.copied, true); assert.equal(result.freshProcessReadEquivalent, true); assert.equal(result.validation.issues, 0); assert.equal(result.unmovedDependencyIssues, 0);
		assert.deepEqual((await readBundle(out)).audit, clean);
		for (const entry of saved) { const p = path.join(source, pluginDir, entry.p); assert.deepEqual(await fs.readFile(p), entry.raw); const stat = await fs.stat(p); assert.equal(stat.mtimeMs, entry.stat.mtimeMs); assert.equal(stat.ctimeMs, entry.stat.ctimeMs); }
		await assert.rejects(fs.stat(path.join(out, "records/data.json")), { code: "ENOENT" });
		await assert.rejects(rehearse({ vault: source, pluginDir, outputDir: out }), { code: "EEXIST" });
		await assert.rejects(rehearse({ vault: source, pluginDir, outputDir: path.join(source, "bad-output") }), /OUTSIDE_VAULT/);
	});
	await test("missing sources preserve readable history and report broken jumps without leaking settings", async () => {
		const vault = path.join(root, "history-vault"), plugin = path.join(vault, pluginDir), outputDir = path.join(root, "history-copy");
		const outputPath = "task-output/dashboard-runs/demo.json", answerPath = "task-output/query-answers/query-1/message-1.md";
		const data = { settings: { libraryDirectories: { notes: "Notes" }, apiKey: "PRIVATE_KEY" },
			querySessions: [{ id: "query-1", messages: [{ id: "message-1", role: "assistant", content: "PRIVATE_", contentLength: 14, vaultSources: [{ path: "Lost/query.md" }] }] }],
			taskRuns: [{ id: "demo", outputPath, executionConfig: { token: "PRIVATE_CONFIG" }, artifacts: { filesWritten: ["Lost/output.md"] } }] };
		await put(path.join(plugin, "manifest.json"), bytes({ id: "research-agent-reader", version: "0.81.1" }));
		await put(path.join(plugin, "data.json"), bytes(data));
		await put(path.join(plugin, outputPath), bytes({ schema_version: 2, run_id: "demo", output: "PRIVATE_OUTPUT" }));
		await put(path.join(plugin, answerPath), "PRIVATE_ANSWER");
		await put(path.join(plugin, "task-output/dashboard-runs/orphan.json"), bytes({ run_id: "orphan", output: "PRIVATE_ORPHAN" }));
		for (const [p, b] of f.files) await put(path.join(plugin, p), b);
		for (const [p, b] of f.inbound) await put(path.join(vault, p.replace(/^wiki\//, "Notes/")), b);
		await put(path.join(vault, "Notes/annotations/legacy.md"), "---\nannotation_schema: 2\nsource:\n  path: Lost/paper.md\n---\nPRIVATE_ANNOTATION");
		await put(path.join(vault, "Notes/qa/export.md"), "---\nreading_session: " + f.session.id + "\n---\nPRIVATE_EXPORT");
		const result = await rehearse({ vault, pluginDir, outputDir, includeHistory: true });
		assert.equal(result.copied, true); assert.equal(result.migrationExecutable, false); assert.equal(result.freshProcessReadEquivalent, true);
		assert.equal(result.historyIssues, 0); assert.equal(result.historyOutputFiles, 2); assert.equal(result.documentFiles, 2);
		assert.equal(result.orphanOutputs, 1);
		await assert.rejects(fs.stat(path.join(outputDir, "history/task-output/dashboard-runs/orphan.json")), { code: "ENOENT" });
		assert.equal(result.answerExcerptFiles, f.inbound.size); assert.ok(result.unavailableReferences >= 3);
		const report = JSON.parse(await fs.readFile(path.join(outputDir, "recovery-report.json"), "utf8"));
		for (const p of ["Lost/paper.md", "Lost/query.md", "Lost/output.md", f.session.source.path]) {
			assert.ok(report.unavailable.some(r => r.target === p && r.status === "missing"), p);
		}
		const restored = await readBundle(outputDir);
		assert.equal(restored.supplement.history.messages, 1); assert.equal(restored.supplement.history.taskRuns, 1);
		assert.equal(restored.supplement.documents.length, 2); assert.equal(restored.audit.summary.invalid, 0);
		assert.doesNotMatch(JSON.stringify([restored, result, report]), /PRIVATE_/);
		const projected = await fs.readFile(path.join(outputDir, "history/history.json"), "utf8");
		assert.doesNotMatch(projected, /PRIVATE_KEY|PRIVATE_CONFIG|settings|executionConfig/);
		assert.deepEqual(await fs.readFile(path.join(plugin, "data.json")), bytes(data));
		await fs.appendFile(path.join(outputDir, "history", answerPath), "changed");
		await assert.rejects(readBundle(outputDir), /BUNDLE_CONTENT_CHANGED|BUNDLE_CONTENT_UNAVAILABLE/);
	});
	await test("offline copy verification rejects corrupt bytes, undeclared files and manifest escapes", async () => {
		const mpath = path.join(out, "manifest.json"), original = await fs.readFile(mpath), manifest = JSON.parse(original);
		const first = manifest.files[0], p = path.join(out, first.area, first.path), content = await fs.readFile(p); await fs.appendFile(p, "corrupt");
		await assert.rejects(readBundle(out), /BUNDLE_CONTENT_CHANGED|BUNDLE_CONTENT_UNAVAILABLE/); await fs.writeFile(p, content);
		manifest.files[0].path = "../escape"; await fs.writeFile(mpath, bytes(manifest)); await assert.rejects(readBundle(out), /MANIFEST_ENTRY_INVALID/); await fs.writeFile(mpath, original);
		await put(path.join(out, "records/reading-sessions/unlisted.json"), "{}"); await assert.rejects(readBundle(out), /BUNDLE_UNLISTED_FILE/);
	});
	await test("copy interruption leaves partial evidence without a completed manifest or success result", async () => {
		const interrupted = path.join(root, "interrupted-copy"), create = FileSourceStorage.prototype.create; let attempts = 0;
		FileSourceStorage.prototype.create = async function (...args) { if (this.root.endsWith("interrupted-copy") && ++attempts === 2) { const e = Error("injected"); e.code = "ENOSPC"; throw e; } return create.apply(this, args); };
		try { await assert.rejects(rehearse({ vault: source, pluginDir, outputDir: interrupted }), { code: "ENOSPC" }); } finally { FileSourceStorage.prototype.create = create; }
		assert.ok((await fs.readdir(path.join(interrupted, "records"))).length); await assert.rejects(fs.stat(path.join(interrupted, "manifest.json")), { code: "ENOENT" }); await assert.rejects(fs.stat(path.join(interrupted, "result.json")), { code: "ENOENT" });
	});
	console.log(`STORAGE_VALIDATION_OK (${count} groups; retained fixture: ${root})`);
})().catch(e => { console.error(e); process.exitCode = 1; });
