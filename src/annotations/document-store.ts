import { TFile, type App } from "obsidian";
import { isClipperPath, requireClipper } from "../library/clipper";
import { safeVaultFile } from "../library/vault-paper-files";
import { articleAnnotationNames, isAnnotationFile } from "../runtime/library-directories";

const limits = 16 * 1024 * 1024;
async function annotationFile(app: App, path: string): Promise<string> {
	if (!safeVaultFile(path) || !isAnnotationFile(app, path)) throw new Error("批注文件须位于当前库");
	return isClipperPath(path) ? requireClipper(app).vaultFile(path) : path;
}

export async function articleAnnotationPath(app: App, source: string): Promise<string> {
	if (!/\.(pdf|md)$/i.test(source) || source.split("/").some(p => !p || p === "." || p === "..") || /[\\<>:"|?*\x00-\x1f]/.test(source) || isAnnotationFile(app, source)) throw new Error("原文路径无法用于保存批注");
	const localPath = (file: string) => {
		const [preferred, legacy] = articleAnnotationNames(file);
		return app.vault.getAbstractFileByPath(legacy) && !app.vault.getAbstractFileByPath(preferred) ? legacy : preferred;
	};
	return localPath(isClipperPath(source) ? await requireClipper(app).vaultFile(source) : source);
}

export async function readAnnotationDocument(app: App, path: string): Promise<string | null> {
	const file = app.vault.getAbstractFileByPath(await annotationFile(app, path));
	if (!file) return null;
	if (!(file instanceof TFile) || file.stat?.size > limits) throw new Error("批注目标被占用或文件过大");
	return app.vault.read(file);
}

export async function createAnnotationDocument(app: App, path: string, content: string, checkSource?: () => void): Promise<void> {
	path = await annotationFile(app, path);
	checkSource?.();
	await app.vault.create(path, content);
}

export async function processAnnotationDocument(app: App, path: string, edit: (content: string) => string, conflict = "批注文件已被删除、移动或替换，请刷新后重试"): Promise<string> {
	path = await annotationFile(app, path);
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

export function listAnnotationPaths(app: App): string[] {
	return app.vault.getMarkdownFiles().filter(file => isAnnotationFile(app, file.path)).map(file => file.path);
}

export async function openAnnotationDocument(app: App, path: string, id?: string, newLeaf = false): Promise<void> {
	const file = await annotationFile(app, path);
	await app.workspace.openLinkText(file.replace(/\.md$/i, "") + (id ? "#^" + id : ""), "", newLeaf);
}
