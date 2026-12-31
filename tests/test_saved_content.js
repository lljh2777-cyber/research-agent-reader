"use strict";
// In-memory vault and actual export, answer and draft records. No provider or filesystem access.
const assert = require("node:assert/strict");
const { loadReading } = require("./reading-test-helpers");
const { mocks, readingFixture, topicFixture, io } = require("./answer-excerpt-fixtures.cjs");
const dirs = loadReading("runtime/library-directories.ts");
const deps = { ...mocks, "../runtime/library-directories": dirs };
const { readSavedContent, verifySavedExport } = loadReading("services/saved-content.ts", deps);
const { AnswerExcerptService, prepareAnswerExcerpt } = loadReading("learning/answer-excerpts.ts", deps);
const { topicAnswerSnapshot, readAnswerSnapshot } = loadReading("learning/answer-snapshot.ts", deps);
const { TopicStudyExports } = loadReading("topic-learning/export.ts", deps);
const { readingExportContent } = loadReading("reading/export.ts", deps);
const { KnowledgeDraftStore } = loadReading("curation/draft-store.ts", deps);
const { KnowledgePages } = loadReading("curation/page.ts", deps);
const { newKnowledgeDraft, readDraftMaterial } = loadReading("curation/draft.ts", deps);

(async () => {
	const f = readingFixture(), topic = await topicFixture(), study = await topic.study();
	const app = f.app, root = "科研/笔记", signal = new AbortController().signal;
	app.vault.getFileByPath = app.vault.getAbstractFileByPath;
	app.vault.cachedRead = app.vault.read;
	app.metadataCache = { getFileCache: () => null };
	const saved = await f.service.save(prepareAnswerExcerpt(f.answer()));
	dirs.setLibraryDirectories(app, { papers: "论文", notes: root });
	const answers = new AnswerExcerptService(app, (ref, signal) => readAnswerSnapshot(topic.storage, ref, signal));
	const answer = topicAnswerSnapshot(study, study.nodes[0].id);
	const topicAnswer = await answers.save(prepareAnswerExcerpt(answer));
	const disk = io(), drafts = new KnowledgeDraftStore(disk), pages = new KnowledgePages(drafts, disk, {});
	for (const { file } of [saved, topicAnswer]) {
		f.files.get(file.path).file.extension = "md";
		const material = await readDraftMaterial(app, { kind: "answer", roles: ["ai"], path: file.path });
		await drafts.save({ ...newKnowledgeDraft(material), title: "同名草稿", body: "snapshot" }, null);
	}
	await drafts.save({ ...newKnowledgeDraft(), title: "同名草稿" }, null);
	const topicExports = new TopicStudyExports(topic.service, topic.storage, root);
	const review = await topicExports.review(topic.id, topic.route, study.head, "session", study.nodes[0].id);
	f.put(review.path, review.text);
	f.put(review.path.replace(".md", "-abc.md"), review.text.replace(topic.id, "other-topic"));
	f.put("wiki/qa/old.md", readingExportContent(f.session, "node", f.node.id));
	f.put("wiki/qa/other.md", f.files.get("wiki/qa/old.md").text.replace(f.session.id, "other-session"));
	f.put("elsewhere/qa/ignore.md", f.files.get("wiki/qa/old.md").text);
	const quote = { id: "ann-1", annotationPath: "paper.md.annotations.md", sourcePath: f.session.source.path, selectedText: "原句" };
	const excerpts = { list: async () => ({ entries: [{ record: quote }, { record: { ...quote, sourcePath: "other.md" } }], issues: [] }) };
	const sources = { answers, pages, excerpts };
	const paper = { kind: "paper", paper: { title: "同名", association: "identified", objects: [
		{ kind: "session", id: f.session.id }, { kind: "source", source: { path: f.session.source.path } },
		{ kind: "note", id: "wiki/sources/paper.md", title: "同名" },
	] } };
	const scope = { kind: "topic", id: topic.id, title: "同名" };
	const writes = [disk.writes.length, f.writes.length, topic.storage.writes.length, topic.calls()];
	const result = await readSavedContent(app, paper, sources, signal);
	assert.deepEqual(result.issues, []);
	assert.deepEqual(result.items.map(row => row.kind).sort(), ["answer", "draft", "excerpt", "note", "record"]);
	assert.equal(result.items.find(row => row.kind === "answer").path, saved.file.path);
	assert.equal(result.items.find(row => row.kind === "record").path, "wiki/qa/old.md");
	const pdf = { path: "papers/source.pdf", format: "pdf", saved: true, verification: { state: "unverified", reason: "pending" } };
	const pdfScope = { kind: "paper", paper: { objects: [{ kind: "source", source: pdf }] } };
	const pdfSources = {
		excerpts: { list: async () => ({ entries: [{ record: { ...quote, sourcePath: pdf.path, pdfExcerpt: { digest: "a".repeat(64) } } }], issues: [] }) },
		answers: { list: async () => ({ entries: [{ path: "old.md", record: { answer: { ref: { kind: "reading", sessionId: "old" }, context: { kind: "pdf", location: pdf.path } } } }], issues: [] }) },
		pages: { summaries: async () => ({ entries: [], issues: [] }) },
	};
	const pdfItems = async () => (await readSavedContent(app, pdfScope, pdfSources, signal)).items.map(row => row.kind);
	assert.deepEqual(await pdfItems(), [], "a deferred PDF cannot claim history by path");
	pdf.verification = { state: "verified", fingerprint: "b".repeat(64) };
	assert.deepEqual(await pdfItems(), [], "a replacement PDF is not the old source");
	pdf.verification.fingerprint = "a".repeat(64);
	assert.deepEqual(await pdfItems(), ["excerpt"]);
	pdfScope.paper.objects.push({ kind: "session", id: "old" });
	assert.deepEqual((await pdfItems()).sort(), ["answer", "excerpt"]);
	const linked = await readSavedContent(app, scope, { ...sources, excerpts: { list: () => assert.fail("unexpected scan") } }, signal);
	assert.deepEqual(linked.issues, []);
	assert.deepEqual(linked.items.map(row => row.kind).sort(), ["answer", "draft", "record"]);
	assert.equal(linked.items.find(row => row.kind === "answer").path, topicAnswer.file.path);
	assert.notEqual(result.items.find(row => row.kind === "draft").id, linked.items.find(row => row.kind === "draft").id);
	const record = linked.items.find(row => row.kind === "record");
	assert.equal(record.path, review.path);
	await verifySavedExport(app, scope, record, signal);
	f.put(record.path, review.text.replace(topic.id, "other-topic"));
	await assert.rejects(verifySavedExport(app, scope, record, signal), /变化/);
	const partial = await readSavedContent(app, paper, { ...sources, answers: { list: () => { throw Error("bad answer"); } } }, signal);
	assert.match(partial.issues.join(" "), /bad answer/);
	assert.ok(partial.items.some(row => row.kind === "draft"), "draft snapshot is sufficient even if answer reading fails");
	await assert.rejects(readSavedContent(app, { kind: "paper", paper: { ...paper.paper, association: "conflict" } }, sources, signal), /冲突/);
	await assert.rejects(readSavedContent(app, paper, sources, AbortSignal.abort()), /abort/i);
	assert.deepEqual([disk.writes.length, f.writes.length, topic.storage.writes.length, topic.calls()], writes);
	const { ExcerptBrowser } = loadReading("annotations/excerpt-browser.ts", { obsidian: { Modal: class {} } });
	const browser = Object.create(ExcerptBrowser.prototype);
	const sameId = { ...quote, annotationPath: "other.md.annotations.md", manualText: "other" };
	Object.assign(browser, { initial: quote, message() {}, renderList() {}, renderDetail() {}, run: work => work(signal),
		service: { list: async () => ({ entries: [{ record: sameId }, { record: { ...quote, manualText: "requested" } }], issues: [] }) } });
	await browser.refresh();
	assert.equal(browser.draft, "requested", "excerpt ID and annotation path must both match");
	let opened = 0, button, notice;
	class Notice {
		constructor(message) {
			notice = message;
			this.messageEl = { createEl(tag, attrs) { assert.equal(tag, "button"); return button = attrs; } };
		}
		hide() { this.hidden = true; }
	}
	const { savedNotice } = loadReading("views/saved-notice.ts", { obsidian: { Notice } });
	savedNotice("原句摘录", quote.annotationPath, () => { opened++; });
	assert.ok(notice.includes(quote.annotationPath) && notice.includes("原句摘录"));
	assert.equal(button.text, "打开"); await button.onclick({ stopPropagation() {} }); assert.equal(opened, 1);
	savedNotice("学习记录", record.path, async () => { throw Error("cannot open"); });
	button.setText = text => { button.text = text; };
	await button.onclick({ stopPropagation() {} });
	assert.equal(button.text, "打开失败，重试"); assert.equal(button.disabled, false);
	const unavailable = loadReading("views/saved-notice.ts", { obsidian: { Notice: class { constructor() { throw Error("no active window"); } } } });
	assert.doesNotThrow(() => unavailable.savedNotice("批注", "a.md", () => {}));
	console.log("SAVED_CONTENT_OK: paper and topic identity, custom and legacy folders, draft snapshots, exports, cancellation and open action");
})().catch(error => { console.error(error); process.exitCode = 1; });
