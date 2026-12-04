"use strict";

// Memory Vault with real receipts, persistence and PDF page coordinates.
const assert = require("node:assert/strict");
const path = require("node:path");
const { loadReading } = require("./reading-test-helpers");

class TFile {
	constructor(filePath) {
		this.path = filePath;
		this.extension = path.posix.extname(filePath).slice(1);
		this.basename = path.posix.basename(filePath, "." + this.extension);
	}
}

const text = "alpha beta gamma delta";
const pageItems = [{ str: text, hasEOL: false }];
const obsidian = {
	TFile, normalizePath: value => value, MarkdownView: class {},
	loadPdfJs: async () => ({ getDocument: () => ({
		promise: Promise.resolve({ numPages: 2, getPage: async () => ({ getTextContent: async () => ({ items: pageItems }) }) }),
		destroy: async () => {},
	}) }),
};
const { AnnotationService } = loadReading("annotations/annotation-service.ts", { obsidian });
const { excerptRevision } = loadReading("annotations/excerpt.ts");
const { pdfPageText, pdfReceipt } = loadReading("annotations/pdf-excerpt.ts");
const { coloredSpans } = loadReading("annotations/color-ranges.ts");

function fixture() {
	const files = new Map();
	const put = (name, data) => {
		const file = new TFile(name);
		files.set(name, { file, data });
		return file;
	};
	const md = "papers/source.md", pdf = "papers/source.pdf", bytes = Buffer.from("%PDF-color-test");
	put(md, text);
	put(pdf, bytes);
	const vault = {
		getMarkdownFiles: () => [...files.values()].map(entry => entry.file).filter(f => f.extension === "md"),
		getAbstractFileByPath: name => files.get(name)?.file,
		read: async file => files.get(file.path).data,
		readBinary: async file => Uint8Array.from(files.get(file.path).data).buffer,
		create: async (name, data) => put(name, data),
		createFolder: async name => files.set(name, { file: { path: name } }),
		process: async (file, transform) => { const entry = files.get(file.path); entry.data = transform(entry.data); },
	};
	const service = new AnnotationService({ vault }, {});
	const selection = (quote, page) => {
		const start = text.indexOf(quote), end = start + quote.length;
		assert.ok(start >= 0);
		return {
			sourcePath: page ? pdf : md, selectedText: quote, sourceStart: start, sourceEnd: end,
			prefix: text.slice(0, start), suffix: text.slice(end), anchorRect: {}, section: "", context: text,
			...(page ? { pdfExcerpt: pdfReceipt(bytes, page, 2, pdfPageText(pageItems), start, end) } : { sourceRevision: excerptRevision(text) }),
		};
	};
	return { files, service, vault, selection };
}

(async () => {
	const { files, service, vault, selection } = fixture();
	const load = r => service.loadAnnotation(r.annotationPath, r.id);
	const pieces = r => coloredSpans(r).map(s => r.selectedText.slice(s.start, s.end));
	const first = selection("alpha beta gamma"), second = selection("beta gamma delta");
	const a = await service.markExcerpt(first, "green"), b = await service.markExcerpt(second, "blue");
	const noted = await service.updateAnnotation(a, { manualText: "Keep this note", mark: "annotation" });
	const selected = selection("eta ga");
	assert.equal(await service.clearExcerptColor(selected), 2);
	assert.deepEqual(pieces(await load(a)), ["alpha b", "mma"]);
	assert.deepEqual(pieces(await load(b)), ["b", "mma delta"]);
	assert.equal(await service.clearExcerptColor(selected), 0);
	assert.deepEqual((await load(a)).excerpt, a.excerpt);
	assert.equal((await load(a)).annotationMarkedAt, noted.annotationMarkedAt);
	assert.equal((await load(a)).manualText, "Keep this note");
	assert.equal((await load(b)).excerptListed, true);
	assert.equal(files.get(first.sourcePath).data, text);

	const recolored = await service.markExcerpt(first, "green");
	assert.deepEqual(pieces(recolored), [first.selectedText]);
	assert.equal((await load(a)).colorRanges, undefined);
	// Older color-only records can contain an excerpt note without a personal annotation mark.
	const legacy = files.get(b.annotationPath);
	const startMarker = "<!-- agent-dashboard:annotation-start " + b.id + " -->";
	const endMarker = "<!-- agent-dashboard:annotation-end " + b.id + " -->";
	const start = legacy.data.indexOf(startMarker), end = legacy.data.indexOf(endMarker, start);
	assert.ok(start >= 0 && end > start);
	const block = legacy.data.slice(start, end)
		.replace(/"excerptMarkedAt":"[^"]+",/, "")
		.replace("<!-- agent-dashboard:manual-start -->", "<!-- agent-dashboard:manual-start -->\nExcerpt memo");
	legacy.data = legacy.data.slice(0, start) + block + legacy.data.slice(end);
	assert.equal(await service.clearExcerptColor(selection(text)), 2);
	const cleared = await load(b);
	assert.equal(cleared.excerptMarkedAt, b.createdAt);
	assert.equal(cleared.annotationMarkedAt, undefined);
	assert.equal(cleared.color, undefined);
	assert.equal(cleared.colorRanges, undefined);
	assert.equal(cleared.selectedText, b.selectedText);
	assert.deepEqual(cleared.excerpt, b.excerpt);
	assert.equal(cleared.excerptListed, true);
	assert.equal(cleared.manualText, "Excerpt memo");
	assert.equal((await service.markExcerpt(second, "blue")).annotationMarkedAt, undefined);

	await service.markExcerpt(first, "red");
	const originalProcess = vault.process;
	vault.process = async (file, fn) => {
		const entry = files.get(file.path);
		entry.data = entry.data.replace("Keep this note", "Concurrent personal edit");
		return originalProcess(file, fn);
	};
	await assert.rejects(service.clearExcerptColor(selected), /已被修改/);
	assert.equal((await load(a)).manualText, "Concurrent personal edit");
	assert.equal((await load(a)).colorRanges, undefined);
	vault.process = originalProcess;
	files.get(first.sourcePath).data = text + " changed";
	await assert.rejects(service.clearExcerptColor(selected), /版本已变化/);
	assert.equal((await load(a)).color, "red");

	const p1 = await service.markExcerpt(selection("beta gamma", 1), "blue");
	const p2 = await service.markExcerpt(selection("beta gamma", 2), "green");
	assert.equal(await service.clearExcerptColor(selection("eta ga", 2)), 1);
	assert.deepEqual(pieces(await load(p1)), ["beta gamma"]);
	assert.deepEqual(pieces(await load(p2)), ["b", "mma"]);
	const oldSelection = selection("beta", 2);
	files.get(oldSelection.sourcePath).data = Buffer.from("different PDF");
	await assert.rejects(service.clearExcerptColor(oldSelection), /PDF 文件版本已变化/);
	assert.deepEqual(pieces(await load(p2)), ["b", "mma"]);
	console.log("ANNOTATION_COLOR_CLEAR_OK (overlap, retained records, recolor, idempotence, conflicts, revisions and PDF pages)");
})().catch(error => { console.error(error); process.exitCode = 1; });
