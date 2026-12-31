import { folderChain } from "../runtime/library-directories";
import { randomUUID } from "node:crypto";
import { learningAncestors } from "../learning/graph";
import { safeLearningMarkdown } from "../learning/presentation";
import { citationUsage, coverageLabel, topicAnswerMarkdown, topicAnswerWeb } from "./teaching";
import { citationOrigin, retrievalSummary, excerptWarning, scopeNames, sentRangeLabel } from "./materials";
import { comparisonColumns, comparisonSummary } from "./comparison";
import type { SourceStorage } from "../sources/storage";
import { topicDigest } from "./contracts";
import { assessmentPassage, assessmentQuestion, isAssessment, isFeedback, UNDERSTANDING_LABELS, type TopicStudy, type TopicStudyNode } from "./study";
import type { TopicStudyService } from "./study-service";
export { TOPIC_EXPORT_ROOT } from "./export-path";

export type TopicExportScope = "node" | "branch" | "session";
export interface TopicExportReview { topicId: string; route: string; head: string; scope: TopicExportScope; nodeId: string; text: string; digest: string; path: string; existing: "none" | "same" | "changed"; count: number; omitted: number; }
const line = (text: string): string => safeLearningMarkdown(text).trim().replace(/\s+/g, " ");
export function topicExportNodes(study: TopicStudy, scope: TopicExportScope, nodeId: string): { nodes: TopicStudyNode[]; omitted: number } {
	if (!["node", "branch", "session"].includes(scope)) throw new Error("导出范围无效");
	const selected = study.nodes.find(n => n.id === nodeId);
	if (scope !== "session" && !selected) throw new Error("请先选择导出节点");
	const candidates = study.nodes.filter(n => scope === "session" || scope === "node" && n.id === nodeId || scope === "branch" && n.branchId === selected!.branchId);
	const nodes = candidates.filter(n => n.status === "done"); if (!nodes.length) throw new Error("所选范围没有已返回的讲解");
	return { nodes, omitted: candidates.length - nodes.length };
}
export function topicExportContent(study: TopicStudy, scope: TopicExportScope, nodeId: string): { text: string; count: number; omitted: number } {
	const { nodes, omitted } = topicExportNodes(study, scope, nodeId), body = ["# " + line(study.session.intent.topic) + " · 主题学习记录", "",
		"本文保存主题问答、各轮资料范围与用户自评。", "",
		"学习目标：" + line(study.session.intent.goal), "", "已有基础：" + line(study.session.intent.background || "未填写"), "",
		`本次范围：${scope === "node" ? "选中节点" : scope === "branch" ? "当前主线／支线（不含其他分支）" : "完整学习记录"}；包含 ${nodes.length} 条已返回讲解，跳过 ${omitted} 条未完成节点。未发送的问题不在导出范围内。`, "",
		"## 固定学习路线", "", ...study.session.plan!.modules.map((m, i) => `${i + 1}. ${line(m.title)}：${line(m.objective)}`), ""];
	const detailed = nodes.some(n => n.attempts.some(a => a.evidence || a.promptVersion !== "topic-teaching-v1"));
	const sources = new Set<string>();
	for (const n of nodes) {
		const trail = learningAncestors(study.nodes, n.id).map(parent => {
			if (!parent.branchId) return `主线第 ${study.graph.mainIds.indexOf(parent.id) + 1} 单元`;
			const index = study.graph.branches.findIndex(b => b.id === parent.branchId); return `支线 ${index + 1} 第 ${study.graph.branches[index].nodeIds.indexOf(parent.id) + 1} 轮`;
		}).join(" → "), mark = n.understanding;
		const parent = study.nodes.find(p => p.id === n.parentId);
		const quiz = isAssessment(n), feedback = parent && isFeedback(n, parent);
		body.push("## " + line(n.title), "", "学习位置：" + trail, "",
			...(feedback ? ["自测题：" + line(assessmentQuestion(parent)), "", "我的作答：" + line(n.question)] :
				[quiz ? "出题选段：" + line(assessmentPassage(n)) : "本轮问题：" + line(n.question)]), "",
			"用户理解标记：" + UNDERSTANDING_LABELS[mark?.state || "unmarked"] + (mark ? "（用户手动标记，" + mark.date + "）" : ""), "",
			feedback ? "### AI 反馈" : quiz ? "### AI 自测题" : "### 讲解", "", topicAnswerMarkdown(n).trim(), "");
		const evidence = n.attempts.slice(-1)[0]?.evidence;
		if (detailed) {
			const citations = evidence?.citations || [], usage = citationUsage(n.content, citations.length);
			const web = topicAnswerWeb(study, n), materials = evidence?.materials;
			if (citations.length) sources.add("local-materials");
			if (web) sources.add(web.mode === "native" ? "native-search" : "tavily");
			if (evidence?.images?.length) sources.add("images");
			if (!citations.length && !web?.sources.length && !evidence?.images?.length) sources.add("model-knowledge");
			body.push("### 资料与引用", "", "资料范围 · " + (materials ? scopeNames[materials.mode] : "旧记录未保存范围"),
				"检索片段 " + citations.length + " 条 · " + usage.summary, "", "AI 生成，结论及来源未经独立核验。", "");
			const warning = excerptWarning(evidence?.scan);
			if (warning) body.push(warning, "");
			const fallback = retrievalSummary(evidence)?.fallback;
			if (fallback) body.push(fallback, "");
			if (evidence?.coverage) for (const [index, row] of evidence.coverage.entries()) {
				const label = evidence.coverage.length > 1 && "资料 " + (index + 1);
				body.push("- " + [label, line(row.title), row.supplement, coverageLabel(row, usage.used, true)].filter(Boolean).join(" · "));
			}
			else if (materials?.mode === "selected") for (const id of materials.papers) body.push("- " + line(id));
			if (evidence?.coverage?.some(r => r.comparison && !r.supplement)) {
				const columns = comparisonColumns(evidence);
				body.push("", comparisonSummary(columns), "");
				for (const column of columns) for (const [name, entries] of column.cells) {
					for (const entry of entries) if (entry.number && entry.delivery === "local") {
						body.push("- [" + entry.number + "] " + line(column.paper.title) + " · " + name + "依据未完整发送，仅本地完整可见");
					}
				}
				for (const row of evidence.coverage) for (const cite of row.comparison?.local || []) {
					body.push("- 仅本地补查（未发送） · " + [row.title, cite.source, cite.section, cite.page && "第 " + cite.page + " 页", "偏移 " + cite.at].filter(Boolean).map(s => line(String(s))).join(" · "));
				}
			}
			for (const [i,c] of citations.entries()) body.push(["- [" + (i+1) + "] " + c.kind, line(c.title), citationOrigin(evidence, i + 1),
				c.page && "第 " + c.page + " 页", usage.used.has(i+1) ? "已引用" : "未引用", sentRangeLabel(c, evidence?.sent?.[i])].filter(Boolean).join(" · "));
			for (const image of evidence?.images || []) body.push("- 附图 · " + line(image.label));
			if (web) {
				body.push("", web.mode === "native" ? "已请求原生联网，以下链接来自回答。" : "以下网页由 Tavily 返回。", line(web.warning));
				for (const [i,s] of web.sources.entries()) body.push("- [网络 W" + (i+1) + "] " + line(s.title) + " · " + line(s.url));
			}
		}
		body.push("", "### 请求与用量记录", "");
		for (const attempt of n.attempts) {
			const u = attempt.result?.usage;
			const status = attempt.result ? { done: "已返回", failed: "失败", cancelled: "已取消" }[attempt.result.status] : "未完成";
			// Preserve the exact legacy export bytes; new attempts identify their teaching revision.
			body.push(`- ${line(attempt.provider)} / ${line(attempt.model)}；${attempt.date}；${status}；${attempt.promptVersion === "topic-teaching-v1" ? "" : "教学规则 " + attempt.promptVersion + "；"}输入 ${u?.input ?? "未报告"}，输出 ${u?.output ?? "未报告"}，缓存输入 ${u?.cachedInput ?? "未报告"} token；祖先 ${attempt.contextIds.length} 轮，省略 ${attempt.omitted} 轮。`);
		}
		body.push("", "未报告不等于零消耗；失败与取消尝试仍保留在学习历史中。", "");
	}
	const fields = { title: study.session.intent.topic + " · 主题学习记录", type: "topic-learning-record",
		...(detailed ? { topic_export_version: 2, topic_source_types: [...sources] } : {}),
		knowledge_source: sources.size > 1 ? "mixed" : [...sources][0] || "model-knowledge", verification_status: "unverified", topic_session: study.session.id,
		topic_route_digest: study.routeDigest, topic_history_head: study.head, topic_export_scope: scope,
		topic_export_nodes: nodes.map(n => ({ id: n.id, parent: n.parentId, branch: n.branchId, answer: n.attempts.slice(-1)[0]!.requestId, understanding: n.understanding || null })) };
	const text = ["---", ...Object.entries(fields).map(([k, v]) => k + ": " + JSON.stringify(v)), "---", "", body.join("\n")].join("\n");
	if (Buffer.byteLength(text) > 16 * 1024 * 1024) throw new Error("学习记录导出超过 16 MiB，请缩小范围");
	return { text, count: nodes.length, omitted };
}
/** Create-only exports. Re-check the exact history shown by the preview before saving. */
export class TopicStudyExports {
	constructor(readonly service: TopicStudyService, readonly storage: SourceStorage, private readonly notes: string | (() => string) = "wiki") {}
	private get root(): string { return (typeof this.notes === "function" ? this.notes() : this.notes) + "/qa/topic-learning"; }
	async review(topicId: string, route: string, head: string, scope: TopicExportScope, nodeId: string): Promise<TopicExportReview> {
		const s = await this.service.get(topicId, route, head), { text, count, omitted } = topicExportContent(s, scope, nodeId), digest = topicDigest(text);
		const path = `${this.root}/${topicId}/${digest}.md`, existing = await this.storage.read(path, 16 * 1024 * 1024);
		return { topicId, route, head, scope, nodeId, text, digest, path, existing: existing ? Buffer.from(existing).equals(Buffer.from(text)) ? "same" : "changed" : "none", count, omitted };
	}
	async save(review: TopicExportReview, copy = false, signal?: AbortSignal): Promise<{ path: string; reused: boolean }> {
		signal?.throwIfAborted();
		const current = await this.review(review.topicId, review.route, review.head, review.scope, review.nodeId);
		if (current.digest !== review.digest || current.text !== review.text || current.path !== review.path) throw new Error("导出预览已变化，请重新预览");
		const checkRoot = () => {
			if (current.path !== `${this.root}/${current.topicId}/${current.digest}.md`) throw new Error("笔记目录已切换，请重新预览");
		};
		checkRoot();
		if (!copy && current.existing === "changed") throw new Error("已有导出已被编辑或未完整保存；原文件保留，可明确另存副本");
		if (!copy && current.existing === "same") return { path: current.path, reused: true };
		for (const directory of folderChain(`${this.root}/${current.topicId}`)) { signal?.throwIfAborted(); checkRoot(); await this.storage.mkdir(directory); }
		const target = copy ? current.path.replace(/\.md$/, "-" + randomUUID() + ".md") : current.path;
		await this.service.get(current.topicId, current.route, current.head); signal?.throwIfAborted(); checkRoot();
		try { await this.storage.create(target, Buffer.from(current.text)); }
		catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST" || copy) throw e; }
		const written = await this.storage.read(target, 16 * 1024 * 1024);
		if (!written || !Buffer.from(written).equals(Buffer.from(current.text))) throw new Error("导出写入后无法核验；已保留文件，请重新预览并检查");
		return { path: target, reused: false };
	}
}
