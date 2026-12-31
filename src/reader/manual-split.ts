import type { BilingualDocument } from "./bilingual-document";
import { normalizeBilingualState, correspondingBilingualPosition, type BilingualReadingState } from "./bilingual-position";
import { normalizeNoteProperties, type NotePropertiesState } from "./note-properties";

export type ManualSplitMode = "md-pdf" | "bilingual";
export interface ManualSplitState {
	mode: ManualSplitMode; left: string; right: string; entry: string; ratio: number; linked: boolean;
	markdownProgress: number; pdfPage: number; pdfProgress: number; pdfZoom?: number; digests?: { left: string; right: string };
	paragraph?: { index: number; inset: number }; markdownLine?: number;
	bilingualState?: unknown; reversed?: boolean; noteProperties?: NotePropertiesState;
}
export function splitFilePath(value: unknown, extension: "md" | "pdf"): value is string {
	return typeof value === "string" && value.length <= 600 && value.toLowerCase().endsWith("." + extension)
		&& !/[\\<>:"|?*\x00-\x1f]/.test(value) && value.split("/").every(p => !!p && p !== "." && p !== ".." && !/[. ]$/.test(p));
}
export function splitProgress(value: unknown): number { return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0; }
export function normalizeManualSplit(value: unknown): ManualSplitState {
	const r = value && typeof value === "object" ? value as Partial<ManualSplitState> : {};
	const mode = r.mode === "bilingual" ? "bilingual" : "md-pdf";
	const noteProperties = mode === "md-pdf" ? normalizeNoteProperties(r.noteProperties, false) : undefined;
	if (!splitFilePath(r.left, "md") || !splitFilePath(r.right, mode === "bilingual" ? "md" : "pdf") || r.left === r.right) throw new Error("双栏文件组合无效，请重新选择不同的 Markdown／PDF 文件");
	return { mode, left: r.left, right: r.right, entry: r.entry === r.right ? r.right : r.left, ratio: typeof r.ratio === "number" && Number.isFinite(r.ratio) ? Math.max(0.3, Math.min(0.7, r.ratio)) : 0.5,
		linked: r.linked === true, reversed: r.reversed === true, markdownProgress: splitProgress(r.markdownProgress), pdfPage: Number.isSafeInteger(r.pdfPage) && r.pdfPage! > 0 ? r.pdfPage! : 1, pdfProgress: splitProgress(r.pdfProgress), pdfZoom: typeof r.pdfZoom === "number" && Number.isFinite(r.pdfZoom) ? Math.max(0.4, Math.min(4, r.pdfZoom)) : 1,
		...(r.digests && /^[a-f0-9]{64}$/.test(r.digests.left) && /^[a-f0-9]{64}$/.test(r.digests.right) ? { digests: { ...r.digests } } : {}),
		...(typeof r.markdownLine === "number" && Number.isFinite(r.markdownLine) && r.markdownLine >= 0 ? { markdownLine: r.markdownLine } : {}),
		...(r.paragraph && Number.isSafeInteger(r.paragraph.index) && r.paragraph.index >= 0 && Number.isFinite(r.paragraph.inset) ? { paragraph: { index: r.paragraph.index, inset: r.paragraph.inset } } : {}),
		...(r.bilingualState ? { bilingualState: r.bilingualState } : {}), ...(noteProperties ? { noteProperties } : {}) };
}

export function canResumeSplit(state: ManualSplitState | undefined, entry: string, exists: (path: string) => boolean): state is ManualSplitState {
	return !!state && state.entry === entry && (entry === state.left || entry === state.right)
		&& splitFilePath(state.left, "md") && splitFilePath(state.right, state.mode === "bilingual" ? "md" : "pdf")
		&& state.left !== state.right && exists(state.left) && exists(state.right);
}

export function splitEntryPosition(state: ManualSplitState): { page?: number; line?: number } {
	if (state.mode === "md-pdf" && state.entry === state.right) return { page: state.pdfPage };
	return state.markdownLine === undefined ? {} : { line: state.markdownLine };
}

export function applySplitDigests(state: ManualSplitState, digests: NonNullable<ManualSplitState["digests"]>): void {
	if (state.digests && state.digests.left !== digests.left) {
		state.markdownProgress = 0; delete state.paragraph; delete state.markdownLine;
	}
	if (state.digests && state.digests.right !== digests.right) {
		state.pdfPage = 1; state.pdfProgress = 0;
	}
	state.digests = digests;
}

export function bilingualEntryState(state: ManualSplitState, doc: BilingualDocument): BilingualReadingState {
	const saved = normalizeBilingualState(state.bilingualState, doc, state.linked);
	if (state.bilingualState || state.markdownLine === undefined) return saved;
	const language = state.entry === state.right ? "zh-CN" : "en";
	saved.active = language;
	for (const block of doc.files[language].blocks) {
		if (block.lineStart > state.markdownLine) break;
		saved.positions[language] = { blockId: block.id, progress: 0 };
	}
	const paired = saved.linked && correspondingBilingualPosition(doc, language, saved.positions[language]);
	if (paired) saved.positions[language === "en" ? "zh-CN" : "en"] = paired;
	return saved;
}
