import type { TopicCitation, TopicCoverage, TopicEvidence } from "./materials";

// Use the source's own section or wording. A match is a passage to inspect, never a generated finding.
const dimensions = [
	{ name: "研究问题", topic: /研究问题|目的|目标|假设|\b(?:questions?|aims?|objectives?|hypothes[ie]s)\b/i,
		cue: /研究问题|研究目的|目的[：:]|研究目标|旨在|本研究探讨|我们假设|\b(?:research questions?|objectives?|aim(?:s|ed)? to|we (?:investigated|examined|hypothesized)|purpose of (?:this|the) study)\b/i },
	{ name: "样本", topic: /样本|受试者|参与者|研究对象|数据集|\b(?:samples?|participants?|patients?|cohort|datasets?|subjects?)\b/i,
		cue: /样本|受试者|参与者|研究对象|数据集|纳入.{0,10}\d+|\b(?:participants?|patients?|subjects?|cohort|datasets?|sample size|[0-9]+ samples?|n\s*=\s*\d+)\b/i },
	{ name: "方法", topic: /方法|设计|方案|实验流程|\b(?:methods?|methodology|design|protocol|approach)\b/i,
		cue: /研究方法|实验设计|我们采用|本研究采用|方法[：:]|\b(?:methods?|methodology|study design|we (?:used|applied|conducted|developed|propose[d]?))\b/i },
	{ name: "结果", topic: /结果|发现|结论|\b(?:results?|findings?|conclusions?)\b/i,
		cue: /结果[：:]|结果.{0,5}(?:显示|表明)|我们发现|结论[：:]|\b(?:results?|findings?|conclusions?|we (?:found|observed|showed))\b/i },
	{ name: "局限", topic: /局限|不足|限制|\b(?:limitations?|weaknesses|drawbacks?)\b/i,
		cue: /局限|不足之处|限制因素|\b(?:limitations?|weaknesses|drawbacks?|limited by|cannot rule out)\b/i },
] as const;

export const comparisonRows = dimensions.map(d => d.name);
export type ComparisonRow = typeof comparisonRows[number];

/** Broaden retrieval for explicit comparisons, including the last paper in a batch. */
export function requestedRows(question: string): ComparisonRow[] {
	const first = question.split("\n", 1)[0];
	if (!/比较|对比|异同|分歧|\b(?:compar(?:e|ing|ison)|contrast|differences?)\b/i.test(first)) return [];
	const named = dimensions.filter(d => d.topic.test(first)).map(d => d.name);
	return named.length ? named : comparisonRows;
}

export function matchingPassages(cite: TopicCitation) {
	if (cite.kind !== "论文原文" || !cite.text.trim()) return [];
	const heading = cite.section?.split(" / ").pop() || "";
	const sentences = cite.text.split(/(?<=[。！？])|(?<=[.!?])\s+|\r?\n/).map(s => s.trim()).filter(Boolean);
	return dimensions.flatMap(({ name, topic, cue }) => {
		const match = sentences.find(s => cue.test(s)) || (topic.test(heading) ? sentences.find(s => !/^https?:\/\/\S+$/.test(s)) : "");
		return match ? [{ name, quote: match }] : [];
	});
}

export interface ComparisonRound { label: string; evidence: TopicEvidence; used: Set<number> }
interface ComparisonEntry { label: string; number?: number; cited: boolean; cite: TopicCitation; quote: string }
export interface ComparisonColumn {
	paper: TopicCoverage;
	records: { label: string; paper: TopicCoverage; used: Set<number> }[];
	versions: Map<string, string>;
	versionConflict?: boolean;
	cells: Map<ComparisonRow, ComparisonEntry[]>;
}

/** Only combine explicitly selected snapshots. The same [1] can mean a different source on each turn. */
export function mergeComparisons(rounds: ComparisonRound[]): ComparisonColumn[] {
	const groups = new Map<string, ComparisonColumn[]>();
	for (const { label, evidence, used } of rounds) {
		if (evidence.materials.mode !== "selected") continue;
		for (const paper of evidence.coverage ?? []) {
			const sources: { cite: TopicCitation; number?: number }[] = [...new Set(paper.numbers)]
				.map(number => ({ number, cite: evidence.citations[number - 1] }));
			for (const cite of paper.comparison?.local ?? []) sources.push({ cite });
			const originals = sources.filter(entry => entry.cite.kind === "论文原文");
			const versions = groups.get(paper.id) ?? [];
			let column = versions.find(c => originals.every(({ cite }) =>
				!c.versions.has(cite.source) || c.versions.get(cite.source) === cite.digest));
			if (!column) {
				column = { paper, records: [], versions: new Map(), cells: new Map() };
				versions.push(column);
				if (versions.length > 1) for (const c of versions) c.versionConflict = true;
				groups.set(paper.id, versions);
			}
			column.records.push({ label, paper, used });
			for (const { cite, number } of originals) {
				column.versions.set(cite.source, cite.digest);
				for (const { name, quote } of matchingPassages(cite)) {
					const entries = column.cells.get(name) ?? [];
					entries.push({ label, number, cited: number !== undefined && used.has(number), cite, quote });
					column.cells.set(name, entries);
				}
			}
		}
	}
	return [...groups.values()].flat();
}

export function comparisonColumns(evidence: TopicEvidence): ComparisonColumn[] {
	return mergeComparisons([{ label: "本轮", evidence, used: new Set() }]);
}

export function comparisonStats(columns: ComparisonColumn[]) {
	let covered = 0, sent = 0, filled = 0;
	for (const { records, cells } of columns) {
		if (records.some(r => r.paper.numbers.length)) covered++;
		filled += cells.size;
		for (const entries of cells.values()) if (entries.some(e => e.number !== undefined)) sent++;
	}
	return { papers: columns.length, covered, total: columns.length * comparisonRows.length, sent, filled };
}
export function comparisonSummary(columns: ComparisonColumn[]): string {
	const { papers, covered, total, sent, filled } = comparisonStats(columns);
	if (!papers) return "无逐篇覆盖记录";
	const ratio = (n: number, d: number) => n + "/" + d + "（" + Math.round(n * 100 / d) + "%）";
	return "片段覆盖文献 " + ratio(covered, papers) + " · 发给模型的原文覆盖 " + ratio(sent, total) + " 格 · 含本地补查 " + ratio(filled, total) + " 格";
}
export function comparisonGap(column: ComparisonColumn, row: ComparisonRow): string {
	if (column.cells.has(row)) return "";
	const checks = column.records.map(r => r.paper.comparison?.checks[row]);
	if (checks.includes("limit")) return "超出本地补查上限";
	if (checks.includes("scanned")) return "原文未找到匹配片段";
	if (checks.includes("failed") || column.records.some(r => r.paper.status === "failed")) return "原文读取失败";
	if (column.records.some(r => r.paper.status === "limit")) return "超出本轮上限";
	return "未检索此项或无检索记录";
}
