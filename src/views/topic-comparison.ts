import { comparisonGap, comparisonRows, comparisonSummary, mergeComparisons, type ComparisonRound } from "../topic-learning/comparison";
import { TOPIC_CITATION_LIMIT, type TopicCitation, type TopicEvidence } from "../topic-learning/materials";
import type { TopicStudyNode } from "../topic-learning/study";
import { citationUsage, coverageLabel } from "../topic-learning/teaching";
import { renderTopicCitation } from "./topic-citation";

/** Selection is local to this table. No round is silently inherited or added to a model request. */
export function renderTopicComparison(root: HTMLElement, nodes: TopicStudyNode[], node: TopicStudyNode, evidence: TopicEvidence,
	used: Set<number>, open: (cite: TopicCitation) => void, prepare: ((ids: string[], question: string) => void) | undefined, busy: boolean): void {
	const box = root.createEl("details", { cls: "rar-paper-comparison" });
	const summary = box.createEl("summary");
	box.createEl("p", { cls: "rar-study-muted", text: "按原文章节和中英文关键词匹配，可能遗漏或归类有误。仅本地补查的片段未发送给模型。展开格子可查看原文与出处。" });
	const current: ComparisonRound = { label: "本轮", evidence, used };
	const selected = new Map<string, ComparisonRound>();
	const previous = nodes.flatMap((other, i) => {
		const saved = other.attempts[other.attempts.length - 1]?.evidence;
		return other.id !== node.id && other.status === "done" && saved?.coverage?.length
			? [{ other, saved, label: "问答 " + (i + 1) }] : [];
	});
	if (previous.length) {
		const picker = box.createEl("details", { cls: "rar-comparison-rounds" });
		picker.createEl("summary", { text: "汇总同一路线的其他问答" });
		picker.createEl("p", { text: "勾选要一起核对的问答。只合并表格，编号仍对应各自的回答。", cls: "rar-study-muted" });
		for (const { other, saved, label } of previous) {
			const row = picker.createEl("label"), check = row.createEl("input", { attr: { type: "checkbox", "data-study-action": "compare-round" } });
			row.createSpan({ text: label + " · " + other.title + " · " + saved.coverage!.length + " 篇" });
			check.onchange = () => {
				if (check.checked) selected.set(other.id, { label, evidence: saved, used: citationUsage(other.content, saved.citations.length).used });
				else selected.delete(other.id);
				draw();
			};
		}
	}
	const result = box.createDiv();
	function draw() {
		const columns = mergeComparisons([current, ...selected.values()]);
		summary.setText((selected.size ? "汇总 " + (selected.size + 1) + " 轮" : "逐篇比较") + " · 核对原文 · " + comparisonSummary(columns));
		result.empty();
		if (columns.some(c => c.versionConflict)) result.createEl("p", {
			cls: "rar-study-fallback", text: "同一文件在不同问答中的内容有变化，已按版本分列，覆盖统计也分开计算。",
		});
		const scroll = result.createDiv({ cls: "rar-comparison-scroll", attr: { tabindex: "0", role: "region", "aria-label": "横向滚动查看各篇论文" } });
		const table = scroll.createEl("table", { attr: { "aria-label": "逐篇比较原文证据" } });
		const head = table.createEl("thead").createEl("tr"), body = table.createEl("tbody");
		head.createEl("th", { text: "核对项", attr: { scope: "col" } });
		for (const [index, column] of columns.entries()) {
			const { paper, records } = column;
			const col = head.createEl("th", { attr: { scope: "col", title: paper.title + " · " + paper.id } });
			col.createEl("strong", { text: (index + 1) + ". " + paper.title });
			if (column.versionConflict) col.createEl("span", { text: "不同版本", cls: "rar-study-fallback" });
			for (const record of records) col.createEl("div", { cls: "rar-study-muted",
				text: record.label + " · " + coverageLabel(record.paper, record.used, true) });
		}
		const batches: { ids: string[]; name: string }[] = [];
		for (const name of comparisonRows) {
			const tr = body.createEl("tr"), row = tr.createEl("th", { attr: { scope: "row" }, text: name });
			const missing = new Set<string>();
			let sent = 0, filled = 0;
			for (const column of columns) {
				const cell = tr.createEl("td"), entries = column.cells.get(name);
				const sentHere = entries?.find(e => e.delivery === "sent");
				if (sentHere) sent++;
				else if (!column.versionConflict && column.records.some(r => r.paper.status !== "failed")) missing.add(column.paper.id);
				if (!entries?.length) { cell.createSpan({ cls: "rar-study-muted", text: comparisonGap(column, name) }); continue; }
				filled++;
				const details = cell.createEl("details"), quote = (sentHere || entries[0]).quote;
				const status = sentHere ? "" : entries.some(e => e.delivery === "unknown") ? " · 发送范围无法确认"
					: entries.some(e => e.number) ? " · 仅本地完整可见" : " · 仅本地补查";
				details.createEl("summary", { text: (quote.length > 100 ? quote.slice(0, 100) + "…" : quote) + " · " + entries.length + " 条" + status });
				for (const { label, number, cite, cited, delivery, range } of entries) {
					const ref = number ? "[" + number + "]" : "仅本地补查";
					const page = cite.page && "第 " + cite.page + " 页";
					details.createEl("p", { cls: "rar-study-muted", text: [label, ref, cite.section, page,
						number ? cited ? "正文已引用" : "正文未引用" : "未发送",
						number && delivery === "local" && "本项依据未完整发送", cite.source].filter(Boolean).join(" · ") });
					if (number) renderTopicCitation(details, cite, range);
					else details.createEl("blockquote", { text: cite.text });
					const button = details.createEl("button", { text: "打开原文 " + label + " " + ref, attr: { type: "button", "data-study-action": "compare-source" } });
					button.onclick = () => open(cite);
				}
			}
			row.createEl("div", { cls: "rar-study-muted", text: "已发 " + sent + "/" + columns.length });
			row.createEl("div", { cls: "rar-study-muted", text: "本地 " + filled + "/" + columns.length });
			const ids = [...missing];
			for (let i = 0; i < ids.length; i += TOPIC_CITATION_LIMIT) batches.push({ ids: ids.slice(i, i + TOPIC_CITATION_LIMIT), name });
		}
		if (batches.length && prepare) {
			const batch = result.createEl("details");
			batch.createEl("summary", { text: "按缺失项准备追问" });
			batch.createEl("p", { cls: "rar-study-muted", text: "选择一个批次，只填入问题并切换文献范围。确认发送后会重新检索当前原文，历史回答保持原样。" });
			const actions = batch.createDiv("rar-study-tools");
			for (const [i, { ids, name }] of batches.entries()) {
				const button = actions.createEl("button", { text: (i + 1) + ". 补查" + name + "（" + ids.length + " 篇）",
					attr: { type: "button", "data-study-action": "compare-batch" } });
				button.disabled = busy;
				button.onclick = () => prepare(ids, "逐篇比较" + name + "，请根据所选论文原文核对并标明出处。");
			}
		}
	}
	draw();
}
