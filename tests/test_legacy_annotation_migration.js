"use strict";
// Memory-only verification of old-file retention and copy-before-move behavior.
const assert = require("node:assert/strict");
const { loadReading } = require("./reading-test-helpers");

class TFile {
	constructor(path, text) {
		this.path = path; this.name = path.split("/").pop();
		this.basename = this.name.slice(0, -3); this.stat = { size: Buffer.byteLength(text) };
	}
}
class FileSystemAdapter {
	constructor(files) { this.files = files; }
	async exists(path) { return this.files.has(path); }
	async read(path) { return this.files.get(path).text; }
	async rename(from, to) {
		assert.ok(!this.files.has(to));
		this.files.set(to, this.files.get(from)); this.files.delete(from);
		if (this.lateError) throw Error("rename reported an error after moving");
	}
}
const mocks = {
	obsidian: { TFile, FileSystemAdapter, normalizePath: path => path }, electron: {},
	"../runtime/trusted-vault-fs": {
		ensureTrustedVaultDirectory: async () => ({ realPath: "/memory/.agent-trash" }),
		resolveTrustedVaultPath: async () => ({}),
	},
	"node:fs/promises": { mkdtemp: async () => "/memory/.agent-trash/test-batch" },
};
const { previewLegacyExcerpts, migrateLegacyExcerpts } = loadReading("annotations/legacy-annotation-migration.ts", mocks);
const { AnnotationService } = loadReading("annotations/annotation-service.ts", mocks);
const { prepareExcerpt, excerptRevision } = loadReading("annotations/excerpt.ts");

const sourcePath = "papers/example/paper.md", source = "one two three";
const { id, receipt } = prepareExcerpt({
	sourcePath, sourceRevision: excerptRevision(source), selectedText: "one", sourceStart: 0, sourceEnd: 3, prefix: "", suffix: " two three",
}, source);
const from = "wiki/annotations/" + id + ".md", to = sourcePath + ".annotations.md";
const block = new AnnotationService({}, {}).renderRecord({
	sourcePath, id, annotationPath: from, selectedText: "one", section: "", sourceAnchor: { start: 0, end: 3, prefix: "", suffix: " two three" },
	excerpt: receipt, manualText: "memo", aiText: "", createdAt: "2026-01-01", updatedAt: "2026-01-01",
	archiveTargets: [], archiveStatus: "none", archiveRunId: "", archiveError: "",
});
const raw = [
	"---", "type: annotations", 'source: "papers/example/paper"', 'created: "2026-01-01"', 'updated: "2026-01-01"',
	"tags:", "  - annotation", "---", "", "# paper 批注", "", "来源：` papers/example/paper.md `", "", block, "",
].join("\n");
function fixture() {
	const file = new TFile(from, raw), files = new Map([[from, { file, text: raw }]]), disk = new FileSystemAdapter(files);
	const app = {
		workspace: { getLeavesOfType: () => [] },
		metadataCache: { resolvedLinks: {}, unresolvedLinks: {}, getFileCache: () => ({}) },
		vault: { adapter: disk, getMarkdownFiles: () => [file], getAbstractFileByPath: path => files.get(path)?.file, read: file => disk.read(file.path) },
	};
	const service = {
		checkLegacyExcerptTarget: async () => to,
		copyLegacyExcerpt: async () => { files.set(to, { file: new TFile(to, raw), text: raw }); return { annotationPath: to, id }; },
	};
	const preview = () => previewLegacyExcerpts(app, service);
	const move = chosen => migrateLegacyExcerpts(app, service, chosen);
	return { app, files, disk, service, preview, move };
}

(async () => {
	let f = fixture(), planned = await f.preview();
	assert.equal(planned.moves.length, 1); assert.equal(f.files.size, 1);
	f.files.get(from).text += "\nhandwritten postscript";
	assert.equal((await f.preview()).moves.length, 0);
	assert.equal((await f.move(planned.moves)).moved.length, 0);
	assert.ok(f.files.has(from));

	f = fixture(); f.app.metadataCache.resolvedLinks = { "notes.md": { [from]: 1 } };
	assert.match((await f.preview()).skipped[0].message, /链接/);

	f = fixture(); planned = await f.preview();
	f.service.copyLegacyExcerpt = async () => { throw Error("disk full"); };
	assert.equal((await f.move(planned.moves)).moved.length, 0); assert.ok(f.files.has(from));
	f.service.copyLegacyExcerpt = async () => ({ annotationPath: to, id });
	assert.equal((await f.move(planned.moves)).moved.length, 0); assert.ok(f.files.has(from));

	f = fixture(); planned = await f.preview(); f.disk.lateError = true;
	const { moved, skipped } = await f.move(planned.moves);
	assert.equal(moved.length, 1); assert.deepEqual(skipped, []); assert.ok(!f.files.has(from));
	assert.equal(f.files.get(moved[0].backup).text, raw); assert.equal(f.files.get(to).text, raw);
	console.log("OK legacy annotation preview, link and edit retention, copy verification and exact backup");
})().catch(error => { console.error(error); process.exitCode = 1; });
