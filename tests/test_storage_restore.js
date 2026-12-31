"use strict";
// The core regression uses the real journals in memory. The isolated disk drill is in test_storage_validation.js.
const assert = require("node:assert/strict");
const { io } = require("./answer-excerpt-fixtures.cjs");
const { loadReading } = require("./reading-test-helpers");
const { TopicSessionStore } = loadReading("topic-learning/store.ts"), { TopicLearningService } = loadReading("topic-learning/service.ts");
const { TopicStudyStore } = loadReading("topic-learning/study-store.ts"), { TopicStudyService } = loadReading("topic-learning/study-service.ts");
const { describe } = require("../scripts/storage-inventory-rules.cjs");
const { documentKind, describeDocument } = require("../scripts/storage-documents.cjs");
const { projectHistory, historyReferences, checkHistory } = require("../scripts/storage-history.cjs");
const { validateStorageSnapshot, topicDependencies } = require("../scripts/load-storage-validator.cjs")();
const paper = "p-11111111-1111-1111-1111-111111111111";
const digest = "a".repeat(64);

(async () => {
	const storage = io(), topics = new TopicLearningService(new TopicSessionStore(storage));
	const citation = { kind: "论文原文", title: "Demo", source: "file:Projects/Example.md", at: 0, text: "PRIVATE_QUOTE", digest };
	const service = new TopicStudyService(new TopicStudyStore(storage), topics, async () => [citation]);
	const rev = await topics.createMap("Demo", { mode: "selected", papers: ["file:Projects/Example.md"] },
		{ source: "Projects/Passage.md", quote: "PRIVATE_PASSAGE", at: "0", digest });
	const id = rev.session.id, route = await service.start(id, rev.digest);
	await service.generate(id, route, (await service.get(id, route)).head, { kind: "next" }, () => ({
		name: "mock", model: "mock", complete: async () => JSON.stringify({ title: "One", content: "PRIVATE_ANSWER [1]" }),
	}));
	const before = [...storage.files].map(([p, b]) => [p, Buffer.from(b)]);
	const audit = await validateStorageSnapshot(storage.files);
	assert.deepEqual(audit.issues, []);
	assert.equal(audit.summary.records, 2);
	assert.ok(audit.edges.some(e => e.kind === "vault" && e.target === "Projects/Passage.md" && e.from.startsWith("topic-learning-sessions/")));
	assert.ok(audit.edges.some(e => e.kind === "vault" && e.target === "Projects/Example.md" && e.nodeId && e.from.startsWith("topic-learning-dialogues/")));
	const refs = [];
	for (const [p, b] of storage.files) if (p.endsWith(".json")) refs.push(...describe(p.split("/")[0], JSON.parse(b), p).refs);
	assert.ok(refs.some(r => r.field === "passage.source" && r.target === "Projects/Passage.md"));
	assert.ok(refs.some(r => r.field === "evidence.citations[0].source" && r.target === "Projects/Example.md"));
	assert.deepEqual([...storage.files], before);
	assert.doesNotMatch(JSON.stringify([audit, refs]), /PRIVATE_/);
	const all = topicDependencies({ materials: { papers: ["record:" + paper, "source:books/a.pdf", "note:Notes/a.md"] } },
		{ citations: [{ kind: "仅书目", source: paper }], coverage: [{ comparison: { local: [{ source: "supplement.md" }] } }] });
	assert.deepEqual(all.map(r => r.target), ["paper-records/" + paper, "books/a.pdf", "Notes/a.md", "paper-records/" + paper, "supplement.md"]);
	assert.equal(all.filter(r => r.kind === "record").length, 2);
	const books = describe("paper-records", { record: { primaryNoteId: "Notes/a.md", linkedPdfs: [{ path: "paper.pdf", fingerprint: digest }] } }, "paper-records/x");
	assert.deepEqual(books.refs.map(r => r.target), ["Notes/a.md", "paper.pdf"]);

	const data = { settings: { apiKey: "PRIVATE_SETTING" }, querySessions: [{ id: "query-1", messages: [{ id: "message-1", role: "assistant",
		contentLength: 14, content: "PRIVATE_", vaultSources: [{ path: "Notes/a.md" }], attachments: [{ path: "img.png", sourceNotePath: "source.md" }] }] }],
		taskRuns: [{ id: "run", output: "PRIVATE_TASK", outputPath: "task-output/dashboard-runs/run.json", executionConfig: { key: "PRIVATE_CONFIG" },
			artifacts: { wikiPath: "Notes/b.md", filesWritten: ["result.md"] } }] };
	const history = projectHistory(data), references = historyReferences(history);
	assert.doesNotMatch(JSON.stringify(history), /PRIVATE_SETTING|PRIVATE_CONFIG/);
	assert.doesNotMatch(JSON.stringify(references), /PRIVATE_/);
	assert.deepEqual(references.filter(r => r.scope === "vault").map(r => r.target), ["Notes/a.md", "img.png", "source.md", "Notes/b.md", "result.md"]);
	assert.equal(checkHistory(history, new Map()).issues.length, 2);
	const outputs = new Map([["task-output/query-answers/query-1/message-1.md", Buffer.from("PRIVATE_ANSWER")],
		["task-output/dashboard-runs/run.json", Buffer.from(JSON.stringify({ schema_version: 2, run_id: "run", output: "PRIVATE_OUTPUT" }))]]);
	assert.deepEqual(checkHistory(history, outputs).issues, []);
	outputs.set("task-output/query-answers/query-1/message-1.md", Buffer.from("CHANGED_ANSWER"));
	outputs.set("task-output/dashboard-runs/run.json", Buffer.from(JSON.stringify({ schema_version: 2, run_id: "other", output: "PRIVATE_OUTPUT" })));
	assert.equal(checkHistory(history, outputs).issues.filter(i => i.code === "HISTORY_OUTPUT_INVALID").length, 2);
	assert.equal(historyReferences({ taskRuns: [{ id: "run", outputPath: "../data.json" }] })[0].scope, "invalid");

	const excerpt = "/qa/answer-excerpts/answer-" + "a".repeat(48) + ".md";
	for (const root of ["Notes", "wiki"]) {
		assert.equal(documentKind(root + excerpt, "Notes"), "answer-excerpt");
		assert.equal(documentKind(root + "/annotations/demo.md", "Notes"), "annotation");
		assert.equal(documentKind(root + "/qa/export.md", "Notes"), "qa");
	}
	assert.equal(documentKind("Other" + excerpt, "Notes"), undefined);
	assert.equal(documentKind("Papers/a.pdf.批注.md", "Notes"), "annotation");
	const legacy = describeDocument("Notes/annotations/demo.md", "annotation", Buffer.from("---\nannotation_schema: 2\nsource:\n  path: \"Missing.md\"\n---\nPRIVATE_BODY"));
	assert.deepEqual(legacy.refs.map(r => r.target), ["Missing.md"]);
	assert.doesNotMatch(JSON.stringify(legacy), /PRIVATE/);
	const exported = describeDocument("Notes/qa/topic.md", "qa", Buffer.from("---\ntopic_session: " + id + "\ntopic_route_digest: " + route + "\n---\nPRIVATE_BODY"));
	assert.deepEqual(exported.refs.map(r => r.target), ["topic-learning-sessions/" + id, "topic-learning-dialogues/" + id + "/" + route]);
	for (const fields of [
		"topic_session: " + id + "\ntopic_route_digest: damaged",
		"topic_session: " + id,
		"topic_session: " + id + "\ntopic_route_digest: " + route + "\nreading_session: r-" + id.slice(2),
		'reading_session: "truncated',
		"reading_session: r-" + id.slice(2) + "\nrelated_notes: [broken",
	]) {
		const description = describeDocument("Notes/qa/demo.md", "qa", Buffer.from("---\n" + fields + "\n---\nPRIVATE_BODY"));
		assert.equal(description.invalid, true, "a broken export reference must be reported: " + fields);
		assert.doesNotMatch(JSON.stringify(description), /PRIVATE_BODY/);
	}
	console.log("STORAGE_RESTORE_OK");
})().catch(error => { console.error(error); process.exitCode = 1; });
