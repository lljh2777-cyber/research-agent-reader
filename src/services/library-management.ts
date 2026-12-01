import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { FileSystemAdapter, TFile, TFolder, type App } from "obsidian";
import { isArticleAnnotationPath, type LibraryDirectories } from "../runtime/library-directories";
import { ensureTrustedVaultDirectory, resolveTrustedVaultPath } from "../runtime/trusted-vault-fs";

function adapter(app: App): FileSystemAdapter {
	const adapter = app.vault.adapter;
	if (!(adapter instanceof FileSystemAdapter)) throw new Error("目录整理需要桌面文件系统");
	return adapter;
}
export async function ensureLibraryFolder(app: App, folder: string): Promise<void> {
	const disk = adapter(app);
	await ensureTrustedVaultDirectory(disk, folder);
	await (disk as FileSystemAdapter & { reconcileInternalFile?(p: string): Promise<void> }).reconcileInternalFile?.(folder);
}
export interface LibraryMove { from: string; to: string; links: string[]; kind: "剪藏包" | "PDF" | "笔记" }
const inside = (file: string, folder: string) => file === folder || file.startsWith(folder + "/");
export function previewLibraryMoves(app: App, dirs: LibraryDirectories): LibraryMove[] {
	const files = app.vault.getFiles();
	const packages = new Set(files.filter(f => f.name === "paper.md" && f.parent && !f.parent.isRoot()).map(f => f.parent!.path));
	const managed = (p: string) => /^(?:papers|Sources|tool-library)\//i.test(p) || p.split("/").some(s => s.startsWith("."));
	const moves: LibraryMove[] = [];
	function add(from: string, kind: LibraryMove["kind"], root: string) {
		const to = root + "/" + from.slice(from.lastIndexOf("/") + 1);
		if (inside(from, root) || inside(root, from) || managed(from) || app.vault.getAbstractFileByPath(to)) return;
		moves.push({ from, to, kind, links: [] });
	}
	for (const pkg of packages) add(pkg, "剪藏包", dirs.papers);
	for (const f of files) {
		if (inside(f.path, dirs.notes) || inside(f.path, dirs.papers) || inside(f.path, "wiki") || managed(f.path) || isArticleAnnotationPath(f.path)) continue;
		let parent = f.parent, packaged = false;
		while (parent && !parent.isRoot()) { if (packages.has(parent.path)) { packaged = true; break; } parent = parent.parent; }
		if (packaged || (!f.path.includes("/") && /^(?:.*索引|字段补全检查|AGENTS|README|index)\.md$/i.test(f.name))) continue;
		if (f.extension.toLowerCase() === "pdf") add(f.path, "PDF", dirs.papers);
		if (f.extension === "md" && !["paper.md", "article.md", "paper.zh-CN.md"].includes(f.name)) add(f.path, "笔记", dirs.notes);
	}
	const links = app.metadataCache.resolvedLinks;
	for (const move of moves) move.links = Object.keys(links).filter(source => Object.keys(links[source]).some(target => inside(target, move.from))).sort();
	return moves.sort((a, b) => a.from.localeCompare(b.from));
}
export async function applyLibraryMove(app: App, dirs: LibraryDirectories, move: LibraryMove): Promise<void> {
	const fresh = previewLibraryMoves(app, dirs).find(item => item.from === move.from && item.to === move.to && item.kind === move.kind);
	if (!fresh || JSON.stringify(fresh.links) !== JSON.stringify(move.links)) throw new Error("位置、目标或引用已变化，请重新扫描：" + move.from);
	const source = app.vault.getAbstractFileByPath(move.from), disk = adapter(app);
	await resolveTrustedVaultPath(disk, move.from, { expectedType: move.kind === "剪藏包" ? "directory" : "file" });
	const destDir = move.to.slice(0, move.to.lastIndexOf("/"));
	await resolveTrustedVaultPath(disk, destDir, { expectedType: "directory" });
	if (!(source instanceof TFolder || source instanceof TFile) || await disk.exists(move.to)) throw new Error("文件已变化或目标重名：" + move.to);
	await app.fileManager.renameFile(source, move.to);
}
export async function libraryDiagnostics(app: App, dirs: LibraryDirectories): Promise<string[]> {
	const result: string[] = [], sizes = new Map<number, TFile[]>(), disk = adapter(app);
	for (const [file, missing] of Object.entries(app.metadataCache.unresolvedLinks)) {
		if (inside(file, dirs.papers) || inside(file, dirs.notes)) for (const ref of Object.keys(missing)) result.push("断链　" + file + " → " + ref);
	}
	for (const file of app.vault.getFiles()) if (inside(file.path, dirs.papers) && !isArticleAnnotationPath(file.path) && ["pdf", "md"].includes(file.extension.toLowerCase())) {
		const group = sizes.get(file.stat.size) || []; group.push(file); sizes.set(file.stat.size, group);
	}
	for (const group of sizes.values()) {
		if (group.length < 2) continue;
		const hashes = new Map<string, string>();
		for (const file of group) {
			const checked = await resolveTrustedVaultPath(disk, file.path, { expectedType: "file" });
			const hash = createHash("sha256");
			for await (const chunk of createReadStream(checked.realPath)) hash.update(chunk);
			const digest = hash.digest("hex"), previous = hashes.get(digest);
			if (previous) result.push("内容相同　" + previous + "、" + file.path);
			else hashes.set(digest, file.path);
		}
	}
	return result;
}
