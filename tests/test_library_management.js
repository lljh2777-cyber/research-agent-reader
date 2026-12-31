"use strict";
const assert = require("node:assert/strict");
const { loadReading } = require("./reading-test-helpers");

class TFile {}
class TFolder { isRoot() { return !this.path; } }
class FileSystemAdapter {}
const { previewLibraryMoves, applyLibraryMove } = loadReading("services/library-management.ts", {
	obsidian: { TFile, TFolder, FileSystemAdapter },
	"../runtime/trusted-vault-fs": { resolveTrustedVaultPath: async () => ({}) },
});
const dirs = { papers: "文献", notes: "研究/笔记" };

function fixture(...paths) {
	const indexed = new Map(), disk = new Set(), moved = [];
	function add(path, frontmatter, folder = false) {
		if (indexed.has(path)) return indexed.get(path);
		const name = path.split("/").pop(), parent = path ? add(path.split("/").slice(0, -1).join("/"), undefined, true) : null;
		const file = Object.assign(folder ? new TFolder() : new TFile(), { name, parent, path, frontmatter, extension: name.split(".").pop() });
		indexed.set(path, file); disk.add(path);
		return file;
	}
	for (const p of paths) add(p);
	const adapter = Object.assign(new FileSystemAdapter(), {
		async exists(path) { return disk.has(path); },
		async list(path) {
			const children = [...disk].filter(p => p.startsWith(path + "/") && !p.slice(path.length + 1).includes("/"));
			return { files: children.filter(p => !(indexed.get(p) instanceof TFolder)), folders: children.filter(p => indexed.get(p) instanceof TFolder) };
		},
	});
	const app = {
		vault: { getFiles: () => [...indexed.values()].filter(f => f instanceof TFile), getAbstractFileByPath: p => indexed.get(p), adapter },
		metadataCache: { resolvedLinks: {}, getFileCache: file => ({ frontmatter: file.frontmatter }) },
		fileManager: { async renameFile(file, target) { moved.push([file.path, target]); } },
	};
	return { app, add, moved, disk, preview: blocked => previewLibraryMoves(app, dirs, blocked) };
}

(async () => {
	const original = "Inbox/x.pdf", note = "Inbox/y.md", pack = "Inbox/paper", target = "文献/x.pdf";
	for (const file of [original, note, pack + "/sub/extra.pdf", pack + "/paper.zh-CN.md"]) {
		for (const suffix of [".annotations.md", ".批注.md"]) {
			const f = fixture(file, file + suffix, "Inbox/free.md");
			if (file.startsWith(pack + "/")) f.add(pack + "/paper.md");
			const blocked = [];
			assert.deepEqual(f.preview(blocked).map(m => m.from), ["Inbox/free.md"], "Never split an annotated source from " + file + suffix);
			assert.match(blocked.join(" "), /批注/);
			assert.ok(blocked.join(" ").includes(file + suffix));
		}
	}
	for (const [path, source] of [["wiki/annotations/old.md", "Inbox/y"], ["wiki/annotations/link.md", "[[Inbox/y|Title]]"], ["研究/笔记/annotations/old.md", { path: note }]]) {
		const f = fixture(note, original);
		f.add(path, { source });
		f.app.metadataCache.resolvedLinks[path] = { [original]: 1 }; // a citation, not the annotated source
		assert.deepEqual(f.preview().map(m => m.from), [original]);
		assert.deepEqual(f.preview()[0].links, [path]);
	}
	const short = fixture(original, "Inbox/other.pdf", "Archive/x.pdf");
	short.add("wiki/annotations/short.md", { source: "[[x.pdf#page=2|第二页]]" });
	short.app.metadataCache.getFirstLinkpathDest = (path, from) => {
		assert.deepEqual([path, from], ["x.pdf", "wiki/annotations/short.md"]);
		return short.app.vault.getAbstractFileByPath(original);
	};
	assert.deepEqual(short.preview().map(m => m.from).sort(), ["Archive/x.pdf", "Inbox/other.pdf"]);
	const unresolved = fixture(original);
	unresolved.add("wiki/annotations/not-indexed.md", { source: "[[x.pdf]]" });
	assert.deepEqual(unresolved.preview(), [], "unresolved short links cannot authorize a move");
	const alias = fixture(note);
	alias.add("研究/笔记/annotations/old.md", { source: "  Inbox\\y  " });
	assert.deepEqual(alias.preview(), []);
	const unknown = fixture(original, "wiki/annotations/old.md"), reasons = [];
	assert.deepEqual(unknown.preview(reasons), []);
	assert.match(reasons.join(" "), /无法确认|无法核对/);
	assert.deepEqual(fixture(original, target + ".批注.md").preview(), []);
	assert.deepEqual(fixture(original, target).preview(), []);

	for (const [file, annotation] of [[original, original + ".annotations.md"], [original, target + ".批注.md"], [pack + "/paper.md", pack + "/paper.md.批注.md"]]) {
		const f = fixture(file), [move] = f.preview();
		f.disk.add(annotation); // Obsidian's file index has not caught up.
		await assert.rejects(applyLibraryMove(f.app, dirs, move), /批注/);
		assert.deepEqual(f.moved, []);
	}
	const race = fixture(original), [stale] = race.preview();
	race.add("wiki/annotations/old.md", { source: original });
	await assert.rejects(applyLibraryMove(race.app, dirs, stale), /批注/);
	assert.deepEqual(race.moved, []);
	const late = fixture(original), [pending] = late.preview();
	late.app.vault.adapter.exists = async path => {
		if (path === target) late.add("wiki/annotations/new.md", { source: original });
		return late.disk.has(path);
	};
	await assert.rejects(applyLibraryMove(late.app, dirs, pending), /批注/);
	assert.deepEqual(late.moved, []);
	const collision = fixture(original), [intended] = collision.preview();
	collision.disk.add(target);
	await assert.rejects(applyLibraryMove(collision.app, dirs, intended), /目标重名/);
	assert.deepEqual(collision.moved, []);
	const interrupted = fixture(pack + "/paper.md"), [bundle] = interrupted.preview();
	interrupted.app.vault.adapter.list = async () => { throw new Error("无法读取文件夹"); };
	await assert.rejects(applyLibraryMove(interrupted.app, dirs, bundle), /无法读取/);
	assert.deepEqual(interrupted.moved, []);
	const clean = fixture(original, note, pack + "/paper.md", pack + "/images/fig.png");
	clean.app.metadataCache.resolvedLinks[note] = { [original]: 1 };
	const moves = clean.preview();
	assert.equal(moves.length, 3);
	assert.deepEqual(moves.find(m => m.from === original).links, [note]);
	for (const move of moves) await applyLibraryMove(clean.app, dirs, move);
	assert.deepEqual(clean.moved.sort(), [[pack, "文献/paper"], [original, target], [note, "研究/笔记/y.md"]].sort());
	console.log("LIBRARY_MANAGEMENT_OK: annotation safeguards, delayed indexing and unchanged moves");
})().catch(error => { console.error(error); process.exitCode = 1; });
