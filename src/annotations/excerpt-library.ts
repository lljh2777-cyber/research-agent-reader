import { isClipperPath, requireClipper } from "../library/clipper";
import { listAnnotationPaths, processAnnotationDocument, readAnnotationDocument } from "./document-store";
import { App, MarkdownView, TFile, type WorkspaceLeaf } from "obsidian";
import { renderedAnnotationRanges } from "./rendered-source-range";
import { readAnnotationRecords } from "./annotation-service";
import { excerptMatches, excerptRevision, listedExcerpt, prepareExcerpt, validExcerptRef } from "./excerpt";
import { openPdfExcerpt, pdfExcerptStatus } from "./native-pdf-excerpt";
import type { AnnotationRecord } from "./types";
import { verifyBilingual } from "./bilingual";
import { isAnnotationFile, isArticleAnnotationPath } from "../runtime/library-directories";

export interface ExcerptRef { annotationPath: string; id: string; }
export interface ExcerptSnapshot { record: AnnotationRecord; digest: string; }
export interface ExcerptList { entries: ExcerptSnapshot[]; issues: string[]; }
const excerptDocumentLimit = (path: string): number => isArticleAnnotationPath(path) ? 16 * 1024 * 1024 : 128 * 1024;
export async function readExcerptDocument(app: App, path: string): Promise<string> {
	if (!isAnnotationFile(app, path)) throw new Error("摘录路径不符合读取范围");
	const file = isClipperPath(path) ? null : app.vault.getAbstractFileByPath(path);
	const max = excerptDocumentLimit(path);
	if (file instanceof TFile && file.stat?.size > max) throw new Error("摘录文档超过读取上限，请直接打开检查");
	const text = await readAnnotationDocument(app, path);
	if (text === null) throw new Error("摘录文档已缺失，请刷新列表");
	if (file && (file.path !== path || app.vault.getAbstractFileByPath(path) !== file)) throw new Error("摘录文档在读取时已移动或替换，请刷新列表");
	if (text.length > max) throw new Error("摘录文档超过读取上限，请直接打开检查");
	return text;
}
const MANUAL_START = "<!-- agent-dashboard:manual-start -->", MANUAL_END = "<!-- agent-dashboard:manual-end -->";
const META = /<!-- agent-dashboard:annotation-meta (\{[^\r\n]*\}) -->/g;
const digest = (text: string): string => excerptRevision(text).digest;
export const excerptOrganizationLabel = (record: AnnotationRecord): string => ({ none: "待整理", completed: "整理完成", pending: "归档处理中", failed: "归档失败" })[record.archiveStatus];
export const canOrganizeExcerpt = (record: AnnotationRecord): boolean => ["none", "completed"].includes(record.archiveStatus) && !record.archiveRunId && !record.archiveTargets.length && !record.archiveError;

export function excerptBlock(content: string, ref: ExcerptRef): { start: number; end: number; text: string } {
	const opening = `<!-- agent-dashboard:annotation-start ${ref.id} -->`;
	const closing = `<!-- agent-dashboard:annotation-end ${ref.id} -->`;
	const start = content.indexOf(opening), close = content.indexOf(closing, start + opening.length);
	if (start < 0 || close < 0 || content.indexOf(opening, start + opening.length) >= 0 || content.indexOf(closing, close + closing.length) >= 0) throw new Error("摘录分区标记损坏或重复，请打开文档检查");
	const end = close + closing.length;
	return { start, end, text: content.slice(start, end) };
}

function verifyExcerptBlock(block: string, record: AnnotationRecord): void {
	if (!validExcerptRef(record) || !(record.excerpt || record.pdfExcerpt) || !record.sourceAnchor) throw new Error("摘录凭据损坏，请打开文档检查");
	const markers = ["annotation-start " + record.id + " -->", "annotation-meta ", "manual-start -->", "manual-end -->", "ai-start -->", "ai-end -->", "annotation-end " + record.id + " -->"];
	let previous = -1;
	for (const marker of markers) {
		const value = "<!-- agent-dashboard:" + marker, at = block.indexOf(value);
		if (at <= previous || block.indexOf(value, at + value.length) !== -1) throw new Error("摘录分区标记损坏或重复，请打开文档检查");
		previous = at;
	}
	if ([...block.matchAll(META)].length !== 1) throw new Error("摘录元数据无法唯一识别");
}

/** Validate the target block and keep a whole-file revision for concurrent edits. */
export function readExcerptSnapshot(content: string, ref: ExcerptRef): ExcerptSnapshot {
	if (!validExcerptRef(ref) || content.length > excerptDocumentLimit(ref.annotationPath)) throw new Error("摘录路径或文件大小不符合读取范围");
	const parsed = readAnnotationRecords(content, ref.annotationPath), record = parsed.records.find(r => r.id === ref.id);
	const dedicated = ref.annotationPath.split("/").pop() === ref.id + ".md";
	if (!record || (dedicated && (parsed.errors.length || parsed.records.length !== 1))) throw new Error("摘录凭据损坏或存在重复记录，请打开文档检查");
	const single = content.indexOf("<!-- agent-dashboard:annotation-start ") === content.lastIndexOf("<!-- agent-dashboard:annotation-start ");
	verifyExcerptBlock(dedicated || single ? content : excerptBlock(content, ref).text, record);
	return { record, digest: digest(content) };
}

/** Compare the entire file inside Vault.process; change only the personal section and update times. */
export function patchExcerptNote(content: string, expected: ExcerptSnapshot, manualText: string, now: string): string {
	if (manualText.length > 10000 || manualText.includes("<!-- agent-dashboard:")) throw new Error("个人备注过长或包含批注控制标记，未保存");
	const latest = readExcerptSnapshot(content, expected.record);
	if (latest.digest !== expected.digest) throw new Error("摘录已被其他窗口或同步修改；草稿已保留，请重新读取并核对最新备注后保存");
	const note = manualText.trim();
	if (note === latest.record.manualText) return content;
	const target = excerptBlock(content, latest.record);
	const text = target.text, start = text.indexOf(MANUAL_START) + MANUAL_START.length, end = text.indexOf(MANUAL_END);
	const eol = text.includes("\r\n") ? "\r\n" : "\n";
	let next = text.slice(0, start) + eol + note + eol + text.slice(end);
	const reopen = latest.record.archiveStatus === "completed" && canOrganizeExcerpt(latest.record);
	next = updateMetadata(next, latest.record, reopen ? { archiveStatus: "none" } : {}, now);
	if (reopen) next = updateOrganizationLabel(next, false);
	return replaceExcerptBlock(content, target, next, now);
}

function updateMetadata(content: string, record: AnnotationRecord, patch: Record<string, unknown>, now: string): string {
	let next = content.replace(META, (_all, json: string) => {
		const meta = { ...JSON.parse(json), ...patch, updatedAt: now };
		return "<!-- agent-dashboard:annotation-meta " + JSON.stringify(meta).replace(/</g, "\\u003c").replace(/>/g, "\\u003e") + " -->";
	});
	// Update only the generated timestamp within the target block.
	const old = "- 更新：" + record.updatedAt;
	const blockStart = next.indexOf("<!-- agent-dashboard:annotation-start ");
	const contextStart = next.slice(blockStart).search(/### 保存时的(?:原文|译文)上下文/) + blockStart;
	const at = next.indexOf(old, blockStart);
	if (at >= 0 && at < contextStart) next = next.slice(0, at) + "- 更新：" + now + next.slice(at + old.length);
	return next;
}

function replaceExcerptBlock(content: string, target: { start: number; end: number }, text: string, now: string): string {
	return (content.slice(0, target.start) + text + content.slice(target.end))
		.replace(/^(---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/, (_all, start: string, body: string, end: string) => start + body.replace(/^updated: [^\r\n]*/m, `updated: ${JSON.stringify(now)}`) + end);
}

/** A manual work marker, never a scientific review or a completed archive job. */
export function patchExcerptOrganization(content: string, expected: ExcerptSnapshot, completed: boolean, now: string): string {
	const latest = readExcerptSnapshot(content, expected.record);
	if (latest.digest !== expected.digest) throw new Error("摘录已被其他窗口或同步修改，请重新读取后再标记整理状态");
	if (!canOrganizeExcerpt(latest.record)) throw new Error("此摘录包含归档任务记录，请在原归档功能处理，未更改状态");
	const archiveStatus = completed ? "completed" : "none";
	if (latest.record.archiveStatus === archiveStatus) return content;
	const target = excerptBlock(content, latest.record);
	return replaceExcerptBlock(content, target, updateOrganizationLabel(updateMetadata(target.text, latest.record, { archiveStatus }, now), completed), now);
}

function updateOrganizationLabel(next: string, completed: boolean): string {
	// Only replace the generated archive status line after the AI section.
	const start = next.indexOf("<!-- agent-dashboard:ai-end -->") + "<!-- agent-dashboard:ai-end -->".length;
	const end = next.indexOf("<!-- agent-dashboard:annotation-end ", start);
	const body = next.slice(start, end).replace(/^(### 归档\r?\n)- 状态：(未归档|已归档|待整理|整理完成)(?=\r?\n|$)/m, "$1- 状态：" + (completed ? "整理完成" : "待整理"));
	next = next.slice(0, start) + body + next.slice(end);
	return next;
}

export class ExcerptLibraryService {
	constructor(private readonly app: App, private readonly openMarkdown?: (file: TFile, mode: "source" | "preview") => Promise<WorkspaceLeaf>, private readonly openBilingual?: (record: AnnotationRecord, signal?: AbortSignal) => Promise<void>) {}
	async load(ref: ExcerptRef, signal?: AbortSignal): Promise<ExcerptSnapshot> {
		const stable = { annotationPath: ref.annotationPath, id: ref.id };
		signal?.throwIfAborted();
		if (!isAnnotationFile(this.app, stable.annotationPath) || !validExcerptRef(stable)) throw new Error("摘录路径不符合读取范围");
		const content = await readExcerptDocument(this.app, stable.annotationPath); signal?.throwIfAborted();
		return readExcerptSnapshot(content, stable);
	}
	async list(signal?: AbortSignal, include?: (path: string) => boolean): Promise<ExcerptList> {
		const entries: ExcerptSnapshot[] = [], issues: string[] = [];
		const paths = listAnnotationPaths(this.app).filter(path => !include || include(path)).sort((a, b) => a.localeCompare(b));
		if (paths.length > 2000) issues.push("批注文档超过 2000 份，本次仅读取前 2000 份。");
		for (const path of paths.slice(0, 2000)) {
			signal?.throwIfAborted();
			const article = isArticleAnnotationPath(path), basename = path.split("/").pop()!;
			const dedicated = !article && basename.startsWith("ann-excerpt-");
			try {
				if (dedicated) {
					const snapshot = await this.load({ annotationPath: path, id: basename.slice(0, -3) }, signal);
					if (listedExcerpt(snapshot.record)) entries.push(snapshot);
					continue;
				}
				const text = await readExcerptDocument(this.app, path); signal?.throwIfAborted();
				if (!article && !/"excerptListed"\s*:\s*true/.test(text)) continue;
				const parsed = readAnnotationRecords(text, path);
				const listed = new Map(parsed.records.filter(listedExcerpt).map(record => [record.id, record]));
				if (article) for (const error of parsed.errors) issues.push(path + "：" + error);
				if (!listed.size) continue;
				const revision = digest(text);
				for (const part of text.split(/(?=<!-- agent-dashboard:annotation-start )/)) {
					const id = /^<!-- agent-dashboard:annotation-start ([\w-]+) -->/.exec(part)?.[1];
					const record = id && listed.get(id);
					if (!record) continue;
					verifyExcerptBlock(part, record);
					entries.push({ record, digest: revision });
				}
			} catch (error) { signal?.throwIfAborted(); issues.push(path + "：" + (error instanceof Error ? error.message : String(error))); }
		}
		entries.sort((a, b) => b.record.createdAt.localeCompare(a.record.createdAt) || a.record.id.localeCompare(b.record.id));
		return { entries, issues };
	}
	async status(snapshot: ExcerptSnapshot, signal?: AbortSignal): Promise<string> {
		const latest = await this.load(snapshot.record, signal);
		if (latest.digest !== snapshot.digest) return "摘录文档已变化，请重新读取后核对来源与最新备注";
		return this.sourceStatus(latest.record, signal);
	}
	async sourceStatus(record: AnnotationRecord, signal?: AbortSignal): Promise<string> {
		if (record.pdfExcerpt) return pdfExcerptStatus(this.app, record, signal);
		try { await verifyBilingual(this.app, record, signal); } catch (error) { signal?.throwIfAborted(); return String(error instanceof Error ? error.message : error); }
		if (isClipperPath(record.sourcePath)) {
			const text = await requireClipper(this.app).text(record.sourcePath); signal?.throwIfAborted();
			return excerptMatches(record, text) ? "原文与保存版本一致" : "原文版本已变化，保留历史摘录";
		}
		const file = this.app.vault.getAbstractFileByPath(record.sourcePath);
		if (!(file instanceof TFile)) return "原文已缺失；保留历史摘录，需复查";
		if (file.stat?.size > 32 * 1024 * 1024) return "原文超过核对上限，保留历史摘录，需复查";
		const text = await this.app.vault.read(file); signal?.throwIfAborted();
		return excerptMatches(record, text) ? "Markdown 文本与保存时一致；未据此核验 PDF、图片或科学结论" : "原文版本已变化；保留历史摘录，需复查";
	}
	async saveNote(snapshot: ExcerptSnapshot, manualText: string, signal?: AbortSignal): Promise<ExcerptSnapshot> {
		return this.mutate(snapshot, (content, expected) => patchExcerptNote(content, expected, manualText, new Date().toISOString()), signal);
	}
	async setCompleted(snapshot: ExcerptSnapshot, completed: boolean, signal?: AbortSignal): Promise<ExcerptSnapshot> {
		return this.mutate(snapshot, (content, expected) => patchExcerptOrganization(content, expected, completed, new Date().toISOString()), signal);
	}
	private async mutate(snapshot: ExcerptSnapshot, patch: (content: string, expected: ExcerptSnapshot) => string, signal?: AbortSignal): Promise<ExcerptSnapshot> {
		// Capture primitive inputs before the first asynchronous boundary.
		const expected = structuredClone(snapshot);
		await this.load(expected.record, signal);
		if (isClipperPath(expected.record.annotationPath)) {
			const saved = await processAnnotationDocument(this.app, expected.record.annotationPath, content => {
				signal?.throwIfAborted();
				return patch(content, expected);
			});
			return readExcerptSnapshot(saved, expected.record);
		}
		const file = this.app.vault.getAbstractFileByPath(expected.record.annotationPath);
		if (!(file instanceof TFile)) throw new Error("摘录文档已缺失");
		let intended: string | undefined;
		try {
			await this.app.vault.process(file, content => {
				signal?.throwIfAborted();
				if (file.path !== expected.record.annotationPath || this.app.vault.getAbstractFileByPath(expected.record.annotationPath) !== file) throw new Error("摘录文档在保存前已移动或替换，未写入");
				intended = patch(content, expected);
				return intended;
			});
		} catch (error) {
			// A write can commit before its response fails. Only accept the exact intended file.
			if (file.path === expected.record.annotationPath && this.app.vault.getAbstractFileByPath(file.path) === file && intended !== undefined && await this.app.vault.read(file) === intended) return readExcerptSnapshot(intended, expected.record);
			throw error;
		}
		const saved = await this.app.vault.read(file);
		if (saved !== intended || file.path !== expected.record.annotationPath || this.app.vault.getAbstractFileByPath(file.path) !== file) throw new Error("写入后摘录再次发生变化；草稿已保留，请重新读取核对");
		return readExcerptSnapshot(saved, expected.record);
	}
	async openSource(ref: ExcerptRef, signal?: AbortSignal, beforePreviewSelection?: () => void): Promise<void> {
		const snapshot = await this.load(ref, signal), record = snapshot.record;
		if (!record.pdfExcerpt) await verifyBilingual(this.app, record, signal);
		if (record.pdfExcerpt) {
			await openPdfExcerpt(this.app, record, async () => {
				if ((await this.load(record, signal)).digest !== snapshot.digest) throw new Error("摘录在打开期间变化，请重新读取");
			}, signal);
			return;
		}
		if (isClipperPath(record.sourcePath) && this.openBilingual) { await this.openBilingual(record,signal); return; }
		const file = this.app.vault.getAbstractFileByPath(record.sourcePath);
		if (!(file instanceof TFile)) throw new Error("原文已缺失；请保留历史摘录并复查来源");
		if (file.stat?.size > 32 * 1024 * 1024) throw new Error("原文超过定位核对上限");
		const content = await this.app.vault.read(file); signal?.throwIfAborted();
		if (!excerptMatches(record, content)) throw new Error("原文版本已变化，未跳转到相似段落；请查看保存时的上下文");
		const anchor = record.sourceAnchor!;
		// Confirm that the canonical ID still describes this exact occurrence.
		const { algorithm, digest, length } = record.excerpt!;
		const selection = { sourcePath: record.sourcePath, selectedText: record.selectedText, sourceStart: anchor.start, sourceEnd: anchor.end, prefix: anchor.prefix, suffix: anchor.suffix, sourceRevision: { algorithm, digest, length }, section: "", context: "", isTableCell: false, anchorRect: {} as DOMRect };
		const prepared = prepareExcerpt(selection, content);
		if (record.id.startsWith("ann-excerpt-") && prepared.id !== record.id && (!record.bilingual || prepareExcerpt({ ...selection, bilingual: record.bilingual }, content).id !== record.id)) throw new Error("摘录位置与记录 ID 不一致，请复查文档");
		signal?.throwIfAborted();
		if (record.bilingual && this.openBilingual) { await this.openBilingual(record, signal); if ((await this.load(record, signal)).digest !== snapshot.digest) throw new Error("摘录在打开期间变化，请重新读取"); return; }
		// Opening CRLF files in Obsidian's editor can write normalized line endings back to disk.
		const mode = content.includes("\r\n") ? "preview" : "source";
		const leaf = this.openMarkdown ? await this.openMarkdown(file, mode) : this.app.workspace.getLeaf("tab");
		if (!this.openMarkdown) await leaf.openFile(file, { active: true, state: { mode } });
		signal?.throwIfAborted();
		const view = leaf.view;
		if (!(view instanceof MarkdownView) || view.file?.path !== record.sourcePath) throw new Error("原文已打开，但编辑器文本不一致，未定位选区");
		if (mode === "source" && view.editor.getValue() !== content) throw new Error("原文已打开，但编辑器文本不一致，未定位选区");
		if ((await this.load(record, signal)).digest !== snapshot.digest || await this.app.vault.read(file) !== content) throw new Error("打开期间来源或摘录已变化，未定位选区");
		signal?.throwIfAborted();
		if (mode === "preview") {
			const line = content.slice(0, anchor.start).split("\n").length - 1;
			view.previewMode.applyScroll(line);
			let range: Range | undefined;
			for (let attempt = 0; attempt < 40; attempt++) {
				signal?.throwIfAborted();
				if (leaf.view !== view || view.file?.path !== record.sourcePath || view.getMode() !== "preview") throw new Error("阅读视图已切换，未定位选区");
				const roots = [...view.previewMode.containerEl.querySelectorAll<HTMLElement>("[data-agent-annotation-source]")]
					.filter(el => el.dataset.agentAnnotationSource === record.sourcePath);
				const ranges = renderedAnnotationRanges(roots, content, record);
				if (ranges.length === 1) { range = ranges[0]; break; }
				if (ranges.length > 1) break;
				await new Promise(resolve => setTimeout(resolve, 50));
			}
			if (!range) throw new Error("原文已打开，阅读视图未找到唯一对应的选区");
			if ((await this.load(record, signal)).digest !== snapshot.digest || await this.app.vault.read(file) !== content) throw new Error("打开期间来源或摘录已变化，未定位选区");
			signal?.throwIfAborted();
			if (leaf.view !== view || view.file?.path !== record.sourcePath || !view.previewMode.containerEl.contains(range.commonAncestorContainer)) throw new Error("阅读视图已切换，未定位选区");
			// Close the excerpt modal first so its focus restoration cannot clear the selection.
			beforePreviewSelection?.();
			const selection = view.previewMode.containerEl.ownerDocument.getSelection();
			selection?.removeAllRanges();
			selection?.addRange(range);
			const element = range.startContainer.nodeType === 1 ? range.startContainer as Element : range.startContainer.parentElement;
			element?.scrollIntoView({ block: "center" });
			return;
		}
		if (view.file?.path !== record.sourcePath || view.editor.getValue() !== content) throw new Error("编辑器内容已变化，未定位选区");
		const from = view.editor.offsetToPos(anchor.start), to = view.editor.offsetToPos(anchor.end);
		view.editor.setSelection(from, to); view.editor.scrollIntoView({ from, to }, true); view.editor.focus();
	}
}
