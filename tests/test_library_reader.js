"use strict";
// Acquisition fixture setup and every subsequent operation stay in memory; no cleanup.
const assert = require("node:assert/strict"), path = require("node:path");
const { loadReading } = require("./reading-test-helpers"), f = require("./jats-fixtures.cjs");
const { readPaperLibrary } = loadReading("library/reader.ts");
const { readAnnotationRecords } = loadReading("annotations/annotation-service.ts");
const { createReadingSession } = loadReading("reading/session.ts");
const { structuredFingerprint } = loadReading("reading/structured-source.ts");
const { loadJatsSource } = loadReading("sources/jats-package.ts");
const { JatsIntakeService } = loadReading("jats/intake.ts"), { SourceCatalog } = loadReading("papers/catalog.ts");
const root = path.resolve("memory-library"), options = { vaultRoot: root, parseYaml: JSON.parse };
const deny = async () => { throw new Error("Read adapter attempted a write"); };
const readonly = storage => ({ read: storage.read.bind(storage), list: storage.list.bind(storage), mkdir: deny, create: deny });
const snapshot = storage => JSON.stringify([...storage.files].map(([name, bytes]) => [name, f.sha(bytes)]).sort());
const put = (storage, name, value) => { const parts = name.split("/"); for (let i = 1; i < parts.length; i++) storage.dirs.add(parts.slice(0, i).join("/")); storage.files.set(name, Buffer.from(typeof value === "string" ? value : JSON.stringify(value))); };
const frontmatter = (value, body = "Text") => "---\n" + JSON.stringify(value) + "\n---\n" + body;
const find = (result, id) => result.papers.find(paper => paper.objects.some(object => object.id === id));
let checks = 0;
async function check(name, work) { await work(); checks++; console.log("PASS library reader: " + name); }

(async () => {
	const fixture = f.fixture(), acquired = await fixture.acquire(), vault = f.storage(), journal = f.storage(), plugin = f.storage();
	const intake = new JatsIntakeService({ deviceId: f.sha("device"), catalog: new SourceCatalog(vault), journal, index: f.index(), read: async () => acquired, link: async () => {} });
	const plan = await intake.prepare(acquired.snapshot.jobId); await intake.save(plan.requestId, plan.evidenceDigest, false); await intake.dispose();
	const loaded = await loadJatsSource(vault, plan.packageKey), m = loaded.manifest, articlePath = "papers/" + m.packageKey + "/article.md";
	const structured = { version: 1, format: "jats", manifest: m };
	const session = createReadingSession({ kind: "structured", path: articlePath, title: m.identity.title, fingerprint: structuredFingerprint(structured), structured });
	put(plugin, "reading-sessions/" + session.id + ".json", session);
	put(vault, "wiki/sources/paper.md", frontmatter({ title: m.identity.title, doi: "https://doi.org/" + m.identity.identifiers.doi }));
	const v = readonly(vault), p = readonly(plugin);
	await check("path lookup verifies just the selected package, without reading notes, sessions or other roots", async () => {
		const reads = [];
		const scoped = { list:v.list, async read(name, limit) { reads.push(name); return v.read(name, limit); } };
		const result = await readPaperLibrary(scoped, { read:deny, list:deny }, { ...options, sourcePaths:[articlePath] });
		assert.equal(result.readIssues.length, 0);
		assert.equal(result.papers.length, 1);
		assert.equal(find(result, articlePath).objects.find(o => o.id === articlePath).source.verification.state, "verified");
		assert(reads.includes(articlePath) && reads.every(name => name.startsWith("papers/" + m.packageKey + "/")));
		assert.equal(result.stats.filesRead, reads.length);
		const invalid = await readPaperLibrary({ ...scoped, read:(name, limit) => name === articlePath ? Buffer.from("changed") : v.read(name, limit) },
			p, { ...options, sourcePaths:[articlePath] });
		assert.equal(find(invalid, articlePath).objects.find(o => o.id === articlePath).source.verification.state, "invalid");
	});
	await check("mixed paper folders preserve independent PDFs and only the managed index is reserved", async () => {
		const local = f.storage();
		put(local, "Shelf/index.md", "# Index of marine diversity");
		put(local, "Shelf/Series/paper.md", "# Waves");
		put(local, "Shelf/Series/tides.md", "# Tides");
		put(local, "Shelf/Series/coast.pdf", "%PDF-1.4\nCoastal measurements\n%%EOF");
		put(local, "papers/index.md", "# Package index");
		const scan = paperDirectory => readPaperLibrary(readonly(local), readonly(f.storage()), { ...options, paperDirectory });
		const result = await scan("Shelf");
		assert.deepEqual(result.readIssues, []);
		assert.deepEqual(result.papers.map(paper => paper.objects.map(item => item.id)).sort(), [
			["Shelf/Series/coast.pdf"], ["Shelf/Series/paper.md"], ["Shelf/Series/tides.md"], ["Shelf/index.md"],
		]);
		assert.deepEqual((await scan("papers")).papers, []);
	});
	await check("folder access failure does not hide other papers or classify private package contents as loose sources", async () => {
		const st = f.storage(), ps = f.storage();
		put(st, "Shelf/Closed/placeholder.md", "unreadable");
		put(st, "Shelf/Coast/1998/Expedition.md", "# Expedition");
		put(st, "Shelf/Package/_extraction/manifest.json", "{}");
		put(st, "Shelf/Package/article.md", "Package body");
		put(st, "Shelf/_translations/staging.md", "Working draft");
		const reader = readonly(st);
		const result = await readPaperLibrary({
			...reader, list: async dir => {
				if (dir === "Shelf/Closed") throw Object.assign(new Error("permission denied"), { code: "EACCES" });
				return reader.list(dir);
			},
		}, readonly(ps), { ...options, paperDirectory: "Shelf" });
		assert.deepEqual(result.papers.flatMap(paper => paper.objects.map(item => item.id)), ["Shelf/Coast/1998/Expedition.md"]);
		assert.deepEqual(result.readIssues.map(issue => issue.path), ["Shelf/Closed"]);
	});
	await check("the figures reader opens an ordinary article.md and keeps incomplete extraction packages on the verified path", async () => {
		class TFile {}
		const { ReaderDocumentLoader } = loadReading("reader/document-loader.ts", { obsidian: { TFile, normalizePath: p => p } });
		const name = "papers/Survey/article.md", file = Object.assign(new TFile(), { path: name, extension: "md", stat: { size: 26 } });
		const paths = new Set([name]);
		const app = { vault: { adapter: { exists: async p => paths.has(p) }, getAbstractFileByPath: p => p === name ? file : null, cachedRead: async () => "# Tide pools\nCoast survey." } };
		const loader = new ReaderDocumentLoader(app);
		assert.equal((await loader.load(name)).sourceKind, "markdown");
		for (const marker of ["_extraction", "mineru-result.json", "_source"]) {
			paths.add("papers/Survey/" + marker);
			// The real MinerU loader requires a disk-backed vault even when the article is indexed.
			await assert.rejects(loader.load(name), marker === "_source" ? /结构化包入口无效/ : /可信的桌面文件系统根路径/);
			paths.delete("papers/Survey/" + marker);
		}
	});
	await check("a JATS annotation file can sit beside its article while other unregistered files still fail verification", async () => {
		const root = articlePath.slice(0, articlePath.lastIndexOf("/"));
		const extra = (name, directory = false) => ({ ...v, list: async dir => (await v.list(dir)).concat(dir === root ? [{ name, directory }] : []) });
		for (const name of ["article.md.annotations.md", "article.md.批注.md"]) {
			assert.equal((await loadJatsSource(extra(name), m.packageKey)).manifest.digest, m.digest);
			await assert.rejects(loadJatsSource(extra(name, true), m.packageKey), /未登记/);
		}
		await assert.rejects(loadJatsSource(extra("other.md.annotations.md"), m.packageKey), /未登记/);
	});
	await check("per-source annotation documents appear once as annotations across vault folders", async () => {
		const st = f.storage(), ps = f.storage();
		const files = ["Clippings/Example/paper.md", "文献/review.md", "文献/Example/paper.zh-CN.md", "笔记/sources/note.md", "Other/letter.md"];
		const sidecars = files.map((file, i) => file + (i % 2 ? ".批注.md" : ".annotations.md"));
		for (const [i, sourcePath] of files.entries()) {
			put(st, sourcePath, "Text");
			const block = id => `<!-- agent-dashboard:annotation-start ${id} -->\n<!-- agent-dashboard:annotation-meta ${JSON.stringify({ id, sourcePath, selectedText: "Text" })} -->\n<!-- agent-dashboard:annotation-end ${id} -->`;
			put(st, sidecars[i], block("ann-" + i + "-1") + "\n\n" + block("ann-" + i + "-2"));
		}
		const result = await readPaperLibrary(readonly(st), readonly(ps), { ...options, paperDirectory: "文献", noteDirectory: "笔记", articleAnnotationPaths: sidecars });
		const objects = result.papers.flatMap(row => row.objects);
		assert.deepEqual(objects.filter(o => sidecars.includes(o.id)), []);
		for (const file of sidecars) assert.equal(objects.filter(o => o.annotationPath === file).length, 2, file);
	});
	await check("clipped paper annotations are read from the active vault beside the original", async () => {
		const paper = { key: f.sha("local clip"), folder: "Research/Example", title: "Local", doi: "", englishDigest: f.sha("Quote"), bilingual: false };
		const sourcePath = "@paper-clipper/" + paper.key + "/paper.md", sidecar = paper.folder + "/paper.md.annotations.md", id = "ann-local";
		const raw = `<!-- agent-dashboard:annotation-start ${id} -->\n<!-- agent-dashboard:annotation-meta ${JSON.stringify({ id, sourcePath, selectedText: "Quote" })} -->\n<!-- agent-dashboard:annotation-end ${id} -->`;
		let scans = 0;
		const local = f.storage();
		put(local, sidecar, raw);
		const clipper = { root, scan: async () => { scans++; return { issues: [], papers: [paper] }; }, text: async () => "Quote" };
		const other = await readPaperLibrary(readonly(local), readonly(f.storage()), { ...options, clipper: { ...clipper, root: path.resolve("other-vault") } });
		assert.equal(scans, 0); assert.equal(find(other, sourcePath), undefined);
		const result = await readPaperLibrary(readonly(local), readonly(f.storage()), { ...options, clipper, articleAnnotationPaths: [sidecar] });
		assert.equal(scans, 1);
		assert.equal(find(result, sidecar + "#" + id)?.objects.find(o => o.annotationPath === sidecar)?.binding.sourceId, sourcePath);
	});
	await check("metadata entry gains Clipper files and an in-place PDF without changing its paper or writing Vault files", async () => {
		const { JournalPaperRecordStore } = loadReading("library/record-store.ts");
		const { PaperRecordService } = loadReading("library/record-service.ts");
		const { libraryRowContext, filterLibrary } = loadReading("library/browser.ts");
		const local = f.storage(), records = f.storage(), store = new JournalPaperRecordStore(records);
		const opts = { ...options, paperDirectory: "文献", noteDirectory: "笔记" };
		const inspect = () => readPaperLibrary(readonly(local), readonly(records), opts);
		const paperId = "p-00000000-0000-0000-0000-000000000001", doi = "10.1234/example";
		await store.append({ kind: "record", id: paperId, paperId, title: "Example", identifiers: { doi }, readingState: "reading" }, []);
		const first = (await inspect()).papers[0];
		assert.equal(local.files.size, 0);
		assert.equal(libraryRowContext(first), "仅书目");
		const pdf = "%PDF-1.4\nTest\n%%EOF";
		put(local, "Attachments/original.pdf", pdf);
		const before = snapshot(local);
		await new PaperRecordService(store, inspect).linkPdf(paperId, "Attachments/original.pdf", readonly(local), new AbortController().signal);
		assert.equal(snapshot(local), before);
		assert.equal(libraryRowContext((await inspect()).papers[0]), "PDF");
		put(local, "文献/Example/paper.md", "# Example\nOriginal.");
		put(local, "文献/Example/translation.json", { schemaVersion: 1, sourceFile: "paper.md", doi });
		put(local, "文献/Example/paper.zh-CN.md", "# 示例\n译文。");
		put(local, "文献/Example/article.pdf", pdf);
		put(local, "笔记/sources/example.md", frontmatter({ doi }));
		const result = await inspect();
		assert.equal(result.papers.length, 1, JSON.stringify(result.readIssues));
		const [paper] = result.papers;
		assert.equal(paper.paperId, paperId);
		assert.equal(paper.key, first.key);
		assert.equal(paper.readingState, "reading");
		assert.equal(libraryRowContext(paper), "中文 MD · 英文 MD · PDF");
		assert.equal(filterLibrary(result.papers, "", "metadata").length, 0);
		assert.ok(paper.objects.some(o => o.id === "笔记/sources/example.md"));
		const { topicPdfSources } = loadReading("topic-learning/library-pdfs.ts");
		const pending = await readPaperLibrary(readonly(local), readonly(records), { ...opts, maxBytes: 4 * 1024 * 1024 });
		const fromRecord = () => topicPdfSources(pending, { mode: "selected", papers: ["record:" + paperId] }, () => readonly(local), new AbortController().signal);
		const linked = data => find(data, paperId).objects.some(item => item.id === "Attachments/original.pdf");
		assert.equal(linked(pending), false);
		assert.equal(linked(await fromRecord()), true);
		put(local, "Attachments/original.pdf", "%PDF-1.4\nReplaced\n%%EOF");
		assert.equal(linked(await fromRecord()), false, "a deferred claim cannot attach changed bytes to this record");
		const changed = await inspect();
		assert.ok(changed.readIssues.some(issue => issue.path === "Attachments/original.pdf"));
		assert.ok(!changed.papers.find(row => row.paperId === paperId).objects.some(item => item.id === "Attachments/original.pdf"));
	});
	await check("real package validation, frozen JATS session and Wiki normalize into one paper without writes", async () => {
		const beforeVault = snapshot(vault), beforePlugin = snapshot(plugin), calls = fixture.calls.length;
		const result = await readPaperLibrary(v, p, options);
		assert.equal(result.complete, true, JSON.stringify(result.readIssues)); assert.equal(result.papers.length, 1);
		const paper = result.papers[0]; assert.equal(paper.paperId, m.paperId); assert.equal(paper.objects.length, 3);
		assert.equal(paper.objects.find(o => o.kind === "source").source.verification.state, "verified");
		assert.equal(paper.objects.find(o => o.kind === "session").binding.state, "matched");
		assert.equal(paper.objects.find(o => o.kind === "source").capabilities.pageNavigation.available, false);
		assert.equal(snapshot(vault), beforeVault); assert.equal(snapshot(plugin), beforePlugin); assert.equal(fixture.calls.length, calls);
		const again = await readPaperLibrary(v, p, options); assert.deepEqual(result.papers, again.papers); assert.deepEqual(result.diagnostics, again.diagnostics);
	});
	await check("broken managed package is visible and cannot fall through to legacy Markdown", async () => {
		put(vault, "papers/broken/_source/manifest.json", "{}"); put(vault, "papers/broken/article.md", "Looks like an article");
		const result = await readPaperLibrary(v, p, options), broken = find(result, "papers/broken");
		assert.equal(broken.objects[0].source.format, "unknown"); assert.equal(broken.objects[0].capabilities.openOriginal.available, false);
		assert.equal(result.papers.flatMap(p => p.objects).filter(o => o.id.startsWith("papers/broken")).length, 1);
		assert.ok(find(result, session.id)); assert.equal(result.complete, false); assert.ok(result.readIssues.some(i => i.path === "papers/broken"));
	});
	await check("modified JATS cannot rebind the old session and its frozen identity remains available", async () => {
		const original = vault.files.get(articlePath); put(vault, articlePath, "Changed source");
		const result = await readPaperLibrary(v, p, options), paper = find(result, session.id);
		assert.equal(paper.objects.find(o => o.kind === "session").binding.state, "unresolved");
		assert.equal(paper.objects.find(o => o.kind === "source").source.verification.state, "invalid");
		assert.equal(paper.identifiers.doi, m.identity.identifiers.doi); vault.files.set(articlePath, original);
	});
	await check("legacy conversion verifies the original reading fingerprint and associates without inventing paperId", async () => {
		const st = f.storage(), ps = f.storage(), article = "# Old source\nBody", manifest = '{"version":1}', name = "papers/old/article.md";
		put(st, name, article); put(st, "papers/old/_extraction/manifest.json", manifest);
		const old = createReadingSession({ kind: "article", path: name, title: "Old source", fingerprint: f.sha(article + manifest) }); put(ps, "reading-sessions/" + old.id + ".json", old);
		const pending = await readPaperLibrary(readonly(st), readonly(ps), options); assert.equal(find(pending, old.id).objects.length, 1); assert.equal(pending.complete, false);
		let verified = 0; const result = await readPaperLibrary(readonly(st), readonly(ps), { ...options, verifyMineru: async name => { assert.equal(name, "papers/old/article.md"); verified++; } });
		assert.equal(verified, 1); assert.equal(result.papers.length, 1); assert.equal(result.papers[0].paperId, undefined);
		assert.equal(result.papers[0].objects.find(o => o.kind === "session").binding.state, "matched");
		put(st, name, article + " changed"); const changed = await readPaperLibrary(readonly(st), readonly(ps), { ...options, verifyMineru: async () => {} });
		assert.equal(find(changed, old.id).objects[0].binding.state, "changed"); assert.equal(changed.papers.length, 2);
	});
	await check("unsupported legacy annotations keep roles and source hints but do not borrow current paper identity", async () => {
		const st = f.storage(), ps = f.storage(), source = "Clippings/raw.md"; put(st, source, frontmatter({ doi: "10.1234/a" }));
		const meta = { id: "ann-1", sourcePath: source, selectedText: "Text", section: "Methods", sourceAnchor: { start: 0, end: 4, prefix: "", suffix: "" } };
		put(st, "wiki/annotations/a.md", "<!-- agent-dashboard:annotation-start ann-1 -->\n<!-- agent-dashboard:annotation-meta " + JSON.stringify(meta) + " -->\n<!-- agent-dashboard:manual-start -->My note<!-- agent-dashboard:manual-end -->\n<!-- agent-dashboard:ai-start -->AI explanation<!-- agent-dashboard:ai-end -->\n<!-- agent-dashboard:annotation-end ann-1 -->");
		put(st, "wiki/annotations/broken.md", "<!-- agent-dashboard:annotation-start broken -->Unfinished");
		const result = await readPaperLibrary(readonly(st), readonly(ps), options), annotation = find(result, "wiki/annotations/a.md#ann-1").objects[0];
		assert.deepEqual(annotation.identifiers, {}); assert.equal(annotation.binding.sourceId, source); assert.equal(annotation.binding.state, "changed");
		assert.deepEqual(annotation.roles, ["original_quote", "personal_note", "ai_explanation"]); assert.ok(result.readIssues.some(i => i.path.endsWith("broken.md")));
	});
	await check("duplicate annotation IDs and unclosed content sections cannot select arbitrary surviving text", async () => {
		const block = (id, note = "Note") => `<!-- agent-dashboard:annotation-start ${id} -->\n<!-- agent-dashboard:annotation-meta ${JSON.stringify({ id, sourcePath: "Clippings/a.md", selectedText: "Quote" })} -->\n<!-- agent-dashboard:manual-start -->${note}<!-- agent-dashboard:manual-end -->\n<!-- agent-dashboard:annotation-end ${id} -->`;
		const parsed = readAnnotationRecords(block("a") + block("b") + block("a", "Different"), "wiki/annotations/a.md");
		assert.deepEqual(parsed.records.map(r => r.id), ["b"]); assert.equal(parsed.errors.length, 1);
		const broken = readAnnotationRecords(block("a").replace("<!-- agent-dashboard:manual-end -->", ""), "wiki/annotations/a.md");
		assert.equal(broken.records.length, 0); assert.match(broken.errors[0], /未闭合/);
	});
	await check("storage scope prevents legacy test or misplaced code records from entering formal papers", async () => {
		const st = f.storage(), ps = f.storage();
		const old = createReadingSession({ kind: "pdf", path: "missing.pdf", title: "Old fixture", fingerprint: f.sha("test") }); delete old.purpose;
		put(ps, "reading-test-sessions/" + old.id + ".json", old);
		const misplaced = createReadingSession({ ...old.source }); put(ps, "code-reading-sessions/" + misplaced.id + ".json", misplaced);
		const before = snapshot(ps), result = await readPaperLibrary(readonly(st), readonly(ps), options);
		assert.equal(result.papers.length, 0); assert.deepEqual(result.excluded, [{ kind: "session", id: old.id }]);
		assert.equal(result.readIssues.length, 2); assert.ok(result.readIssues.some(issue => /代码目录/.test(issue.message))); assert.equal(snapshot(ps), before);
	});
	await check("bad note metadata and broken session files do not hide valid records", async () => {
		const st = f.storage(), ps = f.storage(); put(st, "wiki/sources/good.md", frontmatter({ doi: "10.1234/good" }));
		put(st, "wiki/sources/bad.md", "---\n{broken}\n---\nKeep user text"); put(ps, "reading-sessions/broken.json", "{broken}");
		const before = snapshot(st), result = await readPaperLibrary(readonly(st), readonly(ps), options);
		assert.ok(find(result, "wiki/sources/good.md")); assert.deepEqual(find(result, "wiki/sources/bad.md").identifiers, {});
		assert.equal(result.readIssues.length, 2); assert.equal(snapshot(st), before);
	});
	await check("external PDF history stays on disk and is excluded from the active library", async () => {
		const st = f.storage(), ps = f.storage(), names = [];
		for (const name of [path.resolve(root, "../outside.pdf"), "../outside.pdf"]) {
			const old = createReadingSession({ kind: "pdf", path: name, title: "Same title", fingerprint: f.sha("outside") }); put(ps, "reading-sessions/" + old.id + ".json", old);
		}
		const before = snapshot(ps);
		const result = await readPaperLibrary({ ...readonly(st), read: async (name, max) => { names.push(name); return st.read(name, max); } }, readonly(ps), options);
		assert.equal(result.papers.length, 0); assert.equal(snapshot(ps), before); assert.ok(names.every(name => !name.includes("outside")));
	});
	await check("reading validation operates on memory copies and never performs startup recovery", async () => {
		const st = f.storage(), ps = f.storage(), old = createReadingSession({ kind: "pdf", path: "missing.pdf", title: "Running", fingerprint: f.sha("running") });
		old.nodes = [{ id: "node", status: "running", title: "Generating", question: "", content: "", error: "", createdAt: old.createdAt, parentId: null, branchId: null, evidence: [] }]; old.mainIds = ["node"];
		put(ps, "reading-sessions/" + old.id + ".json", old); const before = snapshot(ps);
		const result = await readPaperLibrary(readonly(st), readonly(ps), options); assert.equal(snapshot(ps), before);
		assert.equal(result.papers[0].objects[0].reading.explanation.generated, 0); assert.equal(JSON.parse(ps.files.values().next().value).nodes[0].status, "running");
	});
	await check("large PDF shelves stay browsable and verify late selections without reading unrelated PDFs", async () => {
		const { libraryNavigation } = loadReading("library/browser.ts");
		const pdf = Buffer.alloc(8 * 1024 * 1024);
		pdf.write("%PDF-1.4\n"); pdf.write("%%EOF", pdf.length - 5);
		const names = Array.from({ length: 100 }, (_, i) => "paper-" + String(i).padStart(3, "0") + ".pdf");
		const reads = [];
		let count = 31, changed = false, corrupt = false;
		const shelf = {
			async list(dir) { return dir === "Shelf" ? names.slice(0, count).map(name => ({ name, directory: false })) : []; },
			async read(name, limit) {
				reads.push(name);
				assert.ok(name.startsWith("Shelf/") && limit >= pdf.length);
				return corrupt ? Buffer.from("invalid") : changed ? Buffer.from("%PDF-1.4\nReplacement\n%%EOF") : pdf;
			}
		};
		const scan = (verifyPdfPath, signal) => readPaperLibrary(shelf, readonly(f.storage()), { ...options, paperDirectory: "Shelf", verifyPdfPath, signal });
		for (count of [31, 33, 100]) {
			reads.length = 0;
			const result = await scan(), last = "Shelf/" + names[count - 1];
			assert.equal(result.papers.length, count);
			assert.ok(reads.length < 10 && result.stats.bytesRead === reads.length * pdf.length);
			const pending = find(result, last).objects[0];
			assert.equal(pending.source.verification.state, "unverified");
			assert.equal(pending.capabilities.openOriginal.available, false);
			assert.throws(() => libraryNavigation(pending, result), /核验/);
		}
		const last = "Shelf/" + names[99];
		const { topicPdfSources } = loadReading("topic-learning/library-pdfs.ts");
		const deferred = await scan();
		const resolve = () => topicPdfSources(deferred, { mode: "selected", papers: ["source:" + last] }, () => shelf, new AbortController().signal);
		reads.length = 0;
		const scoped = await resolve();
		assert.deepEqual(reads, [last]);
		assert.equal(scoped.stats.filesRead, deferred.stats.filesRead + 1);
		assert.equal(find(scoped, last).objects[0].source.verification.state, "verified");
		assert.equal(find(deferred, last).objects[0].source.verification.state, "unverified");
		reads.length = 0;
		const fresh = await scan(last), target = find(fresh, last).objects[0];
		assert.deepEqual(reads, [last]);
		assert.equal(libraryNavigation(target, fresh).path, last);
		changed = true;
		const replaced = await scan(last);
		assert.throws(() => libraryNavigation(target, replaced), /版本已变化/);
		corrupt = true;
		await assert.rejects(resolve(), /无法核验/);
		const invalid = await scan(last);
		assert.ok(invalid.readIssues.some(issue => issue.path === last));
		assert.ok(find(invalid, "Shelf/" + names[0]));
		const controller = new AbortController(); controller.abort();
		await assert.rejects(scan(last, controller.signal), /abort/i);
	});
	await check("package discovery and loose papers share one directory inventory only within a scan", async () => {
		const visits = new Map(), count = 2100;
		const shelf = {
			async list(dir) {
				visits.set(dir, (visits.get(dir) || 0) + 1);
				if (dir === "papers") return Array.from({ length: count }, (_, i) => ({ name: "p" + i, directory: true }));
				return dir.startsWith("papers/") ? [{ name: "paper.md", directory: false }] : [];
			},
			async read() { return Buffer.from("Article"); },
		};
		const scan = () => readPaperLibrary(shelf, readonly(f.storage()), options);
		const result = await scan();
		assert.equal(result.papers.length, count);
		assert.equal(result.complete, true);
		assert.equal(visits.get("papers"), 1);
		assert.equal(visits.get("papers/p0"), 1);
		assert.ok(result.stats.directoriesRead < count + 20);
		await scan();
		assert.equal(visits.get("papers/p0"), 2);
	});
	await check("a mixed shelf stays usable when text exhausts the scan budget without implying verification", async () => {
		const local = f.storage(), records = readonly(f.storage());
		put(local, "papers/a.md", "first");
		put(local, "papers/b.md", "overflow");
		put(local, "papers/c.pdf", "%PDF-1.4\nBody\n%%EOF");
		const reads = [], io = { ...readonly(local), async read(name, max) { reads.push(name); return local.read(name, max); } };
		const scan = extra => readPaperLibrary(io, records, { ...options, maxBytes: 5, ...extra });
		const result = await scan();
		assert.equal(result.complete, false);
		assert.ok(result.readIssues.some(issue => /预算/.test(issue.message) && issue.blocksRecords !== false));
		assert.equal(result.stats.bytesRead, 5);
		assert.deepEqual(reads, ["papers/a.md"]);
		assert.equal(find(result, "papers/a.md").objects[0].source.verification.state, "verified");
		assert.equal(find(result, "papers/c.pdf").objects[0].source.verification.state, "unverified");
		assert.equal(find(result, "papers/b.md"), undefined);
		await assert.rejects(scan({ sourcePaths: ["papers/a.md", "papers/b.md"] }), /预算/);
		put(local, "papers/d.md", "ok");
		const partial = await scan({ maxBytes: 7 });
		assert.equal(partial.stats.bytesRead, 7);
		assert.ok(find(partial, "papers/d.md"));
		assert.equal(partial.complete, false);
		const target = "papers/0.pdf";
		put(local, target, "%PDF-1.4\nTarget\n%%EOF");
		await assert.rejects(scan({ verifyPdfPath: target }), /预算/);
		const verified = await scan({ verifyPdfPath: target, maxBytes: local.files.get(target).length });
		assert.equal(verified.complete, false);
		assert.equal(find(verified, target).objects[0].source.verification.state, "verified");
		const controller = new AbortController();
		const cancelled = { ...io, async read(name, max) { controller.abort(); return io.read(name, max); } };
		await assert.rejects(readPaperLibrary(cancelled, records, { ...options, maxBytes: 5, signal: controller.signal }), /abort/i);
	});
	await check("deferred PDF metadata cannot exceed the projection ceiling or suppress already listed rows", async () => {
		const folders = ["a", "b", "c"];
		const io = {
			async list(dir) {
				if (dir === "papers") return folders.map(name => ({ name, directory: true }));
				if (!dir.startsWith("papers/")) return [];
				return Array.from({ length: 3400 }, (_, i) => ({ name: i + ".pdf", directory: false }));
			},
			async read() { assert.fail("the list must not read PDF bytes"); },
		};
		const result = await readPaperLibrary(io, readonly(f.storage()), { ...options, maxBytes: 1024 });
		assert.equal(result.stats.filesRead, 0);
		assert.equal(result.papers.length, 10000);
		assert.equal(result.complete, false);
		assert.equal(result.readIssues.filter(issue => /预算/.test(issue.message)).length, 1);
		assert.ok(result.papers.every(p => !p.objects[0].capabilities.openOriginal.available));
	});
	await check("cancellation and byte budgets fail visibly without mutating any storage", async () => {
		const controller = new AbortController(); controller.abort(); await assert.rejects(readPaperLibrary(v, p, { ...options, signal: controller.signal }), /abort/i);
		const before = snapshot(vault); await assert.rejects(readPaperLibrary(v, p, { ...options, maxBytes: 1 }), /预算/);
		assert.equal(snapshot(vault), before);
	});
	console.log(`LIBRARY_READER_OK (${checks} memory scenarios; real validators, simulated legacy callback, no external services)`);
})().catch(error => { console.error(error); process.exitCode = 1; });
