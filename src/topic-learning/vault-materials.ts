import { loadPdfJs, type App } from "obsidian";
import { readPdfBytes } from "../annotations/native-pdf-excerpt";
import { PDF_EXCERPT_MAX_PAGES } from "../annotations/pdf-excerpt";
import { readAnnotationRecords } from "../annotations/annotation-service";
import { clipperDirectory, isClipperPath } from "../library/clipper";
import type { LibraryPaper } from "../library/types";
import { MineruPackageLoader } from "../mineru/package-loader";
import { bytesDigest } from "../papers/identity";
import { tokenizeForLexicalRetrieval } from "../query/lexical-retrieval";
import { isAnnotationFile, noteDirectory } from "../runtime/library-directories";
import { paperRefs, parseTopicFileRef, type TopicMaterials, type TopicCitation } from "./materials";

const hash = (raw: string) => bytesDigest(new TextEncoder().encode(raw));
export async function searchTopicMaterials(app: App, papers: LibraryPaper[], scope: TopicMaterials, question: string, signal: AbortSignal): Promise<TopicCitation[]> {
	if (scope.mode === "free") return [];
	const selected = scope.mode === "selected", refs = new Set(scope.papers);
	const mineru = new Set<string>();
	const sources = new Map<string, string>(), notes = new Map<string, string>();
	const markdownFiles = () => app.vault.getMarkdownFiles?.() || [];
	const fileByPath = (path: string) => app.vault.getFileByPath ? app.vault.getFileByPath(path) : markdownFiles().find(file => file.path === path);
	const terms = tokenizeForLexicalRetrieval(question, 32), query = question.toLowerCase().trim();
	const best = new Map<string, { score: number; row: TopicCitation }[]>();
	function offer(row: TopicCitation, fallback = false) {
		const text = row.text.toLowerCase();
		const score = (query && text.includes(query) ? 16 : 0) + terms.reduce((sum, term) => sum + Number(text.includes(term)), 0);
		if (!score && !fallback) return;
		const hits = best.get(row.source) || [];
		if (hits.length === 2 && hits[1].score >= score) return;
		hits.push({ score, row }); hits.sort((a,b) => b.score - a.score); best.set(row.source, hits.slice(0, 2));
	}
	for (const p of papers) {
		if (selected && !paperRefs(p).some(id => refs.has(id))) continue;
		for (const o of p.objects) {
			if (o.source?.format === "mineru" && o.source.verification.state === "unverified") {
				mineru.add(o.source.path); sources.set(o.source.path, p.title);
			} else if (o.source?.verification.state === "verified") {
				sources.set(o.source.path, p.title);
				if (o.source.bilingual && o.source.path.endsWith("/paper.md")) sources.set(o.source.path.replace(/paper\.md$/, "paper.zh-CN.md"), p.title);
			} else if (o.kind === "note") notes.set(o.id, o.title);
		}
		if (!p.objects.some(o => o.kind === "source") && p.paperId) {
			const text = [p.title, ...Object.values(p.identifiers)].join(" · ").slice(0, 1200);
			offer({ kind: "仅书目", source: p.paperId, title: p.title.slice(0,500), digest: hash(text), at: 0, text }, selected);
		}
	}
	if (selected) for (const id of refs) {
		const path = parseTopicFileRef(id);
		if (!path || isAnnotationFile(app, path) || sources.has(path)) continue;
		const file = fileByPath(path);
		if (!file) continue;
		const cache = app.metadataCache?.getFileCache?.(file);
		const title = cache?.frontmatter?.title;
		sources.set(path, (typeof title === "string" && title.trim()) || cache?.headings?.find(h => h.level === 1)?.heading || file.basename);
	}
	const dir = clipperDirectory(app);
	function annotationCitations(path: string, raw: string) {
		const digest = hash(raw);
		for (const r of readAnnotationRecords(raw, path).records) {
			const at = raw.indexOf("<!-- agent-dashboard:annotation-start " + r.id + " -->");
			if (at < 0) continue;
			const ref = { source: path, title: (r.section || r.sourcePath).slice(0,500), digest, at };
			if ((r.excerpt || r.pdfExcerpt) && r.excerptListed !== false) offer({ ...ref, kind: "原句摘录", text: r.selectedText.slice(0,1200) });
			if (r.manualText.trim()) offer({ ...ref, kind: "个人批注", text: r.manualText.slice(0,1200) });
		}
	}
	for (const f of selected ? [] : markdownFiles()) {
		if (isAnnotationFile(app, f.path)) {
			annotationCitations(f.path, await app.vault.cachedRead(f));
		} else if ((f.path.startsWith(noteDirectory(app) + "/") || f.path.startsWith("wiki/")) && !sources.has(f.path)) notes.set(f.path, f.basename);
		signal.throwIfAborted();
	}
	const scan = (source: string, title: string, kind: TopicCitation["kind"], raw: string, digest: string, page?: number) => {
		const bodyStart = page ? 0 : (/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(raw)?.[0].length || 0);
		let first = true;
		for (const paragraph of raw.slice(bodyStart).matchAll(/[^\r\n][^\n]*(?:\n(?!\s*\n)[^\n]+)*/g)) {
			for (let pos = 0; pos < paragraph[0].length; pos += 1000) {
				const text = paragraph[0].slice(pos, pos + 1100);
				if (!text.trim() || /^#{1,6}\s[^\n]*$/.test(text)) continue;
				offer({ source, title: title.slice(0,500), kind, digest, text, at: bodyStart + paragraph.index! + pos, ...(page ? { page } : {}) }, selected && first && (!page || page === 1)); first = false;
			}
		}
	};
	for (const [source, title] of new Map([...notes, ...sources])) {
		signal.throwIfAborted();
		if (source.toLowerCase().endsWith(".pdf")) {
			let task: ReturnType<Awaited<ReturnType<typeof loadPdfJs>>["getDocument"]> | undefined;
			try {
				const bytes = await readPdfBytes(app, source, signal), digest = bytesDigest(bytes), js = await loadPdfJs();
				task = js.getDocument({ data: bytes, isEvalSupported: false }); const pdf = await task.promise;
				if (pdf.numPages > PDF_EXCERPT_MAX_PAGES) continue;
				for (let page = 1; page <= pdf.numPages; page++) {
					signal.throwIfAborted(); const content = await (await pdf.getPage(page)).getTextContent();
					const text = content.items.map((item: { str?: string; hasEOL?: boolean }) => (item.str || "") + (item.hasEOL ? "\n" : " ")).join("");
					scan(source, title, "论文原文", text, digest, page);
				}
			} catch { signal.throwIfAborted(); } finally { await task?.destroy(); }
		} else if (/\.md$/i.test(source)) {
			const file = fileByPath(source);
			try {
				const raw = file ? await app.vault.cachedRead(file) : isClipperPath(source) ? await dir?.text(source) : undefined;
				if (raw) scan(source, title, sources.has(source) ? source.endsWith("zh-CN.md") ? "中文译文" : "论文原文" : "知识笔记", raw, hash(raw));
			} catch { signal.throwIfAborted(); }
		}
	}
	// A partial comparison can look complete to the model when a temporary file disappears.
	if (selected && refs.size > 1) for (const id of refs) {
		const path = parseTopicFileRef(id);
		if (path && !best.has(path)) throw new Error(`未能从「${path}」读取可引用的正文，请检查文件或调整所选资料。`);
	}
	const groups = [...best.values()].sort((a,b) => b[0].score - a[0].score);
	const citations: TopicCitation[] = [], checked = new Map<string, boolean>();
	for (const {row} of [...groups.map(g => g[0]), ...groups.flatMap(g => g.slice(1))]) {
		signal.throwIfAborted();
		if (mineru.has(row.source)) {
			if (!checked.has(row.source)) {
				try {
					await new MineruPackageLoader(app,{signal}).load(row.source);
					const file = fileByPath(row.source);
					checked.set(row.source, !!file && hash(await app.vault.read(file)) === row.digest);
				} catch { signal.throwIfAborted(); checked.set(row.source,false); }
			}
			if (!checked.get(row.source)) continue;
		}
		citations.push(row);
		if (citations.length === 8) break;
	}
	return citations;
}
