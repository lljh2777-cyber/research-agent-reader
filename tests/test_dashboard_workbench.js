const assert = require("node:assert/strict");
const { loadReading } = require("./reading-test-helpers");
const directories = loadReading("runtime/library-directories.ts");
const { DashboardDataService } = loadReading("services/dashboard-data.ts", { "../runtime/library-directories": directories, obsidian: { normalizePath: p => p.replace(/\\/g, "/") } });
const { dashboardPaperDepth, dashboardTaskTitle } = loadReading("services/dashboard-presentation.ts");
const { DashboardView } = loadReading("views/dashboard.ts", {
	obsidian: { ItemView: class {}, Modal: class {} },
	"../library/clipper": { hasCurrentReadingFile: (_, source) => source === "@paper-clipper/key/paper.md" },
});
const { ACTIONS } = loadReading("actions.ts");
const { ReadingClock, normalizeReadingTime, readingCalendar, readingDay, readingDuration } = loadReading("reader/reading-time.ts");
const record = (frontmatter = {}, extra = {}) => ({ frontmatter, tags: [], path: "wiki/sources/example.md", name: "example", text: "", ...extra });
(async () => {
	const start = new Date(2026, 10, 30, 23, 59, 50).getTime();
	const log = normalizeReadingTime(null, "2026-11-30");
	const clock = new ReadingClock(log);
	clock.sample(start, true);
	clock.sample(start + 20_000, false);
	clock.sample(start + 50_000, true);
	for (let sec = 80; sec <= 410; sec += 30) clock.sample(start + sec * 1000, true);
	assert.deepEqual(log.days, { "2026-11-30": 10_000, "2026-12-01": 310_000 }, "split midnight, exclude background and cap idle reading at five minutes");
	clock.sample(start + 411_000, true, true);
	clock.sample(start + 420_000, true, true);
	clock.sample(start + 420_000, true, true);
	clock.sample(start + 4_000_000, true);
	clock.sample(start + 4_030_000, false);
	assert.equal(log.days["2026-12-01"], 319_000, "a resumed interaction only credits new time; duplicate signals and sleep add none");
	assert.deepEqual(normalizeReadingTime(JSON.parse(JSON.stringify(log)), "2026-12-01"), log);
	const weeks = readingCalendar(new Date(2027, 0, 1));
	assert.equal(weeks.length, 13); assert.equal(weeks[0][0].getDay(), 1);
	assert.equal(readingDay(weeks[12][6]), "2027-01-03");
	assert.equal(readingDuration(310_000), "5 分钟"); assert.equal(readingDuration(10_000), "不足 1 分钟");
	const settings = { clipperProgress: {}, paperReadingPlaces: {} };
	const opened = [];
	const view = new DashboardView({}, { settings, openClippedPaper: async key => opened.push(key), openSavedPaperFile: async path => opened.push(path), openLearningRecord: async (id, node) => opened.push([id, node]) });
	view.app = { vault: { getFileByPath: path => path === "Article.pdf" ? { basename: "Article" } : null }, metadataCache: { getFileCache: () => ({}) } };
	view.resume = {};
	view.resumeTitle = { setText(title) { this.title = title; } };
	view.resumePosition = { setText(position) { this.text = position; } };
	view.refreshResume(); assert.equal(view.resume.hidden, true);
	settings.clipperProgress.missing = { title: "Other vault", date: "2026-11-25T12:00:00Z" };
	view.refreshResume(); assert.equal(view.resume.hidden, true);
	settings.clipperProgress.key = { title: "Clipped paper", date: "2026-11-20T12:00:00Z", layout: "en", section: "Results" };
	view.refreshResume(); assert.equal(view.resume.hidden, false);
	assert.equal(view.resumeTitle.title, "Clipped paper"); view.resume.onclick(); await Promise.resolve();
	assert.equal(view.resumePosition.text, "英文 MD · Results");
	settings.paperReadingPlaces["Article.pdf"] = { updated: Date.parse("2026-11-21T12:00:00Z"), page: 7 };
	settings.paperReadingPlaces["missing.pdf"] = { updated: Date.parse("2026-11-22T12:00:00Z") };
	view.refreshResume(); assert.equal(view.resumeTitle.title, "Article"); view.resume.onclick();
	assert.equal(view.resumePosition.text, "PDF · 第 7 页");
	assert.deepEqual(opened, ["key", "Article.pdf"]);
	settings.paperReadingPlaces["Article.pdf"].split = { mode: "md-pdf", entry: "Article.pdf", left: "missing.md", right: "Article.pdf", pdfPage: 17 };
	view.refreshResume();
	assert.equal(view.resumePosition.text, "PDF · 第 17 页", "a missing companion falls back to the original, at the split page");
	const session = {
		id: "older-session", title: "Paper", lastOpenedAt: "2026-11-24T12:00:00Z", source: { kind: "article", path: "@paper-clipper/key/paper.md" },
		nodes: [{ id: "shown", title: "Methods" }, { id: "different", title: "Conclusion" }], ui: { selectedId: "shown" },
	};
	view.reading = { repository: { sessions: new Map([[session.id, session], ["other", { ...session, id: "other", lastOpenedAt: "2026-11-23T12:00:00Z" }]]) } };
	view.refreshResume();
	assert.equal(view.resumePosition.text, "论文带读 · Methods");
	session.ui.selectedId = "different";
	await Promise.resolve(); view.resume.onclick();
	assert.deepEqual(opened.at(-1), ["older-session", "shown"], "the visible card owns the exact session and turn");
	assert.equal(ACTIONS.find(a => a.id === "pdf-xray").label, "文献深读");
	assert.deepEqual(ACTIONS.map(a => a.id), ["fulltext-acquisition", "paper-ingest", "pdf-xray", "code-analysis", "vault-retrieval", "annotation-explain", "vault-lint", "vault-lint-fix", "okf-export"]);
	const service = new DashboardDataService({}, { getTaskRuns: () => [] });
	const records = [record({ depth: "abstract-level", status: "ingested" }), record({ analysis_depth: "abstract-level" }), record({ status: "x-ray" }), record({ depth: "metadata-only", status: "x-ray" }), record({ status: "ingested" })];
	const depth = service.computePaperDepth(records);
	assert.deepEqual([depth.metadataOnly, depth.abstractLevel, depth.xray, depth.needXray], [2, 2, 1, 4]);
	assert.equal(dashboardPaperDepth(record({}, { tags: ["x-ray"] })), "x-ray");
	assert.equal(service.computeProcessingDepth(depth).reduce((sum, r) => sum + r.count, 0), records.length);
	const date = new Date(2027, 0, 15, 12), activity = service.computeActivity([
		record({}, { mtime: new Date(2026, 10, 1, 12).getTime() }),
		record({}, { mtime: new Date(2026, 9, 31, 12).getTime() }),
		record({}, { mtime: new Date(2027, 0, 16, 12).getTime() }),
	], date);
	assert.equal(activity.days.length % 7, 0); assert.ok(activity.days.length <= 98);
	assert.equal(activity.days.find(d => d.inRange).date, "2026-11-01");
	assert.equal(activity.days.reduce((sum, d) => sum + d.count, 0), 1);
	assert.equal(activity.days.filter(d => d.inRange).at(-1).date, "2027-01-15");
	const january = service.computeActivity([], new Date(2026, 0, 1)); assert.equal(january.days.find(d => d.inRange).date, "2025-11-01");
	const task = (id, status, day) => ({ id, status, actionId: "paper-ingest", label: "文献入库", summary: '"E:\\papers\\Original Title.pdf"', agent: "paper-intake-pipeline", startedAt: `2026-09-${day}T12:00:00Z`, executionConfig: { backend: "direct-api" } });
	assert.equal(dashboardTaskTitle(task("a", "done", "08"), new Map()), "Original Title");
	assert.equal(dashboardTaskTitle({ ...task("a", "done", "08"), summary: "papers/key/article.md" }, new Map()), "key");
	assert.equal(dashboardTaskTitle({ ...task("a", "done", "08"), summary: "papers/key/_extraction/source.pdf" }, new Map()), "key");
	const withArtifact = { ...task("a", "done", "08"), artifacts: { wikiPath: "wiki/sources/example.md" } };
	assert.equal(dashboardTaskTitle(withArtifact, new Map([["wiki/sources/example.md", record({ title: "Verified note title" })]])), "Verified note title");
	const tasks = Array.from({ length: 8 }, (_, i) => task(String(i), "done", "08")); tasks.push(task("old-failed", "failed", "01"), task("active", "running", "02"));
	const queue = new DashboardDataService({}, { getTaskRuns: () => tasks });
	const runs = await queue.computeAgentRuns(new Map());
	assert.equal(runs.length, 10); assert.equal(runs[0].runId, "active"); assert.equal(runs[1].runId, "old-failed"); assert.equal(runs[0].agent, "Direct API");
	assert.equal(runs[0].task, "Original Title"); assert.match(runs[0].detail, /E:\\papers/);
	assert.deepEqual(await service.computeAgentRuns(new Map()), []);
	const app = {};
	directories.setLibraryDirectories(app, { papers: "文献", notes: "笔记" });
	const custom = new DashboardDataService(app, { getTaskRuns: () => [], getOkfExportStatus: () => ({}) });
	const oldLog = record({}, { path: "wiki/log.md", text: "## [2026-09-01] maintenance | 旧日志" });
	const newLog = record({}, { path: "笔记/log.md", text: "## [2026-09-02] maintenance | 当前日志" });
	const logTitles = async entries => (await custom.computeAgentRuns(new Map(entries.map(entry => [entry.path, entry])))).map(run => run.task);
	assert.deepEqual(await logTitles([oldLog, newLog]), ["当前日志"]);
	assert.deepEqual(await logTitles([oldLog]), ["旧日志"]);
	const readiness = entries => custom.computeOkfReadiness(entries, { broken: [] }, 0, {}).readiness[1].label;
	assert.match(readiness([newLog, record({}, { path: "笔记/index.md" })]), /就绪/);
	assert.match(readiness([oldLog, record({}, { path: "wiki/index.md" })]), /就绪/);
	console.log("DASHBOARD_WORKBENCH_OK: resume latest available paper, depth compatibility, rolling calendar, task titles and complete history");
})().catch(e => { console.error(e); process.exitCode = 1; });
