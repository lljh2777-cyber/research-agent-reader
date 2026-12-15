import type { LibraryPaper } from "../library/types";
export const scopeNames = { free: "自由讨论", selected: "选定文献", vault: "整个知识库" } as const;
export interface TopicMaterials { mode: keyof typeof scopeNames; papers: string[] }
export interface TopicCitation { kind: "论文原文" | "中文译文" | "原句摘录" | "个人批注" | "知识笔记" | "仅书目"; title: string; source: string; at: number; digest: string; text: string; page?: number; section?: string }
export const TOPIC_CITATION_LIMIT = 16;
export interface TopicEvidence { materials: TopicMaterials; citations: TopicCitation[] }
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
export function parseEvidence(raw: unknown): TopicEvidence {
	const v = raw as TopicEvidence, materials = parseMaterials(v?.materials);
	if (!Array.isArray(v.citations) || v.citations.length > TOPIC_CITATION_LIMIT) throw new Error("来源数量无效");
	for (const c of v.citations) {
		if (c?.section !== undefined && (typeof c.section !== "string" || c.section.length > 500)) throw new Error("引用章节无效");
		if (!c || !["论文原文","中文译文","原句摘录","个人批注","知识笔记","仅书目"].includes(c.kind) || typeof c.title !== "string" || c.title.length > 500 || typeof c.source !== "string" || c.source.length > 900 || !Number.isSafeInteger(c.at) || c.at < 0 || !/^[a-f0-9]{64}$/.test(c.digest) || typeof c.text !== "string" || c.text.length > 1200 || (c.page !== undefined && (!Number.isSafeInteger(c.page) || c.page < 1))) throw new Error("引用片段无效");
	}
	return { materials, citations: v.citations };
}

export function retrievalSummary(evidence?: TopicEvidence) {
	if (!evidence || evidence.materials.mode === "free") return;
	const { materials, citations } = evidence;
	const counts = new Map<string, number>();
	for (const c of citations) counts.set(c.kind, (counts.get(c.kind) || 0) + 1);
	return {
		scope: scopeNames[materials.mode], count: citations.length,
		distribution: [...counts].map(([kind, count]) => kind + " " + count).join(" · "),
		fallback: citations.length ? "" : "库内未检出直接证据 · 以下为一般知识回答",
	};
}
