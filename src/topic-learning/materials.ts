import type { LibraryPaper } from "../library/types";
import { comparisonRows, type ComparisonRow } from "./comparison";
export const scopeNames = { free: "自由讨论", selected: "选定文献", vault: "整个知识库" } as const;
export interface TopicMaterials { mode: keyof typeof scopeNames; papers: string[] }
export interface TopicCitation { kind: "论文原文" | "中文译文" | "原句摘录" | "个人批注" | "知识笔记" | "仅书目"; title: string; source: string; at: number; digest: string; text: string; page?: number; section?: string }
export const TOPIC_CITATION_LIMIT = 16;
// Older attempts have only a label. They remain readable, but cannot prove image identity.
export interface TopicImageReceipt { label: string; digest?: string }
export interface TopicWebSource { url: string; title: string; content?: string }
export interface TopicWebEvidence { mode: "native" | "tavily"; query: string; sources: TopicWebSource[]; warning: string }
export interface TopicCoverage {
	id: string;
	title: string;
	supplement?: "知识笔记" | "中文译文";
	status: "included" | "miss" | "failed" | "limit";
	numbers: number[];
	/** These local-only passages never receive a model citation number. */
	comparison?: {
		checks: Partial<Record<ComparisonRow, "scanned" | "limit" | "failed">>;
		local: TopicCitation[];
	};
}
export interface TopicScan {
	/** Scan attempts, including the library and ranking passes when reported. */
	files: number;
	libraryReads?: number;
	rankingReads?: number;
	pdfReads: number;
	pdfBytes: number;
	excludedExcerpts?: { changed: number; unverified: number };
}
export function excerptWarning(scan?: TopicScan): string {
	const counts = scan?.excludedExcerpts;
	if (!counts) return "";
	const reason = [counts.changed && "原文已变化 " + counts.changed + " 条", counts.unverified && "无法核验 " + counts.unverified + " 条"].filter(Boolean);
	return reason.length ? "本轮已跳过历史摘录（" + reason.join("，") + "），原记录已保留。" : "";
}
/** Half-open UTF-16 offsets into the saved citation. Synthetic ellipses are never evidence. */
export interface TopicSentRange { start: number; end: number; titleEnd: number; sectionEnd: number }
export interface TopicEvidence {
	materials: TopicMaterials;
	citations: TopicCitation[];
	/** In citation number order. Absent on older requests. */
	sent?: TopicSentRange[];
	coverage?: TopicCoverage[];
	scan?: TopicScan;
	images?: TopicImageReceipt[];
	web?: TopicWebEvidence;
}
export const paperRefs = (p: LibraryPaper): string[] => p.objects.filter(o => ["record","source","note"].includes(o.kind)).map(o => o.kind + ":" + o.id);
export function parseTopicFileRef(id: string): string | undefined {
	if (!id.startsWith("file:") || id.length > 800) return;
	const path = id.slice(5);
	if (!/\.(?:md|pdf|xml)$/i.test(path) || /\.(?:annotations|批注)\.md$/i.test(path) || /[\\:\x00-\x1f\x7f]/.test(path)
		|| path.split("/").some(part => !part || part.startsWith(".") || /[. ]$/.test(part))) return;
	return path;
}
export function isSafeTopicFileRef(id: string): boolean { return parseTopicFileRef(id) !== undefined; }

export function parseMaterials(raw: unknown): TopicMaterials {
	const v = raw as TopicMaterials;
	if (!v || !Object.prototype.hasOwnProperty.call(scopeNames, v.mode) || !Array.isArray(v.papers) || v.papers.length > 100 || !v.papers.every(id => typeof id === "string" && id.length <= 800 && (/^(source|record|note):./.test(id) || isSafeTopicFileRef(id)))) throw new Error("资料范围无效");
	return { mode: v.mode, papers: [...new Set(v.papers)] };
}
function validateCitations(citations: TopicCitation[]): void {
	for (const c of citations) {
		if (c?.section !== undefined && (typeof c.section !== "string" || c.section.length > 500)) throw new Error("引用章节无效");
		if (!c || !["论文原文","中文译文","原句摘录","个人批注","知识笔记","仅书目"].includes(c.kind) || typeof c.title !== "string" || c.title.length > 500 || typeof c.source !== "string" || c.source.length > 900 || !Number.isSafeInteger(c.at) || c.at < 0 || !/^[a-f0-9]{64}$/.test(c.digest) || typeof c.text !== "string" || c.text.length > 1200 || (c.page !== undefined && (!Number.isSafeInteger(c.page) || c.page < 1))) throw new Error("引用片段无效");
	}
}
export function parseEvidence(raw: unknown): TopicEvidence {
	const v = raw as TopicEvidence, materials = parseMaterials(v?.materials);
	if (!Array.isArray(v.citations) || v.citations.length > TOPIC_CITATION_LIMIT) throw new Error("来源数量无效");
	validateCitations(v.citations);
	if (v.sent !== undefined) {
		if (!Array.isArray(v.sent) || v.sent.length !== v.citations.length) throw new Error("片段发送范围数量无效");
		for (const [i, range] of v.sent.entries()) {
			const c = v.citations[i];
			if (!range || ![range.start, range.end, range.titleEnd, range.sectionEnd].every(n => Number.isSafeInteger(n) && n >= 0)
				|| range.start > range.end || (c.text.length > 0 && range.start === range.end) || range.end > c.text.length || range.titleEnd > c.title.length
				|| range.sectionEnd > (c.section?.length ?? 0)) throw new Error("片段发送范围无效");
		}
	}
	let images: TopicImageReceipt[] | undefined;
	if (v.images !== undefined) {
		if (!Array.isArray(v.images) || v.images.length > 4) throw new Error("附图回执数量无效");
		images = v.images.map(item => {
			if (!item || typeof item !== "object" || typeof item.label !== "string" || !item.label.trim() || item.label.length > 200 || /[\x00-\x1f\x7f]/.test(item.label)) throw new Error("附图回执无效");
			if (item.digest !== undefined && (typeof item.digest !== "string" || !/^[a-f0-9]{64}$/.test(item.digest))) throw new Error("附图摘要无效");
			return { label: item.label.trim(), ...(item.digest ? { digest: item.digest } : {}) };
		});
	}
	if (v.coverage !== undefined) {
		if (materials.mode !== "selected" || !Array.isArray(v.coverage) || v.coverage.length !== materials.papers.length) throw new Error("逐篇覆盖记录无效");
		for (const [i, entry] of v.coverage.entries()) {
			if (!entry || entry.id !== materials.papers[i] || typeof entry.title !== "string" || entry.title.length > 500
				|| (entry.supplement !== undefined && entry.supplement !== "知识笔记" && entry.supplement !== "中文译文")
				|| !["included","miss","failed","limit"].includes(entry.status) || !Array.isArray(entry.numbers)
				|| entry.numbers.length > v.citations.length || Boolean(entry.numbers.length) !== (entry.status === "included")
				|| entry.numbers.some(n => !Number.isInteger(n) || n < 1 || n > v.citations.length)) throw new Error("逐篇覆盖记录无效");
			if (entry.comparison !== undefined) {
				const { checks, local } = entry.comparison ?? {};
				if (!checks || typeof checks !== "object" || Array.isArray(checks) || Object.entries(checks).some(([name, state]) =>
					!comparisonRows.includes(name as ComparisonRow) || !["scanned", "limit", "failed"].includes(state)) ||
					!Array.isArray(local) || local.length > comparisonRows.length || local.some(c => c?.kind !== "论文原文" ||
						(entry.id.startsWith("file:") && c.source !== parseTopicFileRef(entry.id)))) throw new Error("逐篇比较记录无效");
				validateCitations(local);
			}
		}
	}
	const { libraryReads = 0, rankingReads = 0 } = v.scan ?? {};
	if (v.scan !== undefined && (!v.scan || ![v.scan.files, v.scan.pdfReads, v.scan.pdfBytes, libraryReads, rankingReads].every(n => Number.isSafeInteger(n) && n >= 0)
		|| v.scan.pdfReads + libraryReads + rankingReads > v.scan.files)) throw new Error("检索统计无效");
	const excluded = v.scan?.excludedExcerpts;
	if (excluded !== undefined && (!excluded || ![excluded.changed, excluded.unverified].every(n => Number.isSafeInteger(n) && n >= 0))) throw new Error("摘录统计无效");
	return { materials, citations: v.citations, ...(v.sent ? { sent: v.sent } : {}), ...(v.coverage ? { coverage: v.coverage } : {}),
		...(v.scan ? { scan: { files: v.scan.files, pdfReads: v.scan.pdfReads, pdfBytes: v.scan.pdfBytes,
			...(libraryReads ? { libraryReads } : {}), ...(rankingReads ? { rankingReads } : {}),
			...(excluded ? { excludedExcerpts: { changed: excluded.changed, unverified: excluded.unverified } } : {}) } } : {}),
		...(images !== undefined ? { images } : {}), ...(v.web !== undefined ? { web: parseTopicWeb(v.web) } : {}) };
}

export function parseTopicWeb(raw: unknown): TopicWebEvidence {
	const w = raw as TopicWebEvidence;
	if (!w || typeof w !== "object" || !["native", "tavily"].includes(w.mode) || typeof w.query !== "string" || w.query.length > 500 || typeof w.warning !== "string" || w.warning.length > 500 || !Array.isArray(w.sources) || w.sources.length > 5) throw new Error("联网回执无效");
	const sources: TopicWebSource[] = w.sources.map(s => {
		if (!s || typeof s !== "object" || typeof s.url !== "string" || !/^https?:\/\//i.test(s.url) || s.url.length > 3000 || typeof s.title !== "string" || s.title.length > 500 || (s.content !== undefined && (typeof s.content !== "string" || s.content.length > 1500))) throw new Error("联网来源条目无效");
		return { url: s.url, title: s.title, ...(s.content !== undefined ? { content: s.content } : {}) };
	});
	return { mode: w.mode, query: w.query, sources, warning: w.warning };
}

export function continuationIssue(saved: TopicEvidence | undefined, scope: TopicMaterials | undefined, imageCount: number, requestWeb?: boolean): string {
	if (!saved) return "缺少这份草稿的资料记录，请重新生成。";
	const original = saved.materials;
	if (scope && (scope.mode !== original.mode || (scope.mode === "selected"
		&& (scope.papers.length !== original.papers.length || !original.papers.every(id => scope.papers.includes(id)))))) {
		return "资料范围已变化。请恢复这份草稿的资料范围以继续，或按当前范围重新生成。";
	}
	if (saved.web?.mode === "native") return "供应商原生联网没有可复用的网页快照，请重新生成。";
	if (saved.images?.some(img => !img.digest)) return "旧记录缺少附图校验信息，请重新附图并重新生成。";
	if (imageCount !== (saved.images?.length ?? 0)) {
		return saved.images?.length ? "继续生成需要按原顺序附图（" + saved.images.map(img => img.label).join("、") + "）。也可按当前设置重新生成。" : "这份草稿没有附图。请移除附图后继续，或重新生成。";
	}
	if (requestWeb !== undefined && requestWeb !== Boolean(saved.web)) return "联网选项已变化。请恢复这份草稿的联网选项以继续，或重新生成。";
	return "";
}

// The coverage order belongs to this turn. Titles and citation order are not document identities.
export function citationDocument(evidence: TopicEvidence | undefined, number: number): number | undefined {
	const rows = evidence?.coverage;
	if (!rows || rows.length < 2) return;
	const index = rows.findIndex(row => row.numbers.includes(number));
	if (index >= 0) return index + 1;
}

export function citationOrigin(evidence: TopicEvidence | undefined, number: number): string {
	const document = citationDocument(evidence, number);
	const cite = evidence?.citations[number - 1];
	if (!document || !cite) return "";
	return "资料 " + document + (cite.kind === "论文原文" ? " · 版本 " + cite.digest.slice(0, 12) + " · 偏移 " + cite.at : "");
}

export function sentRangeLabel(cite: TopicCitation, range?: TopicSentRange): string {
	if (!range) return "旧记录未保存发送范围，无法确认";
	const clipped = range.start || range.end < cite.text.length;
	return [clipped && "正文仅发送第 " + (range.start + 1) + "–" + range.end + " 位（共 " + cite.text.length + " 位）",
		range.titleEnd < cite.title.length && "标题仅发送前 " + range.titleEnd + " 位",
		range.sectionEnd < (cite.section?.length || 0) && "章节仅发送前 " + range.sectionEnd + " 位"].filter(Boolean).join(" · ");
}

export function retrievalSummary(evidence?: TopicEvidence) {
	if (!evidence || evidence.materials.mode === "free") return;
	const { materials, citations } = evidence;
	const counts = new Map<string, number>();
	for (const c of citations) counts.set(c.kind, (counts.get(c.kind) || 0) + 1);
	return {
		scope: scopeNames[materials.mode], count: citations.length,
		distribution: [...counts].map(([kind, count]) => kind + " " + count).join(" · "),
		fallback: counts.size === 1 && counts.has("仅书目") ? "库内仅命中书目信息，不能据此判断论文的方法或结果。"
			: citations.length ? "" : evidence.web || evidence.images?.length ? "库内未检出直接证据，请分别核对本轮的其他资料。" : "库内未检出直接证据 · 以下为一般知识回答",
	};
}
