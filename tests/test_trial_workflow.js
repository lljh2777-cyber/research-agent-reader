"use strict";
// The public desktop exercise, using real services, in-memory journals and a deterministic model.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadReading } = require("./reading-test-helpers");
const { io, readingFixture, TFile } = require("./answer-excerpt-fixtures.cjs");
const dirs = loadReading("runtime/library-directories.ts");
const deps = { obsidian: { TFile, MarkdownView: class {}, normalizePath: p => p }, "../runtime/library-directories": dirs };
const { AnnotationService } = loadReading("annotations/annotation-service.ts", deps);
const { ExcerptLibraryService } = loadReading("annotations/excerpt-library.ts", deps);
const { excerptRevision } = loadReading("annotations/excerpt.ts");
const { TopicSessionStore } = loadReading("topic-learning/store.ts");
const { TopicLearningService } = loadReading("topic-learning/service.ts");
const { TopicStudyStore } = loadReading("topic-learning/study-store.ts");
const { TopicStudyService } = loadReading("topic-learning/study-service.ts");
const { TopicStudyExports } = loadReading("topic-learning/export.ts");
const { TopicWorkspaceController } = loadReading("topic-learning/workspace.ts");
const { searchTopicMaterials } = loadReading("topic-learning/vault-materials.ts", deps);
const { mergeComparisons } = loadReading("topic-learning/comparison.ts");
const { citationUsage } = loadReading("topic-learning/teaching.ts");
const { readSavedContent, verifySavedExport } = loadReading("services/saved-content.ts", deps);
const { describeDocument } = require("../scripts/storage-documents.cjs");

const signal = new AbortController().signal;
const papers = ["甲.md", "乙.md"].map(name => "papers/" + name);
const title = "阅读节奏与复核准确率";
const question = "比较两篇论文的样本、阅读环境与准确率结果。能否判断一周后的效果？";
const source = papers[0], quote = "仅在安静环境中，分段阅读的准确率高出 8 个百分点。";

async function run() {
	const { app, put, files } = readingFixture();
	for (const file of papers) {
		put(file, fs.readFileSync(path.join(__dirname, "fixtures/reader-trial", path.basename(file)), "utf8"));
		files.get(file).file.extension = "md";
	}
	app.vault.getFileByPath = app.vault.getAbstractFileByPath;
	app.vault.cachedRead = app.vault.read;
	app.metadataCache = { getFileCache: f => papers.includes(f.path) ? { frontmatter: { title } } : null };
	const original = files.get(source).text, start = original.indexOf(quote);
	assert.ok(start > 0);
	const record = await new AnnotationService(app, {}).createExcerpt({
		sourcePath: source, sourceRevision: excerptRevision(original), section: "结果", context: "",
		selectedText: quote, sourceStart: start, sourceEnd: start + quote.length, isTableCell: false,
		prefix: original.slice(Math.max(0, start - 80), start), suffix: original.slice(start + quote.length, start + quote.length + 80),
		anchorRect: {},
	}, "个人推测，一周后准确率也会上升。");
	assert.equal(files.get(source).text, original);
	const excerpts = new ExcerptLibraryService(app);
	assert.equal((await excerpts.load(record)).record.selectedText, quote);

	const storage = io(), topics = new TopicLearningService(new TopicSessionStore(storage));
	const scope = { mode: "selected", papers: papers.map(p => "file:" + p) };
	const created = await topics.createMap(question, scope), id = created.session.id;
	const service = new TopicStudyService(new TopicStudyStore(storage), topics, (materials, _question, abort, query, report) =>
		searchTopicMaterials(app, [], materials, query, abort, undefined, report));
	const route = await service.start(id, created.digest);
	let sent;
	await service.generate(id, route, (await service.get(id, route)).head, { kind: "next" }, () => ({
		name: "mock", model: "offline", complete: async request => {
			assert.match(request.system, /document.*number.*数字、适用条件与分歧/);
			sent = JSON.parse(request.prompt).excerpts;
			const number = text => sent.find(c => c.kind === "论文原文" && c.text.includes(text))?.number;
			return JSON.stringify({ title: "两种环境", content: "安静时高 8 个百分点 [" + number("高出 8") +
				"]，嘈杂时低 3 个百分点 [" + number("低了 3") + "]。一周后的效果证据不足。" });
		},
	}));
	const state = await service.get(id, route), node = state.nodes[0];
	assert.equal(node.status, "done", node.attempts[0].result?.error);
	assert.ok(sent.some(c => c.kind === "原句摘录" && c.text.includes(quote)));
	assert.ok(sent.some(c => c.kind === "个人批注" && c.text.includes("个人推测")));
	assert(!JSON.stringify(sent).includes("papers/"), "local paths are not needed to distinguish same-title papers");
	await service.mark(id, route, state.head, node.id, "question");
	await service.dispose();

	// Restart from persisted history after a local edit, without any search or model backend.
	const changed = original.replace("高出 8", "高出 4");
	put(source, changed);
	const restored = new TopicLearningService(new TopicSessionStore(storage));
	const home = new TopicWorkspaceController(restored, () => {});
	await home.refresh();
	const [task] = home.reviewQueue();
	assert.deepEqual([task.topicId, task.route, task.nodeId], [id, route, node.id]);
	const offline = new TopicStudyService(new TopicStudyStore(storage), restored);
	const study = await offline.get(id, route), answer = study.nodes[0];
	assert.match(answer.content, /高 8.*低 3.*证据不足/);
	const evidence = answer.attempts[0].evidence;
	assert.equal(sent.length, evidence.citations.length);
	const usage = citationUsage(answer.content, sent.length);
	assert.equal(usage.invalid.size, 0);
	assert.deepEqual([...usage.used].map(n => {
		const cite = evidence.citations[n - 1];
		return [cite.kind, cite.source, sent[n - 1].document];
	}), [["论文原文", papers[0], 1], ["论文原文", papers[1], 2]]);
	for (const [i, c] of evidence.citations.entries()) {
		const range = evidence.sent[i], row = evidence.coverage.find(r => r.numbers.includes(i + 1));
		assert.equal(sent[i].number, i + 1);
		assert.equal(sent[i].text, c.text.slice(range.start, range.end));
		assert.equal(sent[i].document, scope.papers.indexOf(row.id) + 1, "same-title excerpts need per-request document numbers");
		if (c.kind === "论文原文") {
			assert.equal(c.title, title);
			assert.equal("file:" + c.source, row.id);
		}
	}
	let current;
	const hits = await searchTopicMaterials(app, [], scope, question, signal, undefined, rows => { current = rows; });
	const columns = mergeComparisons([{ label: "保存时", evidence, used: usage.used },
		{ label: "复核时", evidence: { materials: scope, citations: hits, coverage: current }, used: new Set() }]);
	assert.equal(columns.length, 3);
	const versions = columns.filter(c => c.versionConflict);
	assert.equal(versions.length, 2);
	assert.deepEqual(versions.map(c => c.cells.get("结果")[0].quote), [original, changed].map(s => s.split("## 结果")[1].trim()));
	assert.ok(columns.every(c => [...c.cells.values()].flat().every(e => e.cite.kind === "论文原文")));
	assert.equal(hits.some(c => c.kind === "原句摘录"), false, "skip the changed selection on a new request");

	const notes = io(), root = "科研/笔记";
	dirs.setLibraryDirectories(app, { notes: root, papers: "papers" });
	const writer = new TopicStudyExports(offline, notes, () => dirs.noteDirectory(app));
	const review = await writer.review(id, route, study.head, "node", node.id);
	assert.equal(notes.writes.length, 0);
	assert.ok(review.path.startsWith(root + "/qa/topic-learning/"));
	for (const [i, cite] of evidence.citations.entries()) if (cite.kind === "论文原文") {
		const line = review.text.split("\n").find(l => l.startsWith("- [" + (i + 1) + "] 论文原文"));
		assert.ok(line.includes("资料 " + sent[i].document) && line.includes(cite.digest.slice(0, 12)));
	}
	const saved = await writer.save(review);
	assert.equal(saved.path, review.path);
	const bytes = notes.files.get(saved.path);
	assert.equal(bytes.toString(), review.text);
	assert.equal(describeDocument(saved.path, "qa", bytes).invalid, false);
	put(saved.path, bytes.toString());
	const scopeAfterRestart = { kind: "topic", id, title: question };
	const empty = { entries: [], issues: [] };
	const { items, issues } = await readSavedContent(app, scopeAfterRestart, {
		excerpts, answers: { list: async () => empty }, pages: { summaries: async () => empty },
	}, signal);
	assert.deepEqual(issues, []);
	assert.deepEqual(items.map(item => item.path), [saved.path]);
	await verifySavedExport(app, scopeAfterRestart, items[0], signal);
	assert.equal((await writer.save(review)).reused, true);
	assert.equal(files.get(source).text, changed);
	console.log("TRIAL_WORKFLOW_OK: excerpt, two same-title papers, review, changed version and custom note");
}
run().catch(error => { console.error(error); process.exitCode = 1; });
