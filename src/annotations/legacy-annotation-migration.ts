import { mkdtemp } from "node:fs/promises";
import * as path from "node:path";
import { FileSystemAdapter, TFile, type App } from "obsidian";
import { isClipperPath, requireClipper } from "../library/clipper";
import { annotationDirectory } from "../runtime/library-directories";
import { ensureTrustedVaultDirectory, resolveTrustedVaultPath } from "../runtime/trusted-vault-fs";
import type { AnnotationService } from "./annotation-service";
import { readAnnotationDocument } from "./document-store";
import { excerptBlock, readExcerptSnapshot } from "./excerpt-library";

const legacyName = /^ann-excerpt-[a-f0-9]{48}\.md$/;
type MigrationService = Pick<AnnotationService, "checkLegacyExcerptTarget" | "copyLegacyExcerpt">;
export interface LegacyMove { from: string; to: string; displayTarget: string; digest: string }
interface MoveIssue { from: string; message: string }
const busy = new WeakSet<App>();
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export function readLegacyExcerptForMigration(text: string, filePath: string) {
	const name = filePath.split("/").pop()!;
	if (!legacyName.test(name)) throw new Error("文件名不属于旧版独立摘录");
	const { record, digest } = readExcerptSnapshot(text, { id: name.slice(0, -3), annotationPath: filePath });
	const block = excerptBlock(text, record);
	const source = record.sourcePath, base = source.replace(/\.md$/i, "");
	const title = source.split("/").pop()!.replace(/\.md$/i, "");
	const fence = "`".repeat(Math.max(0, ...(source.match(/`+/g) || []).map(run => run.length)) + 1);
	const header = ["---", "type: annotations", "source: " + JSON.stringify(base), "created: " + JSON.stringify(record.createdAt),
		"updated: " + JSON.stringify(record.updatedAt), "tags:", "  - annotation", "---", "", "# " + title + " 批注", ""].join("\n");
	const before = text.slice(0, block.start).replace(/\r\n/g, "\n");
	if (![fence + " " + source + " " + fence, "[[" + base + "]]"].some(ref => before === header + "\n来源：" + ref + "\n\n")
		|| text.slice(block.end).trim()) throw new Error("批注块外有手写内容或文件头经过修改");
	if (record.archiveStatus === "pending") throw new Error("批注正在归档");
	return { record, block: block.text, digest };
}

function checkLinks(app: App, file: TFile): void {
	const cache = app.metadataCache;
	if (!cache.getFileCache(file)) throw new Error("等待 Obsidian 完成链接索引");
	if (Object.values(cache.resolvedLinks).some(targets => targets[file.path] > 0))
		throw new Error("已有笔记链接到此文件");
	if (Object.values(cache.unresolvedLinks).some(targets => Object.keys(targets).some(target =>
		target.split("#")[0].split("/").pop()?.replace(/\.md$/i, "").toLowerCase() === file.basename)))
		throw new Error("存在可能引用此文件的未解析链接");
	if (app.workspace.getLeavesOfType("markdown").some(leaf => leaf.getViewState().state?.file === file.path))
		throw new Error("文件正在打开，请关闭后再归集");
}

async function inspect(app: App, service: MigrationService, file: TFile) {
	const from = file.path;
	checkLinks(app, file);
	if (file.stat.size > 128 * 1024) throw new Error("独立摘录超过读取上限");
	const text = await app.vault.read(file);
	const { record, block, digest } = readLegacyExcerptForMigration(text, from);
	const to = await service.checkLegacyExcerptTarget(record, block);
	const displayTarget = isClipperPath(to) ? await requireClipper(app).annotationFilename(to) : to;
	if (app.vault.getAbstractFileByPath(from) !== file || from !== file.path) throw new Error("源文件已移动或替换");
	return { move: { from, to, displayTarget, digest }, text, block };
}

export async function previewLegacyExcerpts(app: App, service: MigrationService, signal?: AbortSignal) {
	const moves: LegacyMove[] = [], skipped: MoveIssue[] = [];
	const folders = new Set([annotationDirectory(app), "wiki/annotations"]);
	const files = app.vault.getMarkdownFiles().filter(file => folders.has(file.path.slice(0, file.path.lastIndexOf("/"))) && legacyName.test(file.name));
	for (const file of files.sort((a, b) => a.path.localeCompare(b.path))) {
		signal?.throwIfAborted();
		try { moves.push((await inspect(app, service, file)).move); }
		catch (error) { skipped.push({ from: file.path, message: message(error) }); }
	}
	return { moves, skipped };
}

export async function migrateLegacyExcerpts(app: App, service: MigrationService, chosen: readonly LegacyMove[], signal?: AbortSignal) {
	if (busy.has(app)) throw new Error("正在执行另一批归集");
	const disk = app.vault.adapter;
	if (!(disk instanceof FileSystemAdapter)) throw new Error("旧批注归集需要桌面文件系统");
	busy.add(app);
	const moved: { from: string; backup: string }[] = [], skipped: MoveIssue[] = [];
	let batch = "";
	try {
		for (const item of chosen) {
			if (signal?.aborted) break;
			try {
				if (![annotationDirectory(app), "wiki/annotations"].includes(item.from.slice(0, item.from.lastIndexOf("/")))) throw new Error("文件不在旧批注目录");
				const file = app.vault.getAbstractFileByPath(item.from);
				if (!(file instanceof TFile)) throw new Error("源文件已移动或替换");
				const { move, text, block } = await inspect(app, service, file);
				if (move.to !== item.to || move.displayTarget !== item.displayTarget || move.digest !== item.digest) throw new Error("内容或目标与预览不一致");
				await resolveTrustedVaultPath(disk, item.from, { expectedType: "file" });
				if (!batch) {
					const trash = await ensureTrustedVaultDirectory(disk, ".agent-trash");
					const directory = await mkdtemp(path.join(trash.realPath, "annotation-migration-"));
					batch = ".agent-trash/" + path.basename(directory);
				}
				const backup = batch + "/" + item.from;
				await ensureTrustedVaultDirectory(disk, backup.slice(0, backup.lastIndexOf("/")));
				if (await disk.exists(backup)) throw new Error("备份位置已被占用");
				const saved = await service.copyLegacyExcerpt(file, text);
				const stored = await readAnnotationDocument(app, item.to);
				if (saved.annotationPath !== item.to || !stored || excerptBlock(stored, saved).text !== block)
					throw new Error("目标文件中的批注与原件不一致");
				if (await app.vault.read(file) !== text
					|| file.path !== item.from || app.vault.getAbstractFileByPath(item.from) !== file) throw new Error("归集期间文件发生变化");
				checkLinks(app, file);
				// Hidden vault folders are outside the Obsidian file index.
				try { await disk.rename(item.from, backup); }
				catch (error) {
					if (await disk.exists(item.from) || !await disk.exists(backup) || await disk.read(backup) !== text) throw error;
				}
				if (await disk.read(backup) !== text) {
					if (await disk.exists(item.from)) throw new Error("移动期间原件被更改；已保留在 " + backup);
					await disk.rename(backup, item.from);
					throw new Error("移动期间原件被更改，已恢复原位置");
				}
				moved.push({ from: item.from, backup });
			} catch (error) { skipped.push({ from: item.from, message: message(error) }); }
		}
		return { moved, skipped, batch };
	} finally { busy.delete(app); }
}
