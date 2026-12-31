import type { App } from "obsidian";
import { isTranslationPath } from "../annotations/bilingual";
import { isLearningRecord } from "../learning/record-source";
import type { LibraryPaper, LibrarySourceDescription } from "../library/types";
import { isAnnotationFile, noteDirectory } from "../runtime/library-directories";

type FileKind = "论文原文" | "中文译文" | "知识笔记";

export function inTopicNoteFolder(app: App, path: string): boolean {
	return /^wiki\//i.test(path) || path.toLowerCase().startsWith(noteDirectory(app).toLowerCase() + "/");
}

/** Use the same evidence rules for a paper, a standalone file, and an outline preview. */
export function topicFileResolver(app: App, papers: LibraryPaper[]) {
	const sources = new Map<string, LibrarySourceDescription>(), notes = new Set<string>();
	for (const paper of papers) for (const { source, kind, id } of paper.objects) {
		if (kind === "note") notes.add(id);
		if (source && sources.get(source.path)?.verification.state !== "verified") sources.set(source.path, source);
	}
	return (path: string, raw?: string): { kind: FileKind; mineru?: boolean; pdfFingerprint?: string } | undefined => {
		if (isAnnotationFile(app, path) || isLearningRecord(path)) return;
		const source = sources.get(path);
		if (source) {
			const mineru = source.format === "mineru";
			if (source.verification.state !== "verified" && !(mineru && source.verification.state === "unverified")) return;
			if (source.format === "unknown") return;
			if (source.format === "pdf" && source.verification.state === "verified") return { kind: "论文原文", pdfFingerprint: source.verification.fingerprint };
			return { kind: isTranslationPath(path) ? "中文译文" : "论文原文", mineru };
		}
		// A broken package manifest is registered at the folder and covers its article and PDF.
		const parent = /^papers\/[^/]+(?=\/)/.exec(path)?.[0];
		if (parent && sources.get(parent)?.format === "unknown") return;
		if (isTranslationPath(path)) return { kind: "中文译文" };
		if (notes.has(path)) return { kind: "知识笔记" };
		if (/\.md$/i.test(path)) {
			if (inTopicNoteFolder(app, path)) return { kind: "知识笔记" };
			const file = app.vault.getFileByPath?.(path);
			const type = file && app.metadataCache?.getFileCache?.(file)?.frontmatter?.type;
			const header = raw && /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw)?.[1];
			const sourceType = header && /^type:[ \t]*["']?([\w-]+)["']?[ \t]*(?:#.*)?\r?$/m.exec(header)?.[1];
			const isNote = (value: unknown) => typeof value === "string" && /^(note|concept|method|synthesis|dataset|code-project|code-script)$/i.test(value);
			if (isNote(type) || isNote(sourceType)) return { kind: "知识笔记" };
		}
		// Keep standalone manuscript files usable without bypassing package checks.
		if (/\.(md|pdf|xml)$/i.test(path) && !/(^|\/)_source\//i.test(path)) return { kind: "论文原文" };
	};
}
