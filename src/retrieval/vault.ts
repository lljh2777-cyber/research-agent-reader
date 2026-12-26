import { TFile, type App } from "obsidian";
import { setTimeout as delay } from "node:timers/promises";
import { contentHash, knowledgeCategory } from "./chunks";
import type { DocumentScope, KnowledgeDocument } from "./types";
import { noteDirectory } from "../runtime/library-directories";
import { isLearningRecord } from "../learning/record-source";

const strings = (value: unknown): string[] => (Array.isArray(value) ? value : value ? [value] : []).map(String);
export async function readKnowledgeDocuments(app: App, signal?: AbortSignal, scope?: DocumentScope): Promise<KnowledgeDocument[]> {
	const root = noteDirectory(app);
	const isSource = (path: string) => knowledgeCategory(path, root) === "sources";
	const candidates = scope?.paperPaths ? [...new Set(scope.paperPaths)].map(path => app.vault.getFileByPath(path)) : app.vault.getMarkdownFiles();
	const files = candidates.filter((file): file is TFile => file instanceof TFile && !!knowledgeCategory(file.path, root)
		&& !isLearningRecord(file.path, app.metadataCache.getFileCache(file)?.frontmatter?.type)).sort((a, b) => a.path.localeCompare(b.path));
	if (files.length > 5000) throw new Error("知识笔记超过 5,000 篇，当前索引范围需缩小");
	const docs: KnowledgeDocument[] = [];
	for (const [i, file] of files.entries()) {
		signal?.throwIfAborted();
		scope?.onDocumentRead?.();
		const text = await app.vault.cachedRead(file);
		if (isLearningRecord(file.path, undefined, text)) continue;
		if (text.length > 250000) throw new Error("笔记过长，无法完整建立索引：" + file.path);
		const metadata = app.metadataCache.getFileCache(file)?.frontmatter || {};
		const sourcePaths = strings(metadata.sources).map((value) => value.replace(/^\[\[|\]\]$/g, "").split(/[|#]/)[0]).map((value) => value.endsWith(".md") ? value : value + ".md").filter(isSource);
		const category = knowledgeCategory(file.path, root);
		docs.push({ path: file.path, category, title: String(metadata.title || file.basename).slice(0, 500), text, hash: contentHash(text), aliases: [...strings(metadata.aliases), ...strings(metadata.tags)],
			doi: String(metadata.doi || ""), year: String(metadata.year || ""), authors: strings(metadata.authors).join("; "), origins: category === "sources" ? [file.path] : sourcePaths,
			depth: String(metadata.reading_depth || metadata.status || "未标注"), basis: String(metadata.evidence_basis || "未标注") });
		if (i % 25 === 24) await delay(0, undefined, { signal });
	}
	return docs;
}
