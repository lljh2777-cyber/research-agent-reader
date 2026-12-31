"use strict";
// Vault, Clipper, PDF.js, model, knowledge search and append-only event storage all live in memory.
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { loadReading } = require("./reading-test-helpers");
const { parseEvidence, retrievalSummary } = loadReading("topic-learning/materials.ts");
const { topicTeachingRequest, prepareTopicTeachingRequest } = loadReading("topic-learning/teaching.ts");
const { topicRetrievalQuery } = loadReading("topic-learning/retrieval-query.ts");
const { comparisonColumns, comparisonRows, requestedRows, comparisonStats, mergeComparisons, comparisonGap } = loadReading("topic-learning/comparison.ts");
const { TopicSessionStore } = loadReading("topic-learning/store.ts");
const { TopicLearningService } = loadReading("topic-learning/service.ts");
const { TopicStudyStore } = loadReading("topic-learning/study-store.ts");
const { TopicStudyService } = loadReading("topic-learning/study-service.ts");
const { KnowledgeRetrievalService } = loadReading("retrieval/service.ts");
const { chunkDocument } = loadReading("retrieval/chunks.ts");
const { literalLearningBlock } = loadReading("learning/curated-block.ts");
const { topicExportContent } = loadReading("topic-learning/export.ts");
const hash = raw => createHash("sha256").update(raw).digest("hex");
const signal = new AbortController().signal;
const selected = (...papers) => ({ mode: "selected", papers });
const vault = { mode: "vault", papers: [] };
const clip = "@paper-clipper/" + "a".repeat(64) + "/paper.md";
const localClip = "Imported/Clipper/paper.md";
let pages = 0, destroyed = 0;
class TFile {
	constructor(path, body) { this.path = path; this.body = body; this.basename = path.split("/").at(-1).split(".")[0]; }
}
const obsidian = {
	TFile, Plugin: class { constructor(app) { this.app = app; } },
	PluginSettingTab: class {}, Modal: class {}, ItemView: class {}, Component: class {}, FuzzySuggestModal: class {}, SuggestModal: class {},
	async loadPdfJs() {
		return { getDocument: () => ({
			promise: Promise.resolve({ numPages: 2, async getPage(i) {
				pages++;
				return { getTextContent: async () => ({ items: [{ str: i === 1 ? "Abstract: calibration 1\nKeywords: hidden" : "calibration " + i }] }) };
			} }),
			async destroy() { destroyed++; },
		}) };
	},
};
function fixture(data) {
	const files = Object.entries(data).map(([path, body]) => new TFile(path, body));
	const get = path => files.find(file => file.path === path);
	return { vault: { getFileByPath: get, getAbstractFileByPath: get, getFiles: () => files,
		getMarkdownFiles: () => files.filter(f => f.path.endsWith(".md")),
		cachedRead: async f => f.body, read: async f => f.body, readBinary: async f => f.body.slice().buffer } };
}
const { previewPlanPapers } = loadReading("topic-learning/plan-materials.ts", { obsidian });
const { searchTopicMaterials: search } = loadReading("topic-learning/vault-materials.ts", { obsidian,
	"../library/clipper": { isClipperPath: path => path === clip, clipperDirectory: () => ({
		vaultFile: async path => { assert.equal(path, clip); return localClip; }, text: async () => "calibration protocol",
	}) },
});
function paper(path) {
	return { title: path, identifiers: {}, objects: [{ kind: "source", id: path, source: { path,
		format: path.endsWith(".xml") ? "jats" : "markdown", verification: { state: "verified" } } }] };
}
function annotation(sourcePath, selectedText, manual, id = "ann-a", overrides = {}) {
	const meta = { id, selectedText, sourcePath, sourceAnchor: { start: 0, end: selectedText.length, prefix: "", suffix: "" },
		excerpt: { version: 1, algorithm: "markdown-utf8-sha256", length: selectedText.length, digest: hash(selectedText), contextStart: 0, context: selectedText }, ...overrides };
	return [
		"<!-- agent-dashboard:annotation-start " + id + " -->",
		"<!-- agent-dashboard:annotation-meta " + JSON.stringify(meta) + " -->",
		"<!-- agent-dashboard:manual-start -->" + manual + "<!-- agent-dashboard:manual-end -->",
		"<!-- agent-dashboard:ai-start -->calibration protocol AI<!-- agent-dashboard:ai-end -->",
		"<!-- agent-dashboard:annotation-end " + id + " -->",
	].join("\n");
}
async function annotations() {
	for (const [source, sidecar] of [["A.md", "A.md.annotations.md"], [clip, localClip + ".批注.md"]]) {
		const app = fixture({ "A.md": "calibration protocol", [sidecar]: annotation(source, "calibration protocol", "calibration")
			+ "\n" + annotation("other.md", "calibration protocol", "unrelated", "ann-b") });
		const results = await search(app, [paper(source)], selected("source:" + source), "calibration protocol", signal);
		assert.deepEqual(results.map(c => c.kind), ["论文原文", "原句摘录", "个人批注"]);
		assert.equal(results[1].source, sidecar);
		assert.equal(results[1].digest, hash(app.vault.getFileByPath(sidecar).body));
		assert.equal(retrievalSummary({ materials: vault, citations: results }).distribution, "论文原文 1 · 原句摘录 1 · 个人批注 1");
	}
	const data = { "B.md": "calibration", "B.md.批注.md": annotation("B.md", "protocol", "calibration protocol") };
	const hits = await search(fixture(data), [paper("B.md")], selected("source:B.md"), "calibration protocol", signal);
	assert.deepEqual(hits.map(c => c.kind), ["个人批注", "论文原文"]);
}
async function runEvidence(app, library, materials, question) {
	const storage = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(storage));
	const rev = await topics.createMap(question, materials), id = rev.session.id;
	const store = new TopicStudyStore(storage);
	const service = new TopicStudyService(store, topics, (scope, _q, abort, query, report) =>
		search(app, library, scope, query, abort, undefined, report));
	const route = await service.start(id, rev.digest);
	let request;
	await service.generate(id, route, (await service.get(id, route)).head, { kind: "next" }, () => ({
		name: "mock", model: "test", complete: async r => { request = r; return "# 讲解\n\n证据 [1]"; },
	}));
	const study = await new TopicStudyService(new TopicStudyStore(storage), topics).get(id, route);
	return { request, evidence: study.nodes[0].attempts[0].evidence, report: topicExportContent(study, "session", "").text };
}
async function sourceKinds() {
	const note = "wiki/concepts/个人总结.md", original = "wiki/verified.md", translated = "paper.zh-CN.md";
	const app = fixture({ [note]: "研究方法：这是我的假设。", [original]: "研究方法：随机分组。",
		[translated]: "研究方法：中文译文。", "P.md": "研究方法：抽样。", "custom.md": "研究方法：笔记。", "bad.md": "研究方法：未确认。" });
	const bad = paper("bad.md"); bad.objects[0].source.verification.state = "invalid";
	const library = [paper(original), bad, { title: "自建笔记", objects: [{kind:"note",id:"custom.md", title:"笔记"}] }];
	const materials = selected(...[note, original, translated, "P.md", "custom.md"].map(p => "file:" + p));
	const q = "逐篇比较研究方法";
	const all = await search(app, library, vault, q, signal);
	const { request, evidence, report } = await runEvidence(app, library, materials, q);
	for (const [path, kind] of [[note, "知识笔记"], [original, "论文原文"], ["custom.md", "知识笔记"], [translated, "中文译文"], ["P.md", "论文原文"]]) {
		const index = evidence.citations.findIndex(c => c.source === path);
		assert.equal(evidence.citations[index]?.kind, kind, path);
		assert.equal(JSON.parse(request.prompt).excerpts[index].kind, kind);
		if (all.some(c => c.source === path)) assert.equal(all.find(c => c.source === path).kind, kind);
	}
	assert.deepEqual(comparisonColumns(evidence).map(c => c.paper.id), ["file:" + original, "file:P.md"]);
	assert.match(request.system, /匹配了 2\/10/); assert.match(report, /知识笔记 · 个人总结/);
	const preview = await previewPlanPapers(app, library, selected(...materials.papers,"file:bad.md"), signal);
	assert.deepEqual(preview.map(p => !!p.paper), [false,true,false,true,false,false]);
	assert.match(preview[0].note, /知识笔记/); assert.match(preview[2].note, /译文/);
	assert.deepEqual(await search(app, library, selected("file:bad.md"), q, signal), []);
	const moved = fixture({"personal.md":"---\ntype: concept\n---\n研究方法：个人理解。"});
	const one = selected("file:personal.md");
	assert.equal((await search(moved, [], one, q, signal))[0].kind,"知识笔记");
	assert.match((await previewPlanPapers(moved, [], one, signal))[0].note,/知识笔记/);
}
async function excerptVersions() {
	const old = "cohort: 120 participants", now = "cohort: 31 participants";
	const sidecar = [annotation("A.md", old, "cohort notes"), annotation("A.md", now, "", "ann-legacy", { excerpt: undefined, excerptListed: true }),
		annotation("A.md", old, "", "ann-hidden", { excerptListed: false })].join("\n");
	const app = fixture({ "A.md": now, "A.md.annotations.md": sidecar, "gone.md.annotations.md": annotation("gone.md", old, "") });
	const { request, evidence, report } = await runEvidence(app, [paper("A.md"),paper("gone.md")], vault, "cohort participants");
	assert.match(request.prompt, /31 participants/); assert.doesNotMatch(request.prompt, /120 participants/);
	assert.match(request.system, /原文已变化 1 条.*无法核验 2 条/);
	assert.deepEqual(evidence.scan.excludedExcerpts, { changed: 1, unverified: 2 });
	assert.match(report, /原文已变化 1 条.*无法核验 2 条/);
	assert.equal(app.vault.getFileByPath("A.md.annotations.md").body, sidecar);
	const missing = paper("gone.md");
	missing.objects[0].source.verification.state = "missing";
	const orphan = await runEvidence(app, [missing], selected("source:gone.md"), "cohort participants");
	assert.deepEqual(orphan.evidence.scan.excludedExcerpts, {changed:0,unverified:1});
	assert.equal(JSON.parse(orphan.request.prompt).excerpts,undefined);
	assert.throws(() => parseEvidence({...evidence, scan:{...evidence.scan, excludedExcerpts:{changed:-1,unverified:0}}}), /统计/);
	const shifted = annotation("A.md", old, "", "ann-shifted", { excerpt: { version:1,algorithm:"markdown-utf8-sha256",
		length: old.length + 1, digest: hash("!" + old), contextStart:0, context:old } });
	const moved = await search(fixture({"A.md":"!" + old,"A.md.annotations.md":shifted}), [], selected("file:A.md"), "participants", signal);
	assert(!moved.some(c => c.kind === "原句摘录"), "a digest alone cannot verify an anchor");
	const { pdfPageText, pdfReceipt, pdfExcerptId } = loadReading("annotations/pdf-excerpt.ts");
	const path = "trial.pdf", bytes = Uint8Array.of(1,2,3), quote = "calibration 2";
	const receipt = pdfReceipt(bytes, 2, 2, pdfPageText([{str:quote}]), 0, quote.length);
	const id = pdfExcerptId(path, receipt, 0, quote.length);
	const pdf = fixture({ [path]:bytes, [path+".annotations.md"]:annotation(path,quote,"",id,{excerpt:undefined,pdfExcerpt:receipt}) });
	const run = () => runEvidence(pdf, [], selected("file:" + path), "calibration");
	const good = await run();
	assert(good.evidence.citations.some(c => c.kind === "原句摘录")); assert.equal(good.evidence.scan.pdfReads, 1);
	const otherLayer = pdfReceipt(bytes, 2, 2, pdfPageText([{str:"calibration "},{str:"2"}]), 0, quote.length);
	const otherId = pdfExcerptId(path, otherLayer, 0, quote.length);
	const pdfSidecar = pdf.vault.getFileByPath(path+".annotations.md"), originalSidecar = pdfSidecar.body;
	pdfSidecar.body = annotation(path, quote, "", otherId, {excerpt:undefined,pdfExcerpt:otherLayer});
	const unverified = await run();
	assert.equal(unverified.evidence.scan.excludedExcerpts.unverified, 1);
	assert(!unverified.evidence.citations.some(c => c.kind === "原句摘录"));
	pdfSidecar.body = originalSidecar;
	pdf.vault.getFileByPath(path).body = Uint8Array.of(3,2,1);
	const replaced = await run();
	assert(!replaced.evidence.citations.some(c => c.kind === "原句摘录"));
	assert.equal(replaced.evidence.scan.excludedExcerpts.changed, 1);
}
async function passagesAndQuotas() {
	const xml = "<article><front><p>calibration hidden</p></front><body><sec><title>Analysis</title><p>We measured <italic>calibration</italic> &amp; accuracy.</p></sec></body></article>";
	const md = "---\r\ntitle: calibration hidden\r\n---\r\n# Methods\r\n###### Evaluation\r\nCalibration protocol.\r\n\r\nCalibration error.";
	const app = fixture({ "A.xml": xml, "B.md": md });
	for (const scope of [selected("source:A.xml", "source:B.md"), vault]) {
		const results = await search(app, [paper("A.xml"), paper("B.md")], scope, "校准", signal);
		assert.equal(results.length, 3);
		const [x] = results.filter(row => row.source === "A.xml");
		assert.equal(x.text, "We measured calibration & accuracy."); assert.equal(x.section, "Analysis");
		assert.equal(x.at, xml.indexOf("<p>We")); assert.equal(x.digest, hash(xml));
		for (const row of results.filter(row => row.source === "B.md")) {
			assert.equal(row.section, "Methods / Evaluation"); assert.equal(row.at, md.indexOf(row.text));
		}
	}
	assert.equal((await search(app, [], selected("file:A.xml"), "校准", signal))[0].section, "Analysis");
	const lines = (n, term) => Array.from({ length: n }, (_, i) => term + " " + i).join("\n\n");
	const paths = ["A.md", "B.md", "C.md"], papers = paths.map(paper);
	const many = fixture({ "A.md": lines(24, "calibration protocol"), "B.md": lines(3, "protocol"), "C.md": lines(2, "calibration") });
	assert.equal((await search(many, papers, selected("source:A.md"), "calibration", signal)).length, 8);
	const materials = selected(...paths.map(p => "source:" + p));
	const citations = await search(many, papers, materials, "calibration protocol", signal);
	assert.equal(citations.length, 16);
	assert.deepEqual(paths.map(p => citations.filter(c => c.source === p).length), [12, 2, 2]);
	assert.equal((await search(many, papers, vault, "calibration", signal)).length, 16);
	const library = Array.from({ length: 22 }, (_, i) => "paper" + i + ".md");
	const catalog = library.map(paper), selection = selected(...library.map(name => "source:" + name));
	const sample = fixture(Object.fromEntries(library.slice(0, 21).map((name, i) => [name, i === 20 ? "unrelated" : "calibration protocol"])));
	let coverage;
	const covered = await search(sample, catalog, selection, "calibration", signal, undefined, rows => coverage = rows);
	assert.equal(covered.length, 16);
	assert.equal(coverage.filter(r => r.status === "included").length, 16);
	assert.equal(coverage.filter(r => r.status === "limit").length, 4);
	assert.deepEqual(coverage.slice(-2).map(r => r.status), ["miss", "failed"]);
	for (const row of coverage) for (const n of row.numbers) assert.equal(covered[n-1].source, row.title);
	assert.deepEqual(parseEvidence({ materials: selection, citations: covered, coverage }).coverage, coverage);
	assert.throws(() => parseEvidence({ materials: selection, citations: covered, coverage: coverage.slice(1) }), /覆盖/);
	for (const count of [0, 8, 16]) assert.deepEqual(parseEvidence({ materials, citations: citations.slice(0, count) }).citations, citations.slice(0, count));
	assert.throws(() => parseEvidence({ materials, citations: [...citations, citations[0]] }), /数量/);
	assert.throws(() => parseEvidence({ materials, citations: [{ ...citations[0], section: 42 }] }), /章节/);
	const nodes = Array.from({ length: 9 }, (_, i) => ({ id: String(i), parentId: i ? String(i - 1) : null, branchId: i ? "b" : null,
		title: "交叉验证", question: "模型评估", content: '"'.repeat(24000) }));
	const study = { nodes, session: { intent: { topic: "机器学习" } } };
	const spec = { parentId: "8", branchId: "b", question: "具体怎么做？" };
	const query = topicRetrievalQuery(study, spec);
	for (const term of ["具体怎么做", "交叉验证", "机器学习", "模型评估"]) assert(query.includes(term));
	const english = fixture({ "wiki/methods/q.md": "Cross-validation separates training and evaluation." });
	assert.equal((await search(english, [], vault, query, signal)).length, 1);
	const request = topicTeachingRequest(study, spec, signal, undefined, { materials, citations: citations.map(c => ({
		...c, text: '"'.repeat(1200), title: "文".repeat(500), section: "章".repeat(500) })) });
	assert(request.prompt.length <= 64000);
	const prompt = JSON.parse(request.prompt);
	assert.equal(prompt.excerpts.length, 16); assert.equal(prompt.excerpts.at(-1).number, 16);
	assert(prompt.excerpts[0].section); assert.equal(prompt.context.length, 9); assert.equal(prompt.question, spec.question);
}
function sentRanges() {
	const nodes = Array.from({length:9}, (_,i) => ({ id:String(i), parentId:i ? String(i-1) : null, branchId:i ? "b" : null,
		question:"q".repeat(1300), content:'"'.repeat(2200) }));
	const plan = { modules:Array.from({length:12}, (_,i)=>({id:"unit-"+i, title:"课".repeat(125),
		question:"q".repeat(495), objective:"o".repeat(990), prerequisites:[]})) };
	const study = { nodes, session:{ intent:{topic:"课程",goal:"学".repeat(1995),background:"基".repeat(1995)}, plan } };
	const citations = Array.from({length:16}, (_,i)=>({kind:"论文原文",source:"p"+i+".md",title:"t".repeat(200),at:42,
		digest:"0".repeat(64),section:"s".repeat(161)+" / Results",text:"方法：抽样。"+"🐳".repeat(517)+"。本研究的局限是抽样范围小。"}));
	const materials = selected(...citations.map(c=>"file:"+c.source));
	const coverage = materials.papers.map((id,i)=>({id,title:id,status:"included",numbers:[i+1],comparison:{checks:{},local:[]}}));
	const evidence = { materials, citations, coverage };
	const previous = structuredClone(evidence);
	for (const dimension of ["局限","方法"]) {
		const spec = {parentId:"8",branchId:"b",question:"逐篇比较"+dimension+"，"+"q".repeat(1250)};
		const { request, sent } = prepareTopicTeachingRequest(study,spec,signal,undefined,evidence);
		assert(request.prompt.length <= 64000);
		const payload = JSON.parse(request.prompt);
		for (const [i, row] of payload.excerpts.entries()) {
			const c = citations[i], range = sent[i];
			assert.equal(row.text,(range.start ? "…" : "") + c.text.slice(range.start,range.end) + (range.end < c.text.length ? "…" : ""));
			assert.equal(row.section,c.section.slice(0,range.sectionEnd)+"…");
			assert.equal(row.title,c.title.slice(0,range.titleEnd)+"…");
			assert(!row.text.includes("\ufffd")); assert(!/[\uD800-\uDFFF]/u.test(row.text));
			assert(row.text.includes(dimension)); assert(!row.text.includes(dimension === "方法" ? "局限" : "方法"));
		}
		const saved = parseEvidence(JSON.parse(JSON.stringify({...evidence,sent})));
		const columns = comparisonColumns(saved);
		assert.deepEqual(comparisonStats(columns), {papers:16,covered:16,total:80,sent:16,filled:48,unknown:0});
		assert.match(request.system,/匹配了 16\/80/);
		assert.equal(columns[0].cells.get(dimension)[0].delivery,"sent");
		assert.equal(columns[0].cells.get("结果")[0].delivery,"local", "the heading providing the cue was clipped");
		assert.equal(columns[0].cells.get("结果")[0].cite.at,42);
		for (const bad of [sent.slice(1), [{...sent[0],end:1357},...sent.slice(1)], [{...sent[0],start:-1},...sent.slice(1)]])
			assert.throws(()=>parseEvidence({...saved,sent:bad}),/发送范围/);
	}
	assert.deepEqual(evidence,previous);
}
async function comparison() {
	sentRanges();
	await comparisonCoverage();
	const a = "# Objectives\nWhy choose A?\n# Sample\nWe enrolled 53 volunteers.\n# Methods\n" +
		Array.from({length:25}, (_,i)=>"We used methods " + i + ".").join("\n\n") +
		"\n# Results\nA was faster.\n# Limitations\nOne country.";
	const b = "本研究旨在评估 B。纳入 30 人。我们采用方案 B。结果显示差异很小。";
	const app = fixture({"A.md":a, "B.md":b, "C.md":"plain unrelated text", "B.md.批注.md":annotation("B.md","This is a limitation.", "局限是假设。")});
	const materials = selected("source:B.md", "source:A.md", "source:C.md", "source:missing.md");
	const question = "逐篇比较研究问题、样本、方法、结果和局限";
	assert.deepEqual(requestedRows(question), comparisonRows);
	assert.deepEqual(requestedRows("Compare methods\n逐篇比较结果"), ["方法"]);
	assert.deepEqual(requestedRows("如何实现？\n逐篇比较结果"), []);
	let coverage;
	const citations = await search(app, ["A.md","B.md","C.md","missing.md"].map(paper), materials, question, signal, undefined, rows => coverage = rows);
	const evidence = parseEvidence({materials, citations, coverage});
	const columns = comparisonColumns(evidence);
	assert.deepEqual(columns.map(c=>c.paper.id),materials.papers);
	assert.deepEqual(columns.map(c=>c.paper.status),["included","included","miss","failed"]);
	assert.deepEqual(columns.map(c=>c.cells.size),[4,5,0,0]);
	assert.match(comparisonGap(columns[0],"局限"),/未找到匹配/);
	assert.match(comparisonGap(columns[3],"样本"),/读取失败/);
	assert.equal(columns[0].cells.get("样本")[0].quote,"纳入 30 人。");
	assert.equal(columns[1].cells.get("局限")[0].quote,"One country.");
	for (const {paper, cells} of columns) for (const entries of cells.values()) for (const {number,cite,quote} of entries) {
		assert.equal(citations[number-1],cite); assert.equal("source:" + cite.source,paper.id);
		assert.equal(cite.kind,"论文原文"); assert(cite.text.includes(quote)); assert(paper.numbers.includes(number));
	}
	assert.deepEqual(comparisonColumns({materials,citations}), []);
	for (const kind of ["仅书目", "中文译文", "个人批注", "原句摘录", "知识笔记"]) {
		assert(comparisonColumns({...evidence,citations:citations.map(c=>({...c, kind}))}).every(c=> !c.cells.size));
	}
}
async function comparisonCoverage() {
	const paths=Array.from({length:8},(_,i)=>"Paper"+i+".md");
	const docs=Object.fromEntries(paths.map((path,i)=>[path,"# Objectives\nEvaluate transfer "+i+".\n# Sample\nWe enrolled "+(30+i)+" volunteers.\n# Methods\nControlled trial "+i+".\n# Results\nScore "+i+".\n# Limitations\nOne city "+i+"."]));
	const question="逐篇比较研究问题、样本、方法、结果和局限";
	async function retrieve(q,files=paths,data=docs) {
		const materials=selected(...files.map(p=>"file:"+p));let coverage,scan;
		const hits=await search(fixture(data),[],materials,q,signal,undefined,(r,s)=>{coverage=r;scan=s;});
		assert.equal(scan.files,files.length);
		return parseEvidence({materials,citations:hits.filter(c=>!c.previewOnly),coverage});
	}
	const evidence=await retrieve(question);
	assert.equal(evidence.citations.length,16);
	const oldColumns=comparisonColumns(evidence);
	assert.equal(comparisonStats(oldColumns).sent,0);
	assert.equal(comparisonStats(oldColumns).unknown,16);
	const cols=comparisonColumns({...evidence,sent:evidence.citations.map(c=>({start:0,end:c.text.length,titleEnd:c.title.length,sectionEnd:c.section.length}))});
	assert.deepEqual(cols.map(c=>c.cells.size),Array(8).fill(5));
	assert.deepEqual(comparisonStats(cols),{papers:8,covered:8,total:40,sent:16,filled:40,unknown:0});
	const local=evidence.coverage.flatMap(r=>r.comparison.local);
	assert.equal(local.length,24);
	for(const c of local) {
		assert.equal(c.kind,"论文原文"); assert.equal(c.digest,hash(docs[c.source]));
		assert(docs[c.source].startsWith(c.text,c.at));
	}
	const storage=memoryStorage(),topics=new TopicLearningService(new TopicSessionStore(storage));
	const rev=await topics.createMap(question,evidence.materials),id=rev.session.id;
	const service=new TopicStudyService(new TopicStudyStore(storage),topics,async (_s,_q,_a,_t,report)=>{
		report(evidence.coverage);return evidence.citations;
	});
	const route=await service.start(id,rev.digest);
	let request;
	const result=await service.generate(id,route,(await service.get(id,route)).head,{kind:"next"},()=>({name:"mock",model:"test",
		complete:async r=>{request=r;return JSON.stringify({title:"测试",content:"方法 [1]"});}}));
	assert.equal(JSON.parse(request.prompt).excerpts.length,16);
	assert(local.every(c=>!request.prompt.includes(c.text)));
	assert.match(request.system,/16\/40/);
	const reopened=await new TopicStudyService(new TopicStudyStore(storage),topics).get(id,route);
	const saved = reopened.nodes[0].attempts[0].evidence;
	assert.deepEqual(saved,{...evidence,sent:saved.sent});
	assert.equal(comparisonStats(comparisonColumns(saved)).sent,16);
	assert.match(topicExportContent(result.study,"session","").text,/16\/40.*40\/40/);
	const invalid=structuredClone(evidence);invalid.coverage[0].comparison.local[0].kind="个人批注";
	assert.throws(()=>parseEvidence(invalid),/比较/);
	const a=await retrieve("比较方法",paths.slice(0,2)), b=await retrieve("比较样本",paths.slice(1,3));
	const last=await retrieve("逐篇比较样本，请根据所选论文原文核对并标明出处。",paths.slice(-1));
	assert.equal(comparisonColumns(last)[0].cells.get("样本")[0].number,1);
	assert.match(comparisonGap(comparisonColumns(a)[0],"样本"),/未检索/);
	const round=(label,evidence)=>({label,evidence,used:new Set([1])});
	const merged=mergeComparisons([round("A",a),round("B",b)]);
	assert.equal(merged.length,3);assert.equal(merged[1].paper.id,"file:Paper1.md");
	assert.equal(merged[1].cells.get("样本")[0].label,"B");
	assert.equal(merged[1].cells.get("方法")[0].label,"A");
	const different=await retrieve("比较方法",paths.slice(0,2),{...docs,"Paper0.md":docs["Paper0.md"]+"\n\nDifferent version."});
	const changed=mergeComparisons([round("A",a),round("C",different)]);
	assert.equal(changed.length,3);assert.equal(changed.filter(c=>c.versionConflict).length,2);
	const bigPaths=Array.from({length:60},(_,i)=>"Big"+i+".md");
	const large=await retrieve(question,bigPaths,Object.fromEntries(bigPaths.map(path=>[path,comparisonRows.map(row=>"# "+row+"\n"+"文".repeat(1000)).join("\n")])));
	assert(Buffer.byteLength(JSON.stringify(large)) < 400*1024);
	assert(comparisonColumns(large).some(col=>comparisonRows.some(row=>/上限/.test(comparisonGap(col,row)))));
}
async function bibliographyOnly() {
	const paperId = "p-11111111-1111-1111-1111-111111111111";
	const library = [{ paperId, title: "Calibration study", identifiers: {}, objects: [{ kind: "record", id: paperId }] }];
	const { request, evidence, report } = await runEvidence(fixture({}), library, selected("record:" + paperId), "Calibration study 的样本量？");
	assert.deepEqual(JSON.parse(request.prompt).excerpts.map(e => e.kind), ["仅书目"]);
	assert.match(request.system, /仅书目信息用于定位/);
	assert.match(retrievalSummary(evidence).fallback, /仅命中书目/);
	assert.match(report, /仅命中书目/);
	assert.equal(comparisonColumns(evidence)[0].cells.size, 0);
}
async function planOutlines() {
	const raw = "# Study\n## 摘要\n原文\n" + literalLearningBlock("学习记录泄漏") + "\n## 方法\n不应提供的正文";
	const app = fixture({"A.md":raw, "wiki/qa/topic-learning/generated.md":"# AI", "wiki/annotations/A.md":raw});
	const source = paper("A.md");
	source.title = "Bibliographic title";
	const record = {title:"Metadata",objects:[{kind:"record",id:"meta"}]};
	const rows = await previewPlanPapers(app,[source,record],selected("source:A.md","record:meta","file:wiki/qa/topic-learning/generated.md","file:wiki/annotations/A.md","source:missing"),signal);
	assert.deepEqual(rows[0].paper,{index:0,title:"Bibliographic title",abstract:"原文",sections:["方法"]});
	assert.deepEqual(rows[1].paper,{index:1,title:"Metadata"});
	assert(rows.slice(2).every(r=>!r.paper && r.note));
	await assert.rejects(previewPlanPapers(app,[],vault,signal),/先选择文献/);
	const aborted = new AbortController(); aborted.abort();
	await assert.rejects(previewPlanPapers(app,[source],selected("source:A.md"),aborted.signal),/abort/i);
}
async function pdfCache() {
	const app = fixture({ "a.pdf": Uint8Array.of(1, 2) });
	const run = () => search(app, [], selected("file:a.pdf"), "校准", signal);
	const first = await run(); assert.deepEqual(first.map(c => c.page), [1, 2]);
	assert.deepEqual(await run(), first); assert.equal(pages, 2); assert.equal(destroyed, 1);
	app.vault.getFileByPath("a.pdf").body[1] = 3;
	assert.notEqual((await run())[0].digest, first[0].digest); assert.equal(pages, 4); assert.equal(destroyed, 2);
	const multi = fixture({ "a.pdf": Uint8Array.of(1,2), "b.pdf": Uint8Array.of(3,4,5), "wiki/sources/p.md":"calibration protocol" });
	const stats = [], all = () => search(multi,[paper("a.pdf"),paper("b.pdf")],vault,"calibration",signal,undefined,(rows,scan)=>{
		assert.deepEqual(rows,[]); stats.push(scan);
	});
	await all(); await all();
	assert.deepEqual(stats,Array(2).fill({files:3,pdfReads:2,pdfBytes:5}));
	assert.equal(pages,8,"second scan rechecks bytes without reparsing the same PDF pages");
	const fresh = fixture({"dir/unlisted.pdf":Uint8Array.of(4,5,6)}), scope = selected("file:dir/unlisted.pdf");
	const [preview] = await previewPlanPapers(fresh, [], scope, signal);
	assert.deepEqual(preview.paper,{index:0,title:"unlisted",abstract:"calibration 1"});
	assert.match(preview.note,/文件名/); assert.equal(pages,9);
	assert.deepEqual((await search(fresh,[],scope,"校准",signal)).map(c=>c.page),[1,2]);
	assert.equal(pages,11,"a preview never truncates a later full search");
	assert.throws(()=>parseEvidence({materials:vault,citations:[],scan:{files:1,pdfReads:2,pdfBytes:0}}),/统计/);
}
async function fileOnlyLookup() {
	const manuscript = "Temp/A.md", note = "wiki/sources/Example.md", other = "wiki/sources/unrelated.md";
	const app = fixture({ [manuscript]: "# Calibration\n\nCalibration protocol.", [note]: "Calibration hypothesis.", [other]: "Calibration elsewhere.",
		"paper.zh-CN.md": "Calibration translation.", "personal.md": "---\ntype: concept\n---\nCalibration idea.",
		"record.md": "---\ntype: topic-learning-record\n---\nCalibration generated." });
	const { default: Plugin } = loadReading("plugin.ts", { obsidian, electron: {}, "./sources/storage": { FileSourceStorage: class {} } });
	const { readKnowledgeDocuments } = loadReading("retrieval/vault.ts", { obsidian });
	const plugin = new Plugin(app), reads = [];
	let inspections = 0, enumerations = 0, scan;
	app.metadataCache = { getFileCache: () => ({}) };
	app.vault.cachedRead = async f => { reads.push(f.path); return f.body; };
	app.vault.getMarkdownFiles = app.vault.getFiles = () => { enumerations++; throw Error("out of scope"); };
	plugin.readingPluginDirectory = () => "unused";
	plugin.inspectPaperLibrary = async () => { inspections++; throw Error("文献读取超过总预算"); };
	plugin.settings = { knowledgeRetrievalMode:"lexical" };
	const lookup = scope => plugin.getTopicStudy().lookup(scope, "Calibration", signal, "Calibration", (_, stats) => { scan = stats; });
	const scope = selected("file:" + manuscript);
	for (let i = 0; i < 3; i++) {
		const [hit] = await lookup(scope);
		assert.equal(hit.source, manuscript); assert.equal(hit.kind, "论文原文");
		assert.deepEqual(scan, { files:1, pdfReads:0, pdfBytes:0 });
	}
	assert.deepEqual(reads, Array(3).fill(manuscript));
	assert.equal((await plugin.previewTopicPapers(scope, signal))[0].paper.title, "Calibration");
	assert.equal((await lookup(selected("file:personal.md")))[0].kind, "知识笔记");
	assert.equal((await lookup(selected("file:paper.zh-CN.md")))[0].kind, "中文译文");
	await assert.rejects(lookup(selected("file:record.md")), /学习问答记录/);
	plugin.settings.knowledgeRetrievalMode = "hybrid";
	const service = new KnowledgeRetrievalService((signal, scope) => readKnowledgeDocuments(app, signal, scope),
		{ read:async () => null }, { rerank:async () => [{ index:0, score:1 }] }, () => "hybrid");
	plugin.getKnowledgeService = () => service;
	reads.length = 0;
	assert.equal((await lookup(selected("file:" + note)))[0].kind, "知识笔记");
	assert.deepEqual(reads, [note, note, note]); assert.equal(scan.files, 3); assert.equal(scan.rankingReads, 2);
	assert.equal(enumerations, 0); assert.equal(inspections, 0);
	await assert.rejects(lookup(selected("file:" + manuscript, "note:" + note)), /总预算/);
	assert.equal(inspections, 1, "mixed references still require library identity");
	plugin.inspectPaperLibrary = async () => ({ papers:[{ title:note, objects:[{kind:"note", title:note, id:note}] }], stats:{filesRead:7} });
	await lookup(selected("note:" + note));
	assert.deepEqual(scan, { files:10, libraryReads:7, rankingReads:2, pdfReads:0, pdfBytes:0 });
	const evidence = { materials:vault, citations:[], scan };
	assert.deepEqual(parseEvidence(evidence).scan, scan);
	assert.throws(() => parseEvidence({ ...evidence, scan:{ ...scan, libraryReads:10 } }), /统计/);
	assert.throws(() => parseEvidence({ ...evidence, scan:{ ...scan, rankingReads:-1 } }), /统计/);
}
async function managedFileLookup() {
	const body = "Calibration study.", path = "wiki/Imported/A.md", broken = "papers/broken/article.md";
	const app = fixture({ [path]:body, [broken]:body }), reads = [];
	class FileSourceStorage {
		async list(dir) {
			if (dir === "wiki/Imported") return [{name:"A.md"}, {name:"Unrelated.md"}];
			if (dir === "papers") return [{name:"broken", directory:true}, {name:"other", directory:true}];
			if (dir === "papers/broken") return [{name:"_source", directory:true}, {name:"article.md"}];
			return [];
		}
		async read(name) { reads.push(name); return Buffer.from(name === path ? body : "{}"); }
	}
	const { default: Plugin } = loadReading("plugin.ts", { obsidian, electron: {}, "./sources/storage": { FileSourceStorage } });
	const plugin = new Plugin(app);
	plugin.settings = { knowledgeRetrievalMode:"lexical", libraryDirectories:{ papers:"wiki/Imported", notes:"Notes" } };
	plugin.getActiveVaultRoot = () => process.cwd();
	plugin.readingPluginDirectory = () => "unused";
	plugin.inspectPaperLibrary = async () => { throw Error("unexpected full inspection"); };
	let scan;
	const lookup = name => plugin.getTopicStudy().lookup(selected("file:" + name), "Calibration", signal, "Calibration", (_, stats) => { scan = stats; });
	assert.equal((await lookup(path))[0].kind, "论文原文", "verified original wins over folder classification");
	assert.deepEqual(reads, [path]); assert.equal(scan.libraryReads, 1); assert.equal(scan.files, 2);
	assert.deepEqual(await lookup(broken), []);
	assert.deepEqual(reads, [path, "papers/broken/_source/manifest.json"]);
	assert.match((await plugin.previewTopicPapers(selected("file:" + broken), signal))[0].note, /排除/);
}
async function knowledge() {
	const path = "wiki/sources/example.md", other = "wiki/sources/other.md";
	const text = "## A\nA semantic match.\n\n## B\nCalibration evaluated.";
	const app = fixture({ [path]: text, [other]: "Outside selection" });
	const doc = { path, title: "Example", text, hash: hash(text), aliases: [], origins: [path] };
	const chunks = chunkDocument(doc);
	const snapshot = { vectors: new Map(chunks.map((chunk, i) => [chunk.vectorKey, [1 - i]])), documentHashes: { [path]: doc.hash } };
	const { default: Plugin } = loadReading("plugin.ts", { obsidian, electron: {}, "./sources/storage": { FileSourceStorage: class {} } });
	const plugin = new Plugin(app);
	plugin.readingPluginDirectory = () => "unused";
	plugin.inspectPaperLibrary = async () => ({ papers: [{ title: "Example", objects: [{ kind: "note", title: "Example", id: path }] }] });
	plugin.getTopicLearning = () => ({});
	let reranks = 0, embeddings = 0;
	const service = new KnowledgeRetrievalService(async () => [doc], { read: async () => snapshot }, {
		embed: async () => { embeddings++; return [[1]]; },
		rerank: async (_, inputs) => { reranks++; return inputs.map((input, index) => ({ index, score: input.includes("semantic") ? 1 : 0.5 })); },
	}, () => plugin.settings.knowledgeRetrievalMode);
	plugin.getKnowledgeService = () => service;
	const scope = selected("note:" + path);
	const lookup = mode => {
		plugin.settings = { knowledgeRetrievalMode: mode };
		return plugin.getTopicStudy().lookup(scope, "为什么？", signal, "为什么？\n校准");
	};
	assert.deepEqual((await lookup("lexical")).map(c => c.section), ["B"]);
	assert.equal(reranks, 0);
	assert.deepEqual((await lookup("hybrid")).map(c => c.section), ["A", "B"]);
	assert.equal(embeddings, 1); assert.equal(reranks, 1);
	assert.deepEqual((await lookup("rerank")).map(c => c.section), ["B"]);
	assert.equal(reranks, 2);
	plugin.searchKnowledge = async () => { throw Error("offline"); };
	assert.deepEqual((await lookup("hybrid")).map(c => c.section), ["B"]);
	let options;
	plugin.searchKnowledge = async (_, opts) => {
		options = opts;
		return { mode: "hybrid", hits: [{ ...chunks[0], hash: "0".repeat(64) }, { ...chunks[0], path: other, hash: hash("Outside selection") }] };
	};
	assert.deepEqual((await lookup("hybrid")).map(c => c.section), ["B"]);
	assert.deepEqual(options.paperPaths, [path]); assert.equal(options.signal, signal);
	const cancel = new AbortController();
	await assert.rejects(search(app, [], vault, "校准", cancel.signal, async () => { cancel.abort(); throw Error("offline"); }), /abort/i);
}
function memoryStorage() {
	const files = new Map(), dirs = new Set();
	return {
		async read(path) { return files.get(path) ?? null; },
		async mkdir(path) { dirs.add(path); },
		async create(path, bytes) { assert(!files.has(path)); files.set(path, Buffer.from(bytes)); },
		async list(path) {
			const prefix = path + "/";
			return [...dirs, ...files.keys()].filter(key => key.startsWith(prefix) && !key.slice(prefix.length).includes("/"))
				.map(key => ({ name: key.slice(prefix.length), directory: dirs.has(key) }));
		},
	};
}
function verifyFallbackPanel(study) {
	const { TopicStudyPanel } = loadReading("views/topic-study.ts", { obsidian });
	const elements = [];
	class Element {
		dataset = {};
		createEl(tag, options = {}) {
			const el = Object.assign(new Element(), { tag, parentElement: this, ...options });
			elements.push(el);
			return el;
		}
		createDiv() { return this.createEl("div"); }
		createSpan(options) { return this.createEl("span", options); }
		setText(text) { this.text = text; }
		setAttribute() {}
		addClass() {}
	}
	const root = new Element(), panel = new TopicStudyPanel({}, root, { getTopicStudy: () => ({}) }, { source: () => ({}) });
	panel.controller.study = study;
	panel.controller.busy = true;
	panel.materials = vault;
	panel.renderAnswer(root, study.nodes.at(-1));
	const summary = elements.find(el => el.tag === "summary" && el.text.includes("检索摘要"));
	assert.equal(summary.parentElement.tag, "details");
	assert.match(summary.text, /整个知识库.*命中 0 条/);
	const notice = elements.find(el => el.cls === "rar-study-fallback");
	assert.equal(notice.parentElement.tag, "article");
	assert.match(notice.text, /未检出直接证据.*一般知识/);
}
async function excludeGeneratedLearning() {
	const storage = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(storage));
	const store = new TopicStudyStore(storage), marker = "priorlearningonly";
	const service = new TopicStudyService(store, topics);
	const initial = await topics.createMap("主题", { mode: "free", papers: [] });
	const id = initial.session.id, route = await service.start(id, initial.digest);
	await service.generate(id, route, (await service.get(id, route)).head, { kind: "next" }, () => ({
		name: "memory", model: "mock", complete: async () => JSON.stringify({ title: "旧回答", content: marker }),
	}));
	const saved = topicExportContent(await service.get(id, route), "session", "").text;
	const path = "wiki/methods/actual.md";
	const body = ["Real finding before.", literalLearningBlock(marker + " 📝"), "Real finding after."].join("\r\n\r\n");
	const app = fixture({
		"wiki/qa/topic-learning/old.md": marker, "wiki/qa/answer-excerpts/old.md": marker,
		"wiki/methods/moved.md": saved, "wiki/methods/cache.md": marker,
		"wiki/methods/large.md": "---\r\ntype: 'topic-learning-record'\r\n---\r\n" + marker + " ".repeat(250000),
		"wiki/methods/clip.md": "---\ntype: learning-answer-excerpt\n---\n" + marker,
		"wiki/qa/reading.md": "---\ntype: qa\n---\n" + marker,
		[path]: body,
	});
	app.metadataCache = { getFileCache: file => file.path.endsWith("/cache.md") ? { frontmatter: { type: "topic-learning-record" } } : undefined };
	const papers = [{ title: "linked note", objects: [{ kind: "note", id: "wiki/methods/moved.md", title: "moved" }] }];
	assert.deepEqual(await search(app, papers, vault, marker, signal), []);
	await assert.rejects(search(app, papers, selected("file:wiki/methods/moved.md"), marker, signal), /学习问答记录/);
	const { readKnowledgeDocuments } = loadReading("retrieval/vault.ts", { obsidian });
	assert.deepEqual((await readKnowledgeDocuments(app)).map(d => d.path), [path]);
	const real = await search(app, papers, vault, "Real finding", signal);
	assert.deepEqual(real.map(c => c.at), [0, body.indexOf("Real finding after.")]);
	assert(real.every(c => c.digest === hash(body) && body.startsWith(c.text, c.at) && !c.text.includes(marker)));
	const ranked = await search(app, papers, vault, marker, signal, async () => ({ mode: "hybrid", hits: [
		{ path: "wiki/methods/moved.md", hash: hash(saved), start: 0, end: saved.length },
		{ path, hash: hash(body), start: body.indexOf(marker), end: body.indexOf(marker) + marker.length },
	] }));
	assert.deepEqual(ranked, []);
	const again = await topics.createMap(marker, vault);
	const fresh = new TopicStudyService(store, topics, (scope, question, abort) => search(app, papers, scope, question, abort));
	const nextId = again.session.id, nextRoute = await fresh.start(nextId, again.digest);
	let sent;
	await fresh.generate(nextId, nextRoute, (await fresh.get(nextId, nextRoute)).head, { kind: "next" }, () => ({
		name: "memory", model: "mock", complete: async req => { sent = JSON.parse(req.prompt); return "# 说明\n\n无直接证据"; },
	}));
	assert.equal(sent.excerpts, undefined);
	verifyFallbackPanel(await fresh.get(nextId, nextRoute));
}
async function fallback() {
	const storage = memoryStorage(), topics = new TopicLearningService(new TopicSessionStore(storage));
	const store = new TopicStudyStore(storage);
	const app = fixture({ "A.md": "unrelated", "wiki/concepts/B.md": "unrelated" });
	const queries = [];
	const service = new TopicStudyService(store, topics, (scope, question, abort, query) => {
		queries.push(query);
		return search(app, [], scope, query, abort);
	});
	const initial = await topics.createMap("如何校准？", selected("file:A.md"));
	const id = initial.session.id, route = await service.start(id, initial.digest);
	const requests = [];
	const backend = () => ({ name: "memory", model: "mock", complete: async request => {
		requests.push(request); return JSON.stringify({ title: "讲解", content: "一般知识示例" });
	} });
	let state = await service.get(id, route);
	await service.generate(id, route, state.head, { kind: "next" }, backend);
	state = await service.get(id, route);
	const ask = { kind: "ask", parentId: state.nodes[0].id, question: "为什么？", newBranch: false };
	await service.generate(id, route, state.head, ask, backend, undefined, vault);
	assert.match(queries[1], /为什么？\n如何校准/);
	state = await new TopicStudyService(store, topics).get(id, route);
	assert.equal(state.nodes.length, 2); assert.equal(requests.length, 2);
	verifyFallbackPanel(state);
	for (const [index, node] of state.nodes.entries()) {
		assert.equal(node.status, "done");
		const evidence = node.attempts[0].evidence, summary = retrievalSummary(evidence);
		assert.equal(evidence.materials.mode, index ? "vault" : "selected");
		assert.equal(summary.scope, index ? "整个知识库" : "选定文献"); assert.equal(summary.count, 0);
		assert.match(summary.fallback, /未检出直接证据.*一般知识/);
		assert.match(requests[index].system, /模型一般知识/); assert(!requests[index].system.includes("仅凭"));
		assert.equal(JSON.parse(requests[index].prompt).excerpts, undefined);
	}
	await assert.rejects(service.generate(id, route, state.head, ask, backend, undefined, selected("file:A.md", "file:missing.pdf")), /missing\.pdf/);
	assert.equal(requests.length, 2);
}
(async () => {
	await fileOnlyLookup(); await managedFileLookup(); await bibliographyOnly();
	await sourceKinds(); await annotations(); await passagesAndQuotas(); await planOutlines(); await pdfCache(); await excerptVersions(); await comparison(); await knowledge(); await fallback(); await excludeGeneratedLearning();
	console.log("TOPIC_STAGE3_RETRIEVAL_OK");
})().catch(error => { console.error(error); process.exitCode = 1; });
