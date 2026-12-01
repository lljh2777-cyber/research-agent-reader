import { TFile, type App } from "obsidian";
import { clipperDirectory, isClipperPath, requireClipper } from "../library/clipper";
import { clipperVaultFile } from "../reader/paper-files";
import { articleAnnotationNames, isAnnotationFile } from "../runtime/library-directories";
import * as nodePath from "node:path";

const limits = 16 * 1024 * 1024;
const listeners = new WeakMap<App, Set<(path: string) => void>>();
const writers = new WeakMap<App, Map<string, Promise<string>>>();

export function onExternalAnnotationChange(app: App, fn: (path: string) => void): () => void {
	const set = listeners.get(app) ?? new Set();
	listeners.set(app, set);
	set.add(fn);
	return () => set.delete(fn);
}

async function writeExternal(app: App, path: string, edit: (content: string | null) => string): Promise<string> {
	const queue = writers.get(app) ?? new Map<string, Promise<string>>();
	writers.set(app, queue);
	const work = (queue.get(path) ?? Promise.resolve()).catch(() => {}).then(() => requireClipper(app).writeAnnotation(path, edit));
	queue.set(path, work);
	try {
		const saved = await work;
		for (const fn of listeners.get(app) ?? []) fn(path);
		return saved;
	} finally { if (queue.get(path) === work) queue.delete(path); }
}

/** Prefer the actual Obsidian file when the configured Clipper folder is inside this vault. */
export async function articleAnnotationPath(app: App, source: string): Promise<string> {
	if (!/\.(pdf|md)$/i.test(source) || source.split("/").some(p => !p || p === "." || p === "..") || /[\\<>:"|?*\x00-\x1f]/.test(source) || isAnnotationFile(app, source)) throw new Error("原文路径无法用于保存批注");
	const localPath = (file: string) => {
		const [preferred, legacy] = articleAnnotationNames(file);
		return app.vault.getAbstractFileByPath(legacy) && !app.vault.getAbstractFileByPath(preferred) ? legacy : preferred;
	};
	if (!isClipperPath(source)) return localPath(source);
	if (!/^@paper-clipper\/[a-f0-9]{64}\/paper(?:\.zh-CN)?\.md$/.test(source)) throw new Error("外部批注来源无效");
	const directory = requireClipper(app), vault = (app.vault.adapter as { getBasePath?: () => string } | undefined)?.getBasePath?.();
	if (vault && (clipperVaultFile(vault, directory.root, "_", "paper.md") || nodePath.dirname(vault) === directory.root)) {
		const paper = await directory.paper(source.split("/")[1]);
		const local = clipperVaultFile(vault, directory.root, paper.folder, source.split("/")[2]);
		if (local) return localPath(local);
	}
	return directory.annotationPathForSource(source);
}

export async function readAnnotationDocument(app: App, path: string): Promise<string | null> {
	if (isClipperPath(path)) {
		if (!isAnnotationFile(app, path)) throw new Error("外部批注路径无效");
		const bytes = await requireClipper(app).read(path, limits);
		return bytes && new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	}
	const file = app.vault.getAbstractFileByPath(path);
	if (!file) return null;
	if (!(file instanceof TFile) || file.stat?.size > limits) throw new Error("批注目标被占用或文件过大");
	return app.vault.read(file);
}

export async function createAnnotationDocument(app: App, path: string, content: string): Promise<void> {
	if (isClipperPath(path)) {
		await writeExternal(app, path, current => {
			if (current !== null) throw new Error("批注文档已存在");
			return content;
		});
	} else await app.vault.create(path, content);
}

export async function processAnnotationDocument(app: App, path: string, edit: (content: string) => string, conflict = "批注文件已被删除、移动或替换，请刷新后重试"): Promise<string> {
	if (isClipperPath(path)) return writeExternal(app, path, content => {
		if (content === null) throw new Error(conflict);
		return edit(content);
	});
	const file = app.vault.getAbstractFileByPath(path);
	if (!(file instanceof TFile)) throw new Error(conflict);
	let intended: string | undefined;
	try {
		await app.vault.process(file, current => {
			if (file.path !== path || app.vault.getAbstractFileByPath(path) !== file) throw new Error(conflict);
			intended = edit(current);
			return intended;
		});
	} catch (error) {
		if (file.path !== path || app.vault.getAbstractFileByPath(path) !== file) throw new Error(conflict);
		if (intended === undefined || await app.vault.read(file) !== intended) throw error;
	}
	return intended!;
}

export async function listAnnotationPaths(app: App, onExternalError?: (reason: string) => void): Promise<string[]> {
	const paths = app.vault.getMarkdownFiles().filter(file => isAnnotationFile(app, file.path)).map(file => file.path);
	const directory = clipperDirectory(app);
	const vault = (app.vault.adapter as { getBasePath?: () => string } | undefined)?.getBasePath?.();
	if (directory && !(vault && clipperVaultFile(vault, directory.root, "_", "paper.md"))) {
		try { paths.push(...await directory.annotationPaths()); }
		catch (error) { onExternalError?.("库外批注暂时无法读取：" + String(error)); }
	}
	return paths;
}

export async function openAnnotationDocument(app: App, path: string, id?: string, newLeaf = false): Promise<void> {
	if (!isClipperPath(path)) {
		await app.workspace.openLinkText(path.replace(/\.md$/i, "") + (id ? "#^" + id : ""), "", newLeaf);
		return;
	}
	if (await readAnnotationDocument(app, path) === null) throw new Error("外部批注文档已缺失");
	const filename = await requireClipper(app).annotationFilename(path);
	let shell: { openPath(file: string): Promise<string> };
	try { shell = require("electron").shell; } catch { throw new Error("打开外部批注文档需要桌面版 Obsidian"); }
	const error = await shell.openPath(filename);
	if (error) throw new Error(error);
}
