import type { App, TFile } from "obsidian";
import { readExcerptSnapshot, type ExcerptLibraryService, type ExcerptRef } from "../annotations/excerpt-library";
import type { AnnotationRecord } from "../annotations/types";
import { KNOWLEDGE_DRAFT_ROOT } from "../curation/draft-store";
import type { KnowledgePages } from "../curation/page";
import type { AnswerSnapshot } from "../learning/answer-snapshot";
import { readAnswerExcerpt, type AnswerExcerptService } from "../learning/answer-excerpts";
import { isReadingQaPath } from "../learning/record-source";
import type { LibraryObjectSummary, LibraryPaper } from "../library/types";
import { paperReadingFiles } from "../reader/paper-files";
import { articleAnnotationNames, isArticleAnnotationPath, noteDirectory } from "../runtime/library-directories";
import { isTopicSessionExport } from "../topic-learning/export-path";

export type SavedScope = { kind: "paper"; paper: LibraryPaper } | { kind: "topic"; id: string; title: string };
export const SAVED_KINDS = { excerpt: "原句摘录", answer: "回答摘录", record: "学习记录", note: "笔记", draft: "知识页草稿" };
export type SavedItem = { title: string; path: string } & (
	{ kind: "excerpt"; ref: ExcerptRef } | { kind: "answer" } | { kind: "record"; owner: string } |
	{ kind: "note"; object?: LibraryObjectSummary } | { kind: "draft"; id: string }
);
export interface SavedSources {
	excerpts: Pick<ExcerptLibraryService, "list">;
	answers: Pick<AnswerExcerptService, "list">;
	pages: Pick<KnowledgePages, "summaries">;
}

function exportPath(scope: SavedScope, path: string, root: string): boolean {
	return scope.kind === "topic" ? isTopicSessionExport(path, root, scope.id) : isReadingQaPath(path, root);
}

async function exportHeader(app: App, file: TFile, scope: SavedScope) {
	if (file.stat.size > 16 * 1024 * 1024) throw new Error("学习记录过大，请直接打开文件");
	const raw = await app.vault.cachedRead(file);
	const header = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw)?.[1];
	if (!header) return;
	const field = (name: string): string => {
		const value = new RegExp("^" + name + ":[ \\t]*(.+)$", "m").exec(header)?.[1]?.trim();
		if (!value) return "";
		if (!value.startsWith('"')) return value;
		const parsed = JSON.parse(value);
		return typeof parsed === "string" ? parsed : "";
	};
	return { owner: field(scope.kind === "topic" ? "topic_session" : "reading_session"), title: field("title") || file.basename };
}

export async function verifySavedExport(app: App, scope: SavedScope, item: Extract<SavedItem, { kind: "record" }>, signal: AbortSignal) {
	signal.throwIfAborted();
	const file = app.vault.getFileByPath(item.path);
	if (!file || !exportPath(scope, item.path, noteDirectory(app)) || (await exportHeader(app, file, scope))?.owner !== item.owner ||
		file.path !== item.path || app.vault.getFileByPath(item.path) !== file) throw new Error("学习记录已变化或移动，请重新查看已保存内容");
	signal.throwIfAborted();
}

// Resolve links only when the user opens the list. Titles are display fields, never association keys.
export async function readSavedContent(app: App, scope: SavedScope, sources: SavedSources, signal: AbortSignal) {
	signal.throwIfAborted();
	const items: SavedItem[] = [], issues: string[] = [];
	const objects = scope.kind === "paper" ? scope.paper.objects : [];
	if (scope.kind === "paper" && scope.paper.association === "conflict") throw new Error("文献身份有冲突，请先核对原文关联");
	const paths = new Set(scope.kind === "paper" ? paperReadingFiles(scope.paper).map(f => f.path) : []);
	const sessions = new Set<string>(), annotations = new Set<string>(), companions = new Set<string>();
	const pdfVersions = new Map<string, string>();
	for (const item of objects) {
		if (item.source?.format === "pdf") {
			const { path, verification } = item.source;
			if (verification.state === "verified") {
				pdfVersions.set(path, verification.fingerprint);
				paths.add(path);
			} else issues.push("PDF 尚未核验，暂不按路径关联学习历史：" + path);
		} else if (item.source) paths.add(item.source.path);
		if (item.kind === "session") sessions.add(item.id);
		if (item.kind === "annotation") { annotations.add(item.id); if (item.annotationPath) companions.add(item.annotationPath); }
		if (item.kind === "note") items.push({ kind: "note", title: item.title, path: item.id, object: item });
	}
	const matchesExcerpt = (record: AnnotationRecord) => {
		if (annotations.has(record.annotationPath + "#" + record.id)) return true;
		if (record.pdfExcerpt) return pdfVersions.has(record.sourcePath) && pdfVersions.get(record.sourcePath) === record.pdfExcerpt.digest;
		return paths.has(record.sourcePath);
	};
	const matchesAnswer = (answer: AnswerSnapshot) => {
		if (answer.ref.kind === "topic") return scope.kind === "topic" && answer.ref.topicId === scope.id;
		// A PDF answer has no separate file fingerprint. Only its linked session can identify that revision.
		if (scope.kind !== "paper") return false;
		if (sessions.has(answer.ref.sessionId)) return true;
		return answer.context.kind !== "code" && answer.context.kind !== "pdf" && paths.has(answer.context.location);
	};
	const collect = async (label: string, run: () => Promise<void>) => {
		try { await run(); } catch (e) { signal.throwIfAborted(); issues.push(label + "读取失败：" + String(e)); }
	};
	await Promise.all([
		collect("原句摘录", async () => {
			if (scope.kind !== "paper" || (!paths.size && !annotations.size)) return;
			for (const path of paths) for (const name of articleAnnotationNames(path)) companions.add(name);
			const list = await sources.excerpts.list(signal, path => !isArticleAnnotationPath(path) || companions.has(path));
			issues.push(...list.issues);
			for (const { record } of list.entries) if (matchesExcerpt(record)) {
				items.push({ kind: "excerpt", title: record.selectedText.slice(0, 120), path: record.annotationPath, ref: { id: record.id, annotationPath: record.annotationPath } });
			}
		}),
		collect("回答摘录", async () => {
			const list = await sources.answers.list(signal);
			issues.push(...list.issues);
			for (const { path, record } of list.entries) if (matchesAnswer(record.answer)) items.push({ kind: "answer", title: record.answer.title, path });
		}),
		collect("草稿与笔记", async () => {
			const list = await sources.pages.summaries(signal, draft => {
				const m = draft.material;
				if (!m) return false;
				return m.kind === "answer" ? matchesAnswer(readAnswerExcerpt(m.raw, m.path).record.answer)
					: scope.kind === "paper" && matchesExcerpt(readExcerptSnapshot(m.raw, { annotationPath: m.path, id: m.excerptId }).record);
			});
			issues.push(...list.issues);
			for (const entry of list.entries) {
				items.push({ kind: "draft", title: entry.title, path: KNOWLEDGE_DRAFT_ROOT + "/" + entry.id, id: entry.id });
				if (entry.page?.complete && !items.some(item => item.kind === "note" && item.path === entry.page!.path)) items.push({ kind: "note", title: entry.page.path.split("/").pop()!, path: entry.page.path });
				for (const issue of entry.issues) issues.push(entry.title + "：" + issue);
			}
		}),
		collect("学习记录", async () => {
			if (scope.kind === "paper" && !sessions.size) return;
			const root = noteDirectory(app);
			let remaining = 32 * 1024 * 1024;
			for (const file of app.vault.getMarkdownFiles()) {
				signal.throwIfAborted();
				if (!exportPath(scope, file.path, root)) continue;
				const owner = app.metadataCache.getFileCache(file)?.frontmatter?.reading_session;
				if (scope.kind === "paper" && owner && !sessions.has(owner)) continue;
				if ((remaining -= file.stat.size) < 0) { issues.push("学习记录超过 32 MiB 读取上限，列表可能不完整"); break; }
				try {
					const h = await exportHeader(app, file, scope);
					if (h && (scope.kind === "topic" ? h.owner === scope.id : sessions.has(h.owner))) items.push({ kind: "record", path: file.path, title: h.title, owner: h.owner });
				} catch (e) { issues.push(file.path + "：" + String(e)); }
			}
		}),
	]);
	signal.throwIfAborted();
	return { items, issues };
}
