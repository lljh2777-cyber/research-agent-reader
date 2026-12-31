import { TFile, type App } from "obsidian";
import { setTimeout as delay } from "node:timers/promises";
import { contentHash, knowledgeCategory } from "./chunks";
import type { DocumentScope, KnowledgeDocument } from "./types";
import { noteDirectory } from "../runtime/library-directories";
import { isLearningRecord } from "../learning/record-source";
import { conflictingNoteIdentifiers, noteIdentifiers } from "../papers/note-identity";
import type { ReadingSource } from "../reading/types";

/** Resolve from source metadata before reading bodies. An empty scope must never become a vault search. */
export function currentPaperScope(app: App, question: string, source: ReadingSource): string[] | undefined {
	if (!/本文|本篇|这篇|该文|本研究|这项研究|作者|\b(?:this (?:paper|study|article)|the authors?)\b/i.test(question)) return;
	// Comparing groups within a paper does not authorize a cross-paper search.
	const crossPaper = /跨(?:论文|文献|研究)|(?:其他|其它|另(?:一?[篇项])?|多篇|两篇)(?:论文|文献|研究)|\b(?:other|another) (?:papers?|studies|study|articles?)\b/i;
	const comparison = /(?:比较|对比)(?:一下)?(?:本文|这篇论文|本研究)(?:与|和)|(?:本文|这篇论文|本研究)(?:与|和).*(?:相比|对比|比较)|\bcompare this (?:paper|study|article) (?:to|with)\b/i;
	if (crossPaper.test(question) || comparison.test(question)) return;
	const root = noteDirectory(app), manifest = source.structured?.manifest;
	const key = manifest?.citekey || source.path.replace(/\\/g, "/").match(/(?:^|\/)papers\/([^/]+)\/article\.md$/)?.[1];
	const title = source.title.trim().toLowerCase();
	const byId: string[] = [], byKey: string[] = [], byTitle: string[] = [];
	for (const file of app.vault.getMarkdownFiles()) {
		if (knowledgeCategory(file.path, root) !== "sources") continue;
		const metadata = app.metadataCache.getFileCache(file)?.frontmatter || {};
		if (isLearningRecord(file.path, metadata.type)) continue;
		if (manifest) {
			if (conflictingNoteIdentifiers(manifest.identity, metadata)) continue;
			const ids = noteIdentifiers(metadata);
			if ((["doi", "pmid", "pmcid"] as const).some(id => ids[id] && ids[id] === manifest.identity.identifiers[id])) byId.push(file.path);
		}
		if (key && (file.path === "wiki/sources/" + key + ".md" || file.path === root + "/sources/" + key + ".md")) byKey.push(file.path);
		if (!manifest && title && String(metadata.title || file.basename).trim().toLowerCase() === title) byTitle.push(file.path);
	}
	const matches = byId.length ? byId : byKey.length ? byKey : byTitle;
	return matches.length === 1 ? matches : [];
}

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
