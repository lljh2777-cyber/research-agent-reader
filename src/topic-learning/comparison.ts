import type { TopicCitation, TopicEvidence } from "./materials";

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

/** Only broaden retrieval for explicit multi-paper comparisons, using the current question. */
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

export function comparisonColumns(evidence: TopicEvidence) {
	if (evidence.materials.mode !== "selected" || !evidence.coverage || evidence.coverage.length < 2) return [];
	return evidence.coverage.map(paper => {
		const cells = new Map<ComparisonRow, { number: number; cite: TopicCitation; quote: string }[]>();
		for (const number of new Set(paper.numbers)) {
			const cite = evidence.citations[number - 1];
			for (const { name, quote } of matchingPassages(cite)) {
				const entries = cells.get(name) || [];
				entries.push({ number, cite, quote });
				cells.set(name, entries);
			}
		}
		return { paper, cells };
	});
}
