import type { App } from "obsidian";
import { readAnnotationRecords } from "../annotations/annotation-service";
import { readAnnotationDocument } from "../annotations/document-store";
import { listedExcerpt } from "../annotations/excerpt";
import { maskLearningBlocks } from "../learning/curated-block";
import { isLearningRecord } from "../learning/record-source";
import { clipperDirectory, isClipperPath } from "../library/clipper";
import type { LibraryPaper } from "../library/types";
import { MineruPackageLoader } from "../mineru/package-loader";
import { contentHash } from "../retrieval/chunks";
import type { KnowledgeRetrievalService } from "../retrieval/service";
import type { KnowledgeHit } from "../retrieval/types";
import { articleAnnotationNames, isAnnotationFile, noteDirectory } from "../runtime/library-directories";
import { paperRefs, parseTopicFileRef, TOPIC_CITATION_LIMIT, type TopicMaterials, type TopicCitation, type TopicCoverage, type TopicScan } from "./materials";
import { jatsPassages, textPassages, topicPdfText } from "./material-text";
import { topicQueryTerms } from "./retrieval-query";
import { matchingPassages, requestedRows, type ComparisonRow } from "./comparison";

interface Document { title: string; group: string; kind: TopicCitation["kind"] }
interface Candidate { group: string; score: number; row: TopicCitation }
export type TopicSearchHit = TopicCitation & { previewOnly?: true };
type KnowledgeSearch = KnowledgeRetrievalService["search"];

async function rankedNotes(search: KnowledgeSearch | undefined, query: string, identityQuery: string, paths: string[] | undefined, signal: AbortSignal) {
	const ranks = new Map<string, Array<{ hit: KnowledgeHit; rank: number }>>();
	if (!search || paths?.length === 0) return ranks;
	try {
		const result = await search(query, { signal, identityQuery, paperPaths: paths, limit: 10, perDocumentLimit: 8 });
		if (result.mode !== "lexical") result.hits.forEach((hit, rank) => {
			const entries = ranks.get(hit.path) || [];
			entries.push({ hit, rank });
			ranks.set(hit.path, entries);
		});
	} catch { signal.throwIfAborted(); }
	return ranks;
}

export async function searchTopicMaterials(app: App, papers: LibraryPaper[], scope: TopicMaterials, question: string,
	signal: AbortSignal, search?: KnowledgeSearch, report?: (coverage: TopicCoverage[], scan: TopicScan) => void): Promise<TopicSearchHit[]> {
	if (scope.mode === "free") return [];
	signal.throwIfAborted();
	const selected = scope.mode === "selected", refs = new Set(scope.papers);
	const limit = selected && refs.size === 1 ? 8 : TOPIC_CITATION_LIMIT;
	const query = topicQueryTerms(question);
	const scanStats: TopicScan = { files: 0, pdfReads: 0, pdfBytes: 0 };
	const documents = new Map<string, Document>(), mineru = new Set<string>();
	const annotations = new Set<string>(), owners = new Map<string, string>();
	const learningRecords = new Set<string>();
	const readable = new Set<string>(), titles = new Map<string, string>(), aliases = new Map<string, string>();
	const markdownFiles = () => app.vault.getMarkdownFiles?.() || [];
	const fileByPath = (path: string) => app.vault.getFileByPath ? app.vault.getFileByPath(path) : markdownFiles().find(file => file.path === path);
	const best = new Map<string, Candidate[]>();
	const requested = selected && (refs.size > 1 || question.startsWith("逐篇比较")) ? requestedRows(question) : [];
	const originals = new Set<string>();
	const byDimension = new Map<string, Map<ComparisonRow, Candidate>>();
	const previews = new Map<string, TopicSearchHit>();
	const byScore = (a: Candidate, b: Candidate) => b.score - a.score;
	// A paper and all its sidecars share the same scoring function and quota.
	function offer(group: string, row: TopicCitation, score = query.score(row.text, row.section)) {
		const candidate = { group, score, row };
		if (requested.length) {
			// Keep one candidate per requested dimension even if one long section fills the lexical quota.
			for (const { name } of matchingPassages(row)) {
				if (!requested.includes(name)) continue;
				const choices = byDimension.get(group) || new Map<ComparisonRow, Candidate>();
				if (!choices.has(name) || choices.get(name)!.score < score) choices.set(name, candidate);
				byDimension.set(group, choices);
			}
		}
		if (!score) return;
		const hits = best.get(group) || [];
		if (hits.length === limit && hits[limit - 1].score >= score) return;
		hits.push(candidate);
		hits.sort(byScore);
		if (hits.length > limit) hits.pop();
		best.set(group, hits);
	}
	function register(path: string, group: string, title: string, kind: Document["kind"]) {
		if (isAnnotationFile(app, path)) { annotations.add(path); return; }
		if (/\.md$/i.test(path)) {
			const file = fileByPath(path);
			if (isLearningRecord(path, file && app.metadataCache?.getFileCache?.(file)?.frontmatter?.type)) {
				learningRecords.add(path);
				return;
			}
		}
		documents.set(path, { group, title: title.slice(0, 500), kind });
		owners.set(path, group);
	}
	for (const p of papers) {
		const group = paperRefs(p).find(id => !selected || refs.has(id));
		if (!group) continue;
		if (selected) {
			titles.set(group, p.title);
			for (const id of paperRefs(p)) if (refs.has(id)) aliases.set(id, group);
		}
		for (const o of p.objects) {
			const source = o.source;
			if (source?.format === "mineru" && source.verification.state === "unverified") mineru.add(source.path);
			if (source && (source.verification.state === "verified" || mineru.has(source.path))) {
				register(source.path, group, p.title, "论文原文");
				if (source.bilingual && source.path.endsWith("/paper.md")) register(source.path.replace(/paper\.md$/, "paper.zh-CN.md"), group, p.title, "中文译文");
			} else if (o.kind === "note") register(o.id, group, o.title, "知识笔记");
			else if (o.annotationPath) annotations.add(o.annotationPath);
		}
		if (!p.objects.some(o => o.kind === "source") && p.paperId) {
			readable.add(group);
			const text = [p.title, ...Object.values(p.identifiers)].join(" · ").slice(0, 1200);
			offer(group, { kind: "仅书目", source: p.paperId, title: p.title.slice(0, 500), digest: contentHash(text), at: 0, text });
		}
	}
	if (selected) {
		for (const id of refs) {
			const path = parseTopicFileRef(id);
			if (!path) continue;
			const registered = documents.get(path);
			if (registered) { aliases.set(id, registered.group); continue; }
			const file = fileByPath(path);
			if (!file) continue;
			const cache = app.metadataCache?.getFileCache?.(file);
			const title = cache?.frontmatter?.title;
			register(path, id, (typeof title === "string" && title.trim()) || cache?.headings?.find(h => h.level === 1)?.heading || file.basename, "论文原文");
		}
	} else {
		for (const f of markdownFiles()) {
			if (isAnnotationFile(app, f.path)) annotations.add(f.path);
			else if ((f.path.startsWith(noteDirectory(app) + "/") || f.path.startsWith("wiki/")) && !documents.has(f.path)) register(f.path, f.path, f.basename, "知识笔记");
		}
		// Verified packages already expose article.md. Never bypass package checks via _source/article.xml.
		for (const f of app.vault.getFiles?.() || []) {
			if (/\.xml$/i.test(f.path) && !/(^|\/)_source\//.test(f.path) && parseTopicFileRef("file:" + f.path) && !documents.has(f.path)) register(f.path, f.path, f.basename, "论文原文");
		}
	}

	const dir = clipperDirectory(app);
	for (const [source, { group }] of documents) {
		signal.throwIfAborted();
		if (!/\.(md|pdf)$/i.test(source)) continue;
		if (!selected) continue;
		let annotationSource = source;
		if (isClipperPath(source) && dir) {
			try {
				annotationSource = await dir.vaultFile(source);
				owners.set(annotationSource, group);
			} catch { signal.throwIfAborted(); }
		}
		for (const path of articleAnnotationNames(annotationSource)) {
			if (isClipperPath(path) || fileByPath(path)) annotations.add(path);
		}
	}
	const paths = selected ? [...documents.keys()].filter(path => /\.md$/i.test(path)) : undefined;
	const ranks = await rankedNotes(search, query.expanded, question.split("\n")[0], paths, signal);
	for (const [source, { title, kind, group }] of documents) {
		signal.throwIfAborted();
		scanStats.files++;
		const scan = (passages: ReturnType<typeof textPassages>, digest: string, page?: number) => {
			const ranked = ranks.get(source)?.filter(({ hit }) => hit.hash === digest);
			// One indexed chunk may span many paragraphs. Apply its rank only once.
			const matches = new Map<number, Candidate>();
			for (const part of passages) {
				if (selected) readable.add(group);
				if (requested.length && kind === "论文原文") originals.add(group);
				const row = { source, title, kind, digest, ...part, ...(page ? { page } : {}) };
				if (selected && refs.has("file:" + source) && !previews.has(source)) previews.set(source, { ...row, previewOnly: true });
				const match = ranked?.find(({ hit }) => part.at < hit.end && part.at + part.text.length > hit.start);
				if (!match) { offer(group, row); continue; }
				const score = query.score(row.text, row.section), previous = matches.get(match.rank);
				if (!previous || score > previous.score) {
					if (previous) offer(group, previous.row, previous.score);
					matches.set(match.rank, { group, row, score });
				} else offer(group, row, score);
			}
			for (const [rank, { row, score }] of matches) {
				offer(group, row, score + 4 / (1 + rank));
			}
		};
		try {
			if (/\.pdf$/i.test(source)) {
				const { pages, digest } = await topicPdfText(app, source, signal, size => {
					scanStats.pdfReads++; scanStats.pdfBytes += size;
				});
				pages.forEach((text, index) => scan(textPassages(text, false), digest, index + 1));
			} else if (/\.(md|xml)$/i.test(source)) {
				const file = fileByPath(source);
				const raw = file ? await app.vault.cachedRead(file) : isClipperPath(source) ? await dir?.text(source) : undefined;
				if (!raw) continue;
				if (/\.xml$/i.test(source)) scan(jatsPassages(raw), contentHash(raw));
				else if (isLearningRecord(source, undefined, raw)) learningRecords.add(source);
				// Mask before scoring and hybrid merging. Anchors and digests still refer to the original file.
				else scan(textPassages(maskLearningBlocks(raw), true), contentHash(raw));
			}
		} catch { signal.throwIfAborted(); }
	}
	if (selected) for (const ref of refs) {
		const path = parseTopicFileRef(ref);
		if (path && learningRecords.has(path)) throw new Error("所选文件是学习问答记录，不能作为原文证据。请改选原文或知识笔记。");
	}
	// A readable comparison file can have zero hits. An unreadable file invalidates the comparison.
	if (selected && refs.size > 1) for (const id of refs) {
		const path = parseTopicFileRef(id);
		if (path && !previews.has(path)) throw new Error(`未能从「${path}」读取可引用的正文，请检查文件或调整所选资料。`);
	}
	for (const path of annotations) {
		signal.throwIfAborted();
		scanStats.files++;
		try {
			const file = fileByPath(path);
			const raw = file ? await app.vault.cachedRead(file) : isClipperPath(path) ? await readAnnotationDocument(app, path) : null;
			if (!raw) continue;
			const digest = contentHash(raw);
			for (const r of readAnnotationRecords(raw, path).records) {
				if (learningRecords.has(r.sourcePath) || isLearningRecord(r.sourcePath)) continue;
				const owner = owners.get(r.sourcePath);
				if (selected && !owner) continue;
				const at = raw.indexOf("<!-- agent-dashboard:annotation-start " + r.id + " -->");
				if (at < 0) continue;
				const ref = { source: path, title: (r.section || r.sourcePath).slice(0, 500), digest, at, ...(r.section ? { section: r.section.slice(-500) } : {}) };
				if (listedExcerpt(r)) offer(owner || path, { ...ref, kind: "原句摘录", text: r.selectedText.slice(0, 1200) });
				for (const { text } of textPassages(r.manualText, false)) offer(owner || path, { ...ref, kind: "个人批注", text });
			}
		} catch { signal.throwIfAborted(); }
	}
	signal.throwIfAborted();
	// Verify only packages that can win a slot, then refill from the remaining candidates.
	const checked = new Map<string, boolean>();
	const priority = new Set([...byDimension.values()].flatMap(rows => [...rows.values()]));
	const ordered = [...priority].sort(byScore).concat([...best.values()].flat().filter(c => !priority.has(c)).sort(byScore));
	const chosen = new Set<Candidate>();
	async function verified(hit: Candidate) {
		const { source, digest } = hit.row;
		if (mineru.has(source)) {
			if (!checked.has(source)) {
				try {
					await new MineruPackageLoader(app, { signal }).load(source);
					const file = fileByPath(source);
					checked.set(source, !!file && contentHash(await app.vault.read(file)) === digest);
				} catch { signal.throwIfAborted(); checked.set(source, false); }
			}
			return checked.get(source) === true;
		}
		return true;
	}
	async function choose(hit: Candidate) {
		if (await verified(hit)) chosen.add(hit);
	}
	if (selected && refs.size > 1) {
		const counts = new Map<string, number>();
		for (let round = 1; round <= Math.max(2, requested.length) && chosen.size < limit; round++) {
			for (const hit of ordered) {
				if (chosen.size >= limit) break;
				const count = counts.get(hit.group) || 0;
				if (chosen.has(hit) || count >= round) continue;
				await choose(hit);
				if (chosen.has(hit)) counts.set(hit.group, count + 1);
			}
		}
	}
	for (const hit of ordered) {
		if (chosen.size >= limit) break;
		if (!chosen.has(hit)) await choose(hit);
	}
	signal.throwIfAborted();
	const ranked = [...chosen].sort(byScore);
	const coverage: TopicCoverage[] = selected && report ? [...refs].map(id => {
		const group = aliases.get(id) ?? id;
		const title = (titles.get(group) || parseTopicFileRef(id) || id).slice(0, 500);
		const numbers = ranked.flatMap((hit, i) => hit.group === group ? [i + 1] : []);
		const hits = [...(best.get(group) ?? []), ...(byDimension.get(group)?.values() ?? [])];
		const failed = !readable.has(group) || (hits.length && hits.every(hit => checked.get(hit.row.source) === false));
		return { id, title, numbers, status: numbers.length ? "included" : failed ? "failed" : hits.length ? "limit" : "miss" };
	}) : [];
	const result: TopicSearchHit[] = ranked.map(hit => hit.row);
	if (requested.length && coverage.length) {
		// Reuse the scan, keeping extra passages separate from numbered model inputs.
		// Reserve room in the 512 KiB request event for web sources, attachments and metadata.
		let remaining = Math.min(128 * 1024, 368 * 1024 - Buffer.byteLength(JSON.stringify([scope, coverage, result])));
		const filled = coverage.map(paper => new Set(paper.numbers.flatMap(n =>
			matchingPassages(result[n - 1]).map(match => match.name))));
		for (const paper of coverage) paper.comparison = { checks: {}, local: [] };
		for (const name of requested) for (const [index, paper] of coverage.entries()) {
			signal.throwIfAborted();
			const group = aliases.get(paper.id) ?? paper.id;
			const { checks, local } = paper.comparison!;
			if (!originals.has(group) || paper.status === "failed") continue;
			checks[name] = "scanned";
			if (filled[index].has(name)) continue;
			const candidate = byDimension.get(group)?.get(name);
			if (!candidate) continue;
			const file = parseTopicFileRef(paper.id);
			if (file && file !== candidate.row.source) { checks[name] = "failed"; continue; }
			const size = Buffer.byteLength(JSON.stringify(candidate.row)) + 1;
			if (size > remaining) { checks[name] = "limit"; continue; }
			if (!await verified(candidate)) { checks[name] = "failed"; continue; }
			local.push(candidate.row);
			remaining -= size;
			for (const match of matchingPassages(candidate.row)) filled[index].add(match.name);
		}
	}
	signal.throwIfAborted();
	report?.(coverage, scanStats);
	// Preserve the standalone temporary-file preview API. Previews never enter study evidence.
	if (selected && refs.size === 1 && result.length < limit) for (const preview of previews.values()) {
		if (!result.some(row => row.source === preview.source && row.page === preview.page && row.at === preview.at)) result.push(preview);
	}
	return result;
}
