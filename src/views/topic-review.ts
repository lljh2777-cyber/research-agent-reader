import { Component, MarkdownRenderer, type App } from "obsidian";
import { assessmentPassage, isAssessment, isFeedback, UNDERSTANDING_LABELS, type TopicStudy, type TopicStudyNode } from "../topic-learning/study";
import { citationUsage, topicAnswerMarkdown, topicAnswerWeb } from "../topic-learning/teaching";
import { comparisonColumns, comparisonSummary } from "../topic-learning/comparison";
import { citationOrigin, excerptWarning } from "../topic-learning/materials";
import { renderTopicCitation } from "./topic-citation";
import type { TopicReviewItem, TopicWorkspaceController } from "../topic-learning/workspace";
import type { TopicStudyHost } from "./topic-study";

type ReviewState = "understood" | "question" | "revisit";

/** The queue holds questions and mark receipts only. Retrieve the answer on explicit reveal. */
export class TopicReviewPanel {
	private current?: TopicReviewItem;
	private revealed?: { study: TopicStudy; node: TopicStudyNode };
	private renderer?: Component;
	private drafts = new Map<string, string>();
	private seen = new Set<string>();
	private limit = 40;
	private filter: "all" | "question" | "revisit" = "all";
	private message = "";
	private closed = false;
	busy = false;
	get hasDraft(): boolean { return this.drafts.size > 0; }
	constructor(private readonly app: App, private readonly root: HTMLElement, private readonly catalog: TopicWorkspaceController,
		private readonly host: Pick<TopicStudyHost, "getTopicStudy" | "openTopicCitation">, private readonly exit: () => void) {}
	dispose(): void {
		this.closed = true; this.renderer?.unload(); this.renderer = undefined;
		this.drafts.clear(); this.revealed = undefined;
	}
	private button(root: HTMLElement, label: string, action: string, run: () => void): HTMLButtonElement {
		const button = root.createEl("button", { text: label, attr: { type: "button", "data-topic-action": "review-" + action } });
		button.disabled = this.busy;
		button.onclick = () => { if (!this.busy && !this.closed) run(); };
		return button;
	}
	private select(item?: TopicReviewItem): void {
		this.current = item; this.revealed = undefined; this.message = "";
		this.root.scrollTop = 0; this.render();
	}
	private async operation(run: () => Promise<void>): Promise<void> {
		if (this.busy || this.closed) return;
		this.busy = true; this.message = ""; this.render();
		try { await run(); }
		catch (error) { this.message = error instanceof Error ? error.message : String(error); }
		finally { this.busy = false; this.render(); }
	}
	private reveal(item: TopicReviewItem): void {
		void this.operation(async () => {
			const study = await this.host.getTopicStudy().get(item.topicId, item.route);
			if (this.closed) return;
			const node = study.nodes.find(n => n.id === item.nodeId);
			if (!node || node.status !== "done" || node.understanding?.commitId !== item.markId) {
				throw new Error("这道题的标记已变化。请返回清单并刷新。");
			}
			this.revealed = { study, node };
		});
	}
	private mark(item: TopicReviewItem, state: ReviewState): void {
		const shown = this.revealed;
		if (!shown || item !== this.current) return;
		void this.operation(async () => {
			const saved = await this.host.getTopicStudy().mark(item.topicId, item.route, shown.study.head, item.nodeId, state);
			if (this.closed) return;
			const study = saved.study!;
			this.catalog.recordActivity(study, saved.commits[saved.commits.length - 1].date);
			const mark = study.nodes.find(n => n.id === item.nodeId)!.understanding!;
			this.seen.add(mark.commitId);
			this.drafts.delete(item.markId);
			this.current = undefined; this.revealed = undefined;
			this.root.scrollTop = 0;
			this.message = "已确认「" + UNDERSTANDING_LABELS[state] + "」" + (state === "understood" ? "，已移出待复习清单。" : "，仍在待复习清单中。");
		});
	}
	render(): void {
		if (this.closed) return;
		this.renderer?.unload(); this.renderer = undefined;
		this.root.empty(); this.root.dataset.topicScreen = "review";
		const page = this.root.createDiv("rar-topic-review"), header = page.createDiv("rar-topic-header");
		header.createEl("h1", { text: this.current ? "回忆与核对" : "待复习 · " + this.catalog.reviewCount + " 题" });
		if (this.current) this.button(header, "返回复习清单", "list", () => this.select());
		else this.button(header, "返回主题首页", "exit", this.exit);
		const status = page.createEl("p", { cls: "rar-topic-status", attr: { role: "status" } });
		status.setText(this.busy ? "正在处理…" : this.message);
		if (this.current) this.renderQuestion(page, this.current);
		else this.renderList(page);
	}
	private renderList(page: HTMLElement): void {
		page.createEl("p", { cls: "rar-topic-muted", text: "在导图中标记「仍有疑问」或「还想再看」后，问题会出现在这里。较早标记的排在前面，本次已核对的排在最后。退出复习后清空本次作答，保留你确认的理解状态。" });
		const actions = page.createDiv("rar-topic-actions");
		for (const state of ["all", "question", "revisit"] as const) {
			const button = this.button(actions, state === "all" ? "全部" : UNDERSTANDING_LABELS[state], "filter-" + state, () => {
				this.filter = state; this.limit = 40; this.render();
			});
			button.setAttribute("aria-pressed", String(this.filter === state));
		}
		this.button(actions, "刷新清单", "refresh", () => {
			void this.operation(async () => { await this.catalog.refresh(); this.message = this.catalog.message; });
		});
		const items = this.catalog.reviewQueue().filter(r => this.filter === "all" || r.state === this.filter);
		items.sort((a, b) => Number(this.seen.has(a.markId)) - Number(this.seen.has(b.markId)));
		const list = page.createDiv("rar-review-list");
		if (!items.length) list.createEl("p", { text: this.catalog.reviewCount ? "此状态下没有待复习题目。" : "当前没有待复习题目。" });
		for (const item of items.slice(0, this.limit)) {
			const row = this.button(list, "", "start", () => this.select(item));
			const progress = this.drafts.has(item.markId) ? " · 作答中" : this.seen.has(item.markId) ? " · 本次已核对" : "";
			const kind = item.interaction === "assessment" ? "自测题" : item.interaction === "feedback" ? "作答反馈" : "";
			row.createSpan({ cls: "rar-topic-muted", text: [UNDERSTANDING_LABELS[item.state], kind, item.topic, new Date(item.date).toLocaleDateString("zh-CN")].filter(Boolean).join(" · ") + progress });
			row.createEl("strong", { text: item.question });
		}
		if (items.length > this.limit) this.button(page, "显示更多题目", "more", () => { this.limit += 40; this.render(); });
	}
	private renderQuestion(page: HTMLElement, item: TopicReviewItem): void {
		page.createEl("p", { cls: "rar-topic-muted", text: item.topic + " · " + UNDERSTANDING_LABELS[item.state] });
		if (item.parentQuestion && item.parentQuestion !== item.topic) page.createEl("p", { cls: "rar-topic-muted", text: "上一问　" + item.parentQuestion });
		page.createEl("h2", { text: item.question });
		const field = page.createEl("label", { cls: "rar-topic-field" });
		field.createSpan({ text: "我的回答 · 仅在本次复习中保留，不提交给模型" });
		const input = field.createEl("textarea", { attr: { "data-topic-field": "review-answer", rows: "4", maxlength: "8000", placeholder: "试着用自己的话回答，再查看旧解释…" } });
		input.value = this.drafts.get(item.markId) || ""; input.readOnly = !!this.revealed || this.busy;
		if (!this.revealed) {
			const actions = page.createDiv("rar-topic-actions");
			const reveal = this.button(actions, item.interaction ? "核对作答与原文" : "核对旧解释与原文", "reveal", () => this.reveal(item));
			reveal.addClass("mod-cta");
			const skip = this.button(actions, "暂时想不起来，直接核对", "skip", () => this.reveal(item));
			const update = () => {
				if (input.value.trim()) this.drafts.set(item.markId, input.value); else this.drafts.delete(item.markId);
				reveal.disabled = this.busy || !input.value.trim(); skip.hidden = !!input.value.trim();
			};
			input.oninput = update; update();
			if (!this.busy) input.focus({ preventScroll: true });
			return;
		}
		const { node, study } = this.revealed;
		const grid = page.createDiv("rar-review-columns"), answer = grid.createEl("section"), sources = grid.createEl("section");
		const renderer = this.renderer = new Component(); renderer.load();
		const quiz = isAssessment(node) ? node : item.interaction === "feedback" ? study.nodes.find(n => n.id === node.parentId) : undefined;
		if (quiz) {
			const feedback = quiz !== node ? [node] : study.nodes.filter(n => n.parentId === quiz.id &&
				n.status === "done" && isFeedback(n, quiz) && (n.interaction === "feedback" || n.branchId === quiz.branchId));
			if (!feedback.length) answer.createEl("p", { text: "这道题尚无已保存的作答反馈，可对照选段自行核对。" });
			for (const [i, reply] of feedback.entries()) {
				const label = feedback.length > 1 ? " " + (i + 1) : "";
				answer.createEl("h3", { text: "当时我的作答" + label });
				answer.createEl("blockquote", { text: reply.question });
				answer.createEl("h3", { text: "AI 反馈" + label });
				this.renderAnswer(answer, reply, renderer);
				this.renderSources(sources, study, reply, "反馈" + label + "的资料");
			}
			const original = answer.createEl("details");
			original.createEl("summary", { text: "当时的出题记录" });
			this.renderAnswer(original, quiz, renderer);
			this.renderSources(sources, study, quiz, "出题时的选段与资料");
		} else {
			answer.createEl("h3", { text: "旧解释 · AI 学习记录" });
			this.renderAnswer(answer, node, renderer);
			this.renderSources(sources, study, node, "当轮原文与其他资料");
		}
		page.createEl("h3", { text: "核对后，自己确认理解状态" });
		const actions = page.createDiv("rar-topic-actions");
		for (const state of ["understood", "revisit", "question"] as const) {
			this.button(actions, UNDERSTANDING_LABELS[state], state, () => this.mark(item, state));
		}
	}
	private renderAnswer(answer: HTMLElement, node: TopicStudyNode, renderer: Component): void {
		const body = answer.createDiv("rar-study-answer");
		try {
			void MarkdownRenderer.render(this.app, topicAnswerMarkdown(node), body, "", renderer).catch(() => {
				if (this.renderer === renderer) body.setText(node.content);
			});
		} catch { body.setText(node.content); }
	}
	private renderSources(sources: HTMLElement, study: TopicStudy, node: TopicStudyNode, label: string): void {
		sources.createEl("h3", { text: label });
		if (isAssessment(node)) sources.createEl("blockquote", { text: assessmentPassage(node) });
		const evidence = node.attempts[node.attempts.length - 1].evidence;
		const citations = evidence?.citations || [], usage = citationUsage(node.content, citations.length);
		const passage = node.question.indexOf("\n\n参考选段");
		if (passage >= 0) sources.createEl("blockquote", { text: node.question.slice(passage + 2) });
		if (citations.length || usage.invalid.size) sources.createEl("p", { text: usage.summary, cls: "rar-topic-muted" });
		const warning = excerptWarning(evidence?.scan);
		if (warning) sources.createEl("p", { text: warning, cls: "rar-topic-warning" });
		if (evidence?.coverage?.some(row => row.comparison && !row.supplement)) {
			sources.createEl("p", { text: comparisonSummary(comparisonColumns(evidence)), cls: "rar-topic-muted" });
		}
		const original = citations.findIndex(c => c.kind === "论文原文");
		const quotedOriginal = citations.some((c, i) => c.kind === "论文原文" && usage.used.has(i + 1));
		if (original < 0) sources.createEl("p", { text: "本轮没有检索到论文原文片段。旧解释未经独立核验。", cls: "rar-topic-muted" });
		for (const [i, cite] of citations.entries()) {
			const used = usage.used.has(i + 1);
			const detail = sources.createEl("details");
			detail.open = used || !quotedOriginal && i === original;
			detail.createEl("summary", { text: ["[" + (i + 1) + "] " + cite.kind, cite.title, citationOrigin(evidence, i + 1), cite.section, cite.page && "第 " + cite.page + " 页", used ? "已引用" : "未引用"].filter(Boolean).join(" · ") });
			renderTopicCitation(detail, cite, evidence?.sent?.[i]);
			const error = detail.createDiv("rar-topic-muted");
			this.button(detail, cite.kind === "论文原文" ? "打开原文" : "打开出处", "source", () => {
				void this.host.openTopicCitation(cite).catch(e => error.setText(String(e)));
			});
		}
		const web = topicAnswerWeb(study, node);
		for (const [i, source] of (web?.sources || []).entries()) sources.createEl("p", { text: "[网络 W" + (i + 1) + "] " + source.title + " · " + source.url });
		if (web?.warning) sources.createEl("p", { cls: "rar-topic-warning", text: web.warning });
	}
}
