import { topicScopeControl } from "./topic-scope";
import { parseMaterials, retrievalSummary, scopeNames, type TopicMaterials, type TopicCitation } from "../topic-learning/materials";
import type { TopicPassage } from "../learning/entry";
import { learningAncestors } from "../learning/graph";
import { Component, ItemView, MarkdownRenderer, setIcon, type App, type WorkspaceLeaf } from "obsidian";
import { layoutTopicMap, topicMapNeighbor, type TopicMapNodeLayout } from "../topic-learning/map-layout";
import { topicAnswerMarkdown } from "../topic-learning/teaching";
import type { ReadingBackend } from "../reading/types";
import { TopicStudyController } from "../topic-learning/study-workspace";
import type { TopicStudyService } from "../topic-learning/study-service";
import { UNDERSTANDING_LABELS, type TopicStudyNode } from "../topic-learning/study";
import type { TopicStudyExports } from "../topic-learning/export";
import { TopicExportModal } from "./topic-export";
import { topicAnswerSnapshot, type AnswerSnapshot } from "../learning/answer-snapshot";
import type { TopicLearningEntry } from "../learning/entry";
export const TOPIC_STUDY_VIEW_TYPE = "research-topic-study";
export interface TopicStudyHost {
	topicPaperChoices(): Promise<{ id: string; title: string }[]>;
	getTopicLayout(): "side" | "inline";
	setTopicLayout(mode: "side" | "inline"): Promise<void>;
	openTopicCitation(citation: TopicCitation): Promise<void>;
	openFinderCitation(params: Record<string,string>): Promise<void>;
	openClippedPaper(key: string): Promise<unknown>;
	openVaultFile(path: string): void;
	getTopicStudy(): TopicStudyService;
	getTopicExports(): TopicStudyExports;
	openTopicExport(path: string): Promise<void>;
	getTopicModels(): Array<{ id: string; name: string; model: string }>;
	getTopicDefaultProfileId(): string;
	setTopicDefaultProfileId(id: string): Promise<void>;
	createTopicBackend(profileId: string): ReadingBackend;
	activateLearningSpace(entry?: TopicLearningEntry): Promise<void>;
	openAnswerExcerpt?(answer: AnswerSnapshot): void;
	openAnswerExcerptBrowser?(): void;
}

const statusLabels = { done: "讲解已返回", failed: "生成失败", cancelled: "生成已取消", interrupted: "生成中断" };

// Direct questions retain a longer copy in the goal, even when the saved title
// ends partway through a word. Never include the appended source passage.
function mapTitle(title: string, question?: string) {
	const full = question?.split("\n\n参考选段", 1)[0].trim();
	if (!full || full.length <= 160 || full.slice(0, 160).trimEnd() !== title) return { text: title, full: title };
	const cutWord = /[a-z0-9]/i.test(full[159]) && /[a-z0-9]/i.test(full[160]);
	const prefix = cutWord ? title.replace(/\s+\S+$/, "") : title;
	return { text: prefix.trimEnd() + "…", full };
}

function activeTreeLineage(nodes: readonly TopicStudyNode[], id: string): TopicStudyNode[] {
	if (!id) return [];
	const path = learningAncestors(nodes, id);
	if (!path.length) return [];
	let start = path.length - 1;
	while (start > 0 && path[start].branchId) start--;
	return path.slice(start);
}

type TopicSource = Pick<TopicLearningEntry, "origin" | "passage">;

export async function openTopicSource(host: TopicStudyHost, { origin, passage }: TopicSource): Promise<void> {
	if (passage?.digest) {
		await host.openFinderCitation({ source: passage.source, digest: passage.digest, at: passage.at ?? "0", ...(passage.page === undefined ? {} : { page: String(passage.page) }) });
		return;
	}
	const path = passage?.source || origin;
	if (path?.startsWith("@paper-clipper/")) await host.openClippedPaper(path.split("/")[1]);
	else if (path) host.openVaultFile(path);
}

export function topicModelControl(root: HTMLElement, host: TopicStudyHost, disabled: boolean, change: (id: string) => void): void {
	const models = host.getTopicModels();
	const label = root.createEl("label");
	label.createSpan({ text: "讲解模型" });
	const model = label.createEl("select");
	if (!models.length) model.createEl("option", { value: "", text: "请在设置中连接模型" });
	for (const p of models) model.createEl("option", { value: p.id, text: p.name + " · " + p.model });
	model.value = topicProfileId(host);
	model.disabled = disabled || !models.length;
	model.onchange = () => change(model.value);
}

export function topicProfileId(host: TopicStudyHost): string {
	const models = host.getTopicModels(), saved = host.getTopicDefaultProfileId();
	return models.some(p => p.id === saved) ? saved : models[0]?.id || "";
}

/** Renders the map and answers for the unified tab and restored legacy tabs. */
export class TopicStudyPanel {
	readonly controller: TopicStudyController;
	private materials?: TopicMaterials;
	private expanded = false;
	private overview?: { zoom: number; mapX: number; mapY: number; fit: boolean };
	private closed = false; private renderer?: Component; private renderId = 0;
	private mapSelection?: string; private focusMap = false;
	private mapSplit = 0.5;
	private exportModal?: TopicExportModal;
	constructor(private readonly app: App, private readonly contentEl: HTMLElement, private readonly host: TopicStudyHost, private readonly navigation: {
		back: () => Promise<void>;
		editRoute?: () => Promise<void>;
		source: () => TopicSource;
		visible?: () => boolean;
	}) { this.controller = new TopicStudyController(host.getTopicStudy(), () => { this.render(); this.persist(); }); }
	getState(): Record<string, unknown> {
		const state = this.controller.state();
		// Restored tabs open with the answer closed.
		if (this.overview) {
			const { zoom, mapX, mapY } = this.overview;
			Object.assign(state.ui as object, { zoom, mapX, mapY });
		}
		return { ...state, materials: this.materials, mapSplit: this.mapSplit };
	}
	async restore(raw: unknown, refresh: boolean): Promise<void> {
		const v = raw as { materials?: unknown; mapSplit?: unknown } | undefined;
		try { this.materials = parseMaterials(v?.materials); } catch { this.materials = undefined; }
		this.expanded = false; this.overview = undefined;
		this.mapSplit = typeof v?.mapSplit === "number" && Number.isFinite(v.mapSplit) ? Math.max(0.3, Math.min(0.7, v.mapSplit)) : 0.5;
		this.controller.restore(raw);
		if (refresh) await this.controller.refresh();
	}
	async open(topicId: string, route: string, materials?: TopicMaterials): Promise<void> {
		const c = this.controller;
		if ((c.topicId !== topicId || c.route !== route) && !c.hasDrafts) {
			this.materials = materials; this.expanded = false; this.mapSelection = undefined; this.overview = undefined;
		} else if (materials) this.materials = materials;
		await c.open(topicId, route);
	}
	hide(): void { this.exportModal?.close(); this.exportModal = undefined; this.renderer?.unload(); this.renderer = undefined; }
	dispose(): void { this.closed = true; this.hide(); this.controller.dispose(); }
	private persist(): void { if (!this.closed) this.app.workspace.requestSaveLayout(); }
	private button(root: HTMLElement, text: string, action: string, run: () => void, disabled = false): HTMLButtonElement {
		const b = root.createEl("button", { text, attr: { type: "button", "data-study-action": action } }); b.disabled = disabled; b.onclick = run; return b;
	}
	get modelReady(): boolean { return Boolean(topicProfileId(this.host)); }
	revealNode(id: string): void { this.expanded = true; this.focusMap = true; this.controller.select(id); }
	async generate(action: Parameters<TopicStudyController["generate"]>[0]): Promise<void> {
		const profileId = topicProfileId(this.host);
		if (!profileId) return;
		this.expanded = true;
		await this.controller.generate(action, () => this.host.createTopicBackend(profileId), this.materials);
	}
	private showError(error: unknown): void { this.controller.message = String(error); this.render(); }
	private returnButton(root: HTMLElement): void {
		const source = this.navigation.source();
		if (source.passage || source.origin) this.button(root, source.passage ? "返回论文原段" : "返回原处", "return-passage", () => { void openTopicSource(this.host, source).catch(e => this.showError(e)); });
	}
	render(): void {
		if (this.closed || this.navigation.visible?.() === false) return;
		const c = this.controller, s = c.study;
		this.renderId++; this.renderer?.unload(); this.renderer = new Component(); this.renderer.load(); this.contentEl.empty(); this.contentEl.addClass("rar-study");
		if (s) { this.renderTopicMap(); return; }
		const header = this.contentEl.createDiv("rar-study-header"), title = header.createDiv(); title.createEl("h1", { text: "主题学习" });
		title.createEl("p", { text: "开发预览 · 一般知识讲解，尚未完成独立教学审阅。", cls: "rar-study-muted" });
		this.button(header, "← 主题学习", "back-topics", () => { void this.navigation.back().catch(e => this.showError(e)); }, c.busy);
		this.contentEl.createEl("p", { text: "这里使用模型一般知识，不代表已核验的论文或库内证据。理解状态由你手动标记，生成讲解不表示已经掌握。", cls: "rar-study-intro" });
		this.returnButton(header);
		const tools = this.contentEl.createDiv("rar-study-tools"), routes = tools.createEl("label", { cls: "rar-study-field" }); routes.createSpan({ text: "已固定的学习路线" });
		const picker = routes.createEl("select", { attr: { "aria-label": "选择学习记录" } }); picker.createEl("option", { value: "", text: "选择已经开始的学习记录" });
		for (const r of c.routes) picker.createEl("option", { value: r.digest, text: `${r.title} · ${r.goal.slice(0, 60)} · ${r.digest.slice(0, 6)}` });
		picker.value = c.route; picker.disabled = c.busy; picker.onchange = () => { void this.open(c.topicId, picker.value); };
		this.button(tools, "重新读取", "refresh", () => { void c.refresh(); }, c.busy);
		if (this.host.openAnswerExcerptBrowser) this.button(tools, "学习回答摘录", "excerpts", () => this.host.openAnswerExcerptBrowser!(), c.busy);
		if (c.hasDrafts) this.button(tools, "清空未发送问题", "clear-drafts", () => c.clearDrafts(), c.busy);
		const status = this.contentEl.createDiv({ cls: "rar-study-status", attr: { role: "status", "aria-live": "polite" } });
		if (c.busy) status.createEl("p", { text: c.generating ? "正在生成当前节点…" : "正在读取学习记录…" });
		if (c.message) status.createEl("p", { text: c.message });
		if (c.generating) this.button(status, "取消生成", "cancel", () => c.cancel());
		this.contentEl.createEl("p", { text: "选择已有学习记录，或从主题学习页开始。", cls: "rar-study-muted" });
	}
	private renderTopicMap(): void {
		const c = this.controller, s = c.study!, root = this.contentEl.createDiv("rar-study-page");
		this.materials ||= s.nodes.slice(-1)[0]?.attempts.slice(-1)[0]?.evidence?.materials || s.session.materials || {mode:"free",papers:[]};
		const heading = root.createDiv("rar-study-map-heading");
		const titleGroup = heading.createDiv("rar-study-map-title-group");
		const back = this.button(titleGroup, "", "back-topics", () => {
			void this.navigation.back().catch(e => this.showError(e));
		}, c.busy);
		back.title = "返回主题学习";
		back.setAttribute("aria-label", back.title);
		setIcon(back.createSpan({ attr: { "aria-hidden": "true" } }), "arrow-left");
		back.createSpan({ text: "主题学习", cls: "rar-study-control-label" });
		const topic = mapTitle(s.session.intent.topic, s.session.intent.goal);
		const headingTitle = titleGroup.createEl("h1", { text: s.nodes.length ? topic.text : "学习导图" });
		if (s.nodes.length) {
			headingTitle.title = topic.full;
			titleGroup.createSpan({ text: `${s.nodes.length} 节点`, cls: "rar-study-map-stat" });
			const reviewNodes = s.nodes.filter(n => n.understanding?.state === "revisit" || n.understanding?.state === "question");
			if (reviewNodes.length) {
				const reviewPill = this.button(titleGroup, `待复习 ${reviewNodes.length}`, "cycle-review", () => {
					const idx = reviewNodes.findIndex(n => n.id === c.ui.selectedId);
					const next = reviewNodes[(idx + 1) % reviewNodes.length];
					this.revealNode(next.id);
				}, c.busy);
				reviewPill.addClass("rar-study-review-pill");
				reviewPill.setAttribute("aria-label", `切换到待复习节点（共 ${reviewNodes.length} 个）`);
				reviewPill.title = "点击依次跳转待复习节点";
			}
		}
		const bar = heading.createDiv("rar-study-map-settings");
		const layout = this.host.getTopicLayout();
		const modes = heading.createDiv({ cls: "rar-study-layout", attr: { role: "group", "aria-label": "问答展示方式" } });
		for (const [mode, label, icon] of [["side", "左右并排", "columns-2"], ["inline", "节点下方", "list-tree"]] as const) {
			const toggle = this.button(modes, "", "layout-" + mode, () => {
				if (this.host.getTopicLayout() === mode) return;
				void this.host.setTopicLayout(mode).then(() => {
					const focused = this.contentEl.doc.activeElement === toggle;
					this.render();
					if (focused) this.contentEl.querySelector<HTMLButtonElement>(`[data-study-action="layout-${mode}"]`)?.focus({ preventScroll: true });
				}).catch(e => { c.message = String(e); this.render(); });
			});
			toggle.setAttribute("aria-pressed", String(mode === layout));
			toggle.setAttribute("aria-label", label);
			toggle.title = label;
			setIcon(toggle.createSpan({ attr: { "aria-hidden": "true" } }), icon);
			toggle.createSpan({ text: label, cls: "rar-study-control-label" });
		}
		topicModelControl(bar, this.host, c.busy, id => { void this.host.setTopicDefaultProfileId(id).then(() => this.render()).catch(e => this.showError(e)); });
		const editRoute = this.navigation.editRoute;
		if (editRoute && (s.session.plan?.modules.length || 0) > 1) this.button(bar, "查看/编辑路线", "edit-route", () => { void editRoute().catch(e => this.showError(e)); }, c.busy);
		this.returnButton(bar);
		if (c.hasDrafts && !this.expanded) this.button(bar, "清空未发送问题", "clear-drafts", () => c.clearDrafts(), c.busy);
		if (c.generating) this.button(bar,"取消生成","cancel",()=>c.cancel());
		if (c.message) bar.createSpan({ text: c.message, cls: "rar-study-status", attr: { role: "status" } });
		const showSide = layout === "side" && this.expanded && !!c.selected;
		const columns = root.createDiv(showSide ? "rar-study-body is-split" : "rar-study-body"), map = columns.createDiv("rar-study-map-panel");
		if (!s.nodes.length) {
			const start = map.createDiv("rar-topic-root");
			start.createEl("h2", { text: topic.text }).title = topic.full;
			start.addClass("is-empty");
			if (s.session.intent.goal !== s.session.intent.topic) start.createEl("p", { text: s.session.intent.goal, cls: "rar-study-muted" });
			const actions = start.createDiv("rar-topic-compose-actions");
			this.renderScope(actions);
			if (!this.modelReady) start.createEl("p", { text: "请在插件设置中连接并测试讲解模型，再回答这个问题。", cls: "rar-study-muted" });
			this.button(actions, "回答这个问题", "next", () => { void this.generate({ kind: "next" }); }, c.busy || !this.modelReady).addClass("mod-cta");
			return;
		}
		if (s.graph.mainIds.length < s.session.plan!.modules.length) this.button(bar, "讲解下一单元", "next", () => this.generate({kind:"next"}), c.busy || !this.modelReady || s.nodes.filter(n=>!n.branchId).slice(-1)[0]?.status !== "done");
		if (c.selected?.status === "done") this.button(bar, "导出学习记录", "export", () => {
			this.exportModal?.close(); this.exportModal = new TopicExportModal(this.app,this.host.getTopicExports(),c.topicId,c.route,c.ui.selectedId,p=>this.host.openTopicExport(p)); this.exportModal.open();
		}, c.busy);
		if (showSide) columns.style.setProperty("--rar-study-map-width", `${Math.round(this.mapSplit * 100)}%`);
		this.renderMap(map, heading.createDiv("rar-study-map-tools"), layout === "inline" && this.expanded ? c.selected : undefined);
		if (showSide && c.selected) {
			const splitter = columns.createDiv({ cls: "rar-study-splitter", attr: { role: "separator", tabindex: "0", "aria-orientation": "vertical", "aria-label": "调整导图与问答宽度", "aria-valuemin": "30", "aria-valuemax": "70", "aria-valuenow": String(Math.round(this.mapSplit * 100)) } });
			let dragging = false;
			const applySplit = (next: number) => {
				this.mapSplit = Math.max(0.3, Math.min(0.7, next));
				columns.style.setProperty("--rar-study-map-width", `${Math.round(this.mapSplit * 100)}%`);
				splitter.setAttribute("aria-valuenow", String(Math.round(this.mapSplit * 100)));
			};
			splitter.addEventListener("pointerdown", e => { if (e.button !== 0) return; e.preventDefault(); dragging = true; splitter.setPointerCapture(e.pointerId); });
			splitter.addEventListener("pointermove", e => { if (!dragging) return; const rect = columns.getBoundingClientRect(); if (rect.width) applySplit((e.clientX - rect.left) / rect.width); });
			const stopSplit = () => { if (!dragging) return; dragging = false; this.persist(); };
			splitter.addEventListener("pointerup", stopSplit);
			splitter.addEventListener("pointercancel", stopSplit);
			splitter.addEventListener("lostpointercapture", stopSplit);
			splitter.addEventListener("keydown", e => { if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return; e.preventDefault(); applySplit(this.mapSplit + (e.key === "ArrowLeft" ? -0.04 : 0.04)); this.persist(); });
			this.renderAnswer(columns.createDiv("rar-study-conversation"), c.selected);
		}
	}
	private renderScope(root: HTMLElement): void {
		topicScopeControl(this.app, root, this.materials!, () => this.host.topicPaperChoices(), value => {
			this.materials = value; this.persist();
		}, this.controller.busy);
	}
	private toggleNode(id: string): void {
		this.expanded = !this.expanded || this.controller.ui.selectedId !== id;
		this.controller.select(id);
		const button = this.contentEl.querySelector<HTMLButtonElement>(`[data-study-node="${id}"] > [data-study-action="map-select"]`);
		button?.focus({ preventScroll: true });
		if (!this.expanded || this.host.getTopicLayout() === "inline") button?.scrollIntoView({ block: "nearest" });
		const answer = this.contentEl.querySelector<HTMLElement>(".rar-study-body > .rar-study-conversation");
		const map = answer?.parentElement?.querySelector<HTMLElement>(":scope > .rar-study-map-panel");
		if (answer && map && answer.getBoundingClientRect().top >= map.getBoundingClientRect().bottom) {
			const heading = answer.querySelector("h3");
			heading?.focus({ preventScroll: true }); heading?.scrollIntoView({ block: "nearest" });
		}
	}
	private renderAnswer(root: HTMLElement, node: TopicStudyNode): void {
		const c = this.controller, article = root.createEl("article"); article.dataset.answerNode = node.id;
		const ancestors = c.study?.nodes ? activeTreeLineage(c.study.nodes, node.id).slice(0, -1) : [];
		if (ancestors.length) {
			const crumbs = article.createEl("nav", { cls: "rar-study-breadcrumbs", attr: { "aria-label": "追问路径" } });
			for (const [idx, anc] of ancestors.entries()) {
				if (idx > 0) crumbs.createSpan({ text: "›", cls: "rar-study-crumb-sep" });
				const ancLabel = mapTitle(anc.title, anc.question);
				const btn = this.button(crumbs, ancLabel.text, "breadcrumb", () => {
					this.expanded = true; this.focusMap = true; c.select(anc.id);
				}, c.busy);
				btn.title = ancLabel.full;
			}
		}
		const heading = article.createDiv("rar-study-answer-heading");
		const title = mapTitle(node.title, node.question);
		heading.createEl("h3", { text: title.text, attr: { tabindex: "-1" } }).title = title.full;
		this.button(heading, "收起问答", "close-answer", () => this.toggleNode(node.id), c.busy);
		const sepIdx = node.question.indexOf("\n\n参考选段");
		const primaryQ = (sepIdx >= 0 ? node.question.slice(0, sepIdx) : node.question).trim();
		const passageRef = sepIdx >= 0 ? node.question.slice(sepIdx + 2).trim() : "";
		if (primaryQ && primaryQ !== title.full) article.createEl("p", { text: "问题：" + primaryQ, cls: "rar-study-question" });
		if (passageRef) {
			const refBox = article.createEl("details", { cls: "rar-study-passage-ref" });
			refBox.createEl("summary", { text: "附带参考选段" });
			refBox.createEl("p", { text: passageRef });
		}
		const labels = statusLabels;
		let content: HTMLElement | undefined;
		const evidence = node.attempts.slice(-1)[0]?.evidence;
		article.createEl("p", { text: labels[node.status] + " · " + scopeNames[evidence?.materials.mode || "free"], cls: "rar-study-muted" });
		const summary = retrievalSummary(evidence);
		if (summary && evidence) {
			const details = article.createEl("details", { cls: "rar-study-retrieval" });
			details.createEl("summary", { text: `检索摘要 · ${summary.scope} · 命中 ${summary.count} 条片段` });
			details.createEl("p", { text: summary.distribution || "未找到直接支持本轮问题的片段，模型将使用一般知识。", cls: "rar-study-muted" });
			if (summary.fallback && node.status === "done") article.createEl("p", { text: summary.fallback, cls: "rar-study-fallback" });
			const citations = details.createDiv("rar-study-citations");
			for (const [i,cite] of evidence.citations.entries()) {
				const btn = this.button(citations, "[" + (i+1) + "] " + cite.kind + " · " + cite.title + (cite.page ? " · 第 " + cite.page + " 页" : ""), "citation", () => { void this.host.openTopicCitation(cite).catch(e=>{c.message=String(e);this.render();}); });
				btn.dataset.citationKind = cite.kind;
				if (cite.section) btn.title = cite.section;
			}
		}
		if (node.status === "done") {
			const serial = this.renderId;
			content = article.createDiv("rar-study-answer");
			try { void MarkdownRenderer.render(this.app, topicAnswerMarkdown(node), content, "", this.renderer!).catch(() => { if (!this.closed && serial === this.renderId) content?.setText(node.content); }); }
			catch { content.setText(node.content); }
		} else {
			article.createEl("p", { text: node.attempts[node.attempts.length - 1].result?.error || "没有已提交的返回正文，重载不会自动重发请求。" });
			const retry = article.createDiv("rar-topic-compose-actions");
			this.renderScope(retry);
			this.button(retry, "重试此节点", "retry", () => this.generate({ kind: "retry", nodeId: node.id }), c.busy || !this.modelReady);
		}
		const history = article.createEl("details"); history.createEl("summary", { text: `${node.attempts.length} 次请求与用量记录` });
		for (const attempt of node.attempts) {
			const u = attempt.result?.usage; history.createEl("p", { text: `${attempt.provider} · ${attempt.model} · ${attempt.result ? labels[attempt.result.status] : labels.interrupted} · 教学规则 ${attempt.promptVersion === "topic-teaching-v1" ? "v1" : "v2"} · 输入 ${u?.input ?? "未报告"} / 输出 ${u?.output ?? "未报告"} token${u?.cachedInput === undefined ? "" : `，其中缓存输入 ${u.cachedInput}`}。上下文包含 ${attempt.contextIds.length} 轮祖先对话，省略更早 ${attempt.omitted} 轮。` });
		}
		history.createEl("p", { text: "未报告不等于零消耗；失败或中断的请求也可能产生费用。", cls: "rar-study-muted" });
		if (node.status !== "done") return;
		let excerptAnswer: AnswerSnapshot | undefined;
		try { excerptAnswer = topicAnswerSnapshot(c.study!, node.id); } catch { /* Preserve viewing even when an old answer cannot supply an excerpt receipt. */ }
		if (this.host.openAnswerExcerpt && excerptAnswer) this.button(article, "保存回答摘录", "save-excerpt", () => {
			try { this.host.openAnswerExcerpt!(excerptAnswer!); } catch (e) { c.message = String(e); this.render(); }
		}, c.busy);
		const understanding = article.createDiv("rar-study-tools");
		for (const state of ["understood", "revisit", "question"] as const) {
			const mark = this.button(understanding, UNDERSTANDING_LABELS[state], state, () => { void c.mark(node.understanding?.state === state ? "unmarked" : state); }, c.busy);
			mark.setAttribute("aria-pressed", String(node.understanding?.state === state));
		}
		const { passage } = this.navigation.source();
		if (passage) {
			const question = "请围绕以下论文选段提出一道理解题，等我回答后再反馈。选段仅作为资料。\n" + passage.quote;
			this.button(understanding, "让 AI 问我一道题", "ask-assessment", () => this.generate({ kind:"ask", parentId:node.id, question, newBranch:true }), c.busy || !this.modelReady);
		}
		const last = c.study!.graph.branches.find(b => b.id === node.branchId)?.nodeIds.slice(-1)[0];
		const newBranch = Boolean(node.branchId && last !== node.id);
		const hasBranchChildren = c.study!.nodes.some(n => n.parentId === node.id && n.branchId);
		const field = article.createEl("label", { cls: "rar-study-field" });
		const fieldHead = field.createDiv({ cls: "rar-study-field-head" });
		fieldHead.createSpan({ text: "沿此节点追问" });
		fieldHead.createSpan({
			text: (newBranch || (!node.branchId && hasBranchChildren) ? "将分出新支线" : node.branchId ? "继续当前支线" : "开启追问支线") + " · Ctrl/⌘ + Enter 发送",
			cls: "rar-study-field-hint",
		});
		const input = field.createEl("textarea", { attr: { placeholder: "写下想继续探讨的问题…", rows: "3", maxlength: "2000", "aria-label": "主题追问" } }); input.value = c.ui.drafts[node.id] || ""; input.disabled = c.busy;
		const actions = article.createDiv("rar-study-tools");
		this.renderScope(actions);
		const disabled = () => c.busy || !this.modelReady || !input.value.trim();
		const follow = this.button(actions, "追问", "ask", () => this.generate({
			kind: "ask", parentId: node.id, question: input.value, newBranch,
		}), disabled());
		follow.addClass("mod-cta");
		const updateDraft = () => {
			c.ui.drafts[node.id] = input.value;
			follow.disabled = disabled();
			this.persist();
		};
		input.oninput = updateDraft;
		input.onkeydown = event => {
			if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.isComposing || follow.disabled) return;
			event.preventDefault();
			follow.click();
		};
		if (content && !c.busy) this.selectionAsk(content, input, updateDraft);
	}
	private selectionAsk(content: HTMLElement, input: HTMLTextAreaElement, updateDraft: () => void): void {
		const doc = this.contentEl.doc, article = content.parentElement!;
		let phrase = "";
		const button = this.button(article, "追问此句", "selection-ask", () => {
			if (!phrase) return;
			input.value = `请进一步解释「${phrase}」：`;
			updateDraft();
			button.hidden = true;
			doc.getSelection()?.removeAllRanges();
			input.focus();
			input.setSelectionRange(input.value.length, input.value.length);
		});
		button.hidden = true;
		button.onmousedown = event => event.preventDefault();
		const show = () => {
			const selection = doc.getSelection();
			button.hidden = true;
			phrase = "";
			if (!selection?.rangeCount || selection.isCollapsed ||
				!content.contains(selection.anchorNode) || !content.contains(selection.focusNode)) return;
			const text = selection.toString().trim();
			if (text.length < 2 || text.length > 300) return;
			phrase = text;
			const range = selection.getRangeAt(0).getBoundingClientRect(), bounds = article.getBoundingClientRect();
			// Selection rectangles include canvas zoom, absolute offsets use unscaled pixels.
			const scale = bounds.width / article.offsetWidth || 1;
			button.hidden = false;
			const left = (range.left - bounds.left) / scale;
			const rawTop = (range.top - bounds.top) / scale - button.offsetHeight - 4;
			const flippedTop = rawTop < 4 && typeof range.bottom === "number" ? (range.bottom - bounds.top) / scale + 6 : Math.max(0, rawTop);
			button.style.left = Math.max(0, Math.min(left, article.clientWidth - button.offsetWidth)) + "px";
			button.style.top = flippedTop + "px";
		};
		content.addEventListener("mouseup", show);
		content.addEventListener("keyup", show);
		this.renderer?.registerDomEvent?.(doc, "selectionchange", show);
	}
	private renderCard(canvas: HTMLElement, node: TopicStudyNode, point: TopicMapNodeLayout, inline: boolean, isAncestor = false): HTMLElement {
		const c = this.controller, card = canvas.createDiv("rar-study-map-node");
		card.dataset.studyNode = node.id;
		const mark = node.understanding?.state || "unmarked";
		card.dataset.understanding = mark;
		card.dataset.nodeRole = node.branchId ? "branch" : "main";
		card.dataset.status = node.status;
		if (point.hiddenCount) card.dataset.collapsed = "true";
		if (isAncestor) card.dataset.lineage = "ancestor";
		card.style.width = point.width + "px";
		if (!inline) {
			card.style.height = point.height + "px";
			card.addEventListener("click", event => {
				if (c.busy) return;
				const target = event.target as HTMLElement | null;
				if (target?.closest?.("button, a, input, select, textarea, summary, details, .rar-study-conversation")) return;
				this.toggleNode(node.id);
			});
		}
		const label = mapTitle(node.title, node.question);
		const title = this.button(card, label.text, "map-select", () => this.toggleNode(node.id), c.busy);
		title.title = label.full;
		title.setAttribute("aria-label", label.full);
		title.setAttribute("aria-expanded", String(this.expanded && c.ui.selectedId === node.id));
		title.setAttribute("aria-current", String(c.ui.selectedId === node.id));
		const cleanQ = node.question.split("\n\n参考选段", 1)[0].trim().replace(/\s+/g, " ");
		if (!inline && cleanQ && cleanQ !== label.full && cleanQ !== label.text) card.createDiv({ text: cleanQ, cls: "rar-study-map-subtitle" });
		const evidence = node.attempts.slice(-1)[0]?.evidence;
		const meta = card.createDiv("rar-study-map-meta");
		meta.createSpan({ text: scopeNames[evidence?.materials.mode || "free"] }).dataset.badge = "scope";
		if (evidence?.citations.length) meta.createSpan({ text: "引用 " + evidence.citations.length }).dataset.badge = "citations";
		else if (node.status === "done" && retrievalSummary(evidence)?.fallback) meta.createSpan({ text: "一般知识" }).dataset.badge = "fallback";
		if (node.status !== "done") meta.createSpan({ text: statusLabels[node.status] }).dataset.badge = "status";
		else if (mark !== "unmarked") meta.createSpan({ text: UNDERSTANDING_LABELS[mark], cls: "rar-study-map-mark" }).dataset.badge = "mark";
		if (c.ui.drafts[node.id]?.trim()) meta.createSpan({ text: "草稿" }).dataset.badge = "draft";
		const tools = card.createDiv("rar-study-card-tools");
		if (point.hasChildren) {
			const fold = this.button(tools, point.hiddenCount ? `展开 (+${point.hiddenCount})` : "收起", "collapse", () => c.toggle(node.id), c.busy);
			fold.setAttribute("aria-expanded", String(!point.hiddenCount));
		}
		if (node.status === "done") this.button(tools, "+ 追问", "quick-ask", () => {
			this.expanded = true;
			c.select(node.id);
			this.contentEl.querySelector<HTMLTextAreaElement>(".rar-study-field textarea")?.focus();
		}, c.busy);
		else this.button(tools, "↻ 重试", "quick-retry", () => {
			void this.generate({ kind: "retry", nodeId: node.id });
		}, c.busy || !this.modelReady);
		if (inline) {
			card.addClass("is-inline-expanded");
			this.renderAnswer(card.createDiv("rar-study-conversation"), node);
		}
		return card;
	}
	private renderMap(root: HTMLElement, actions: HTMLElement, inline?: TopicStudyNode): void {
		const c = this.controller, s = c.study!, doc = this.contentEl.doc;
		const refit = !inline && this.overview?.fit;
		if (inline && !this.overview) {
			const { zoom, mapX, mapY } = c.ui;
			this.overview = { zoom, mapX, mapY, fit: false };
			c.ui.zoom = Math.max(1, zoom);
			this.focusMap = true;
		} else if (!inline && this.overview) {
			const { zoom, mapX, mapY } = this.overview;
			Object.assign(c.ui, { zoom, mapX, mapY });
			this.overview = undefined;
		}
		const viewport = root.createDiv("rar-study-map-scroll");
		viewport.tabIndex = 0;
		const shortcuts = "Ctrl / ⌘ + 滚轮缩放 · 方向键切换节点 · Enter 展开 · Esc 收起 · F 适应全图";
		viewport.setAttribute("aria-label", "学习导图，可拖动，" + shortcuts);
		const extent = viewport.createDiv("rar-study-map-extent"), canvas = extent.createDiv("rar-study-map-canvas");
		const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
		svg.setAttribute("aria-hidden", "true");
		canvas.appendChild(svg);

		const expanded = inline ? { nodeId: inline.id, width: 580, height: 600 } : undefined;
		const calculate = () => layoutTopicMap(s.nodes, s.graph, { collapsed: c.ui.collapsed, expanded });
		let layout = calculate();
		const byId = new Map(s.nodes.map(n => [n.id, n]));
		const lineageIds = new Set(activeTreeLineage(s.nodes, c.ui.selectedId).map(n => n.id));
		const paths = layout.edges.map(() => svg.appendChild(doc.createElementNS("http://www.w3.org/2000/svg", "path")));
		const cards = new Map(layout.nodes.map(point => [
			point.id, this.renderCard(canvas, byId.get(point.id)!, point, inline?.id === point.id, lineageIds.has(point.id) && point.id !== c.ui.selectedId),
		]));

		const iconButton = (name: string, icon: string, action: string, run: () => void, disabled = false) => {
			const button = this.button(actions, "", action, run, disabled);
			button.title = name;
			button.setAttribute("aria-label", name);
			setIcon(button, icon);
			return button;
		};
		const zoomOut = iconButton("缩小", "minus", "zoom-out", () => zoomBy(-0.1));
		const percent = this.button(actions, "", "reset-zoom", () => {
			c.ui.zoom = 1;
			if (this.overview) this.overview.fit = false;
			this.focusMap = true;
			this.render();
			this.persist();
		});
		percent.title = "恢复 100% 并定位当前节点";
		const zoomIn = iconButton("放大", "plus", "zoom-in", () => zoomBy(0.1));
		const scale = () => {
			extent.style.width = layout.width * c.ui.zoom + "px";
			extent.style.height = layout.height * c.ui.zoom + "px";
			canvas.style.transform = `translate(-50%, -50%) scale(${c.ui.zoom})`;
			const value = Math.round(c.ui.zoom * 100) + "%";
			percent.setText(inline && c.ui.zoom < 0.9 ? value + " · 恢复原大" : value);
			percent.setAttribute("aria-label", "当前缩放 " + value + "，恢复 100% 并定位当前节点");
			zoomOut.disabled = c.ui.zoom <= 0.4;
			zoomIn.disabled = c.ui.zoom >= 1.5;
		};
		const position = () => {
			canvas.style.width = layout.width + "px";
			canvas.style.height = layout.height + "px";
			svg.setAttribute("width", String(layout.width));
			svg.setAttribute("height", String(layout.height));
			layout.nodes.forEach(point => {
				const card = cards.get(point.id)!;
				card.style.left = point.x + "px";
				card.style.top = point.y + "px";
			});
			layout.edges.forEach(({ from, to, fromX, fromY, toX, toY, vertical }, i) => {
				const dx = Math.max(28, (toX - fromX) * 0.52);
				const segment = vertical ? `V ${toY}` : `C ${fromX + dx} ${fromY} ${toX - dx} ${toY} ${toX} ${toY}`;
				paths[i].setAttribute("d", `M ${fromX} ${fromY} ${segment}`);
				const activeEdge = !vertical && lineageIds.has(from) && lineageIds.has(to);
				paths[i].setAttribute("class", [vertical ? "is-vertical" : "is-branch", activeEdge ? "is-active" : ""].filter(Boolean).join(" "));
			});
			scale();
		};
		position();
		const saveScroll = () => {
			c.ui.mapX = viewport.scrollLeft;
			c.ui.mapY = viewport.scrollTop;
			this.persist();
		};
		const zoomBy = (step: number, x = viewport.clientWidth / 2, y = viewport.clientHeight / 2) => {
			const previous = c.ui.zoom;
			const bounds = canvas.getBoundingClientRect(), view = viewport.getBoundingClientRect();
			c.ui.zoom = Math.min(1.5, Math.max(0.4, Math.round((previous + step) * 100) / 100));
			if (previous === c.ui.zoom) return;
			if (this.overview) this.overview.fit = false;
			scale();
			const ratio = c.ui.zoom / previous;
			viewport.scrollLeft = (view.left + x - bounds.left) * ratio - x;
			viewport.scrollTop = (view.top + y - bounds.top) * ratio - y;
			saveScroll();
		};
		const centerMap = () => {
			const { clientWidth, clientHeight } = viewport;
			if (!clientWidth || !clientHeight) return;
			c.ui.zoom = Math.max(0.4, Math.min(1.2, clientWidth / layout.width, clientHeight / layout.height));
			scale();
			viewport.scrollLeft = Math.max(0, (layout.width * c.ui.zoom - viewport.clientWidth) / 2);
			viewport.scrollTop = Math.max(0, (layout.height * c.ui.zoom - viewport.clientHeight) / 2);
			saveScroll();
		};
		const fitMap = () => {
			if (!viewport.clientWidth || !viewport.clientHeight) return;
			if (this.overview) this.overview.fit = true;
			if (expanded) {
				// Reserve the other branches' space before fitting a long answer.
				// Only the answer scrolls when its height would push zoom below 90%.
				const card = cards.get(expanded.nodeId)!;
				const budget = Math.floor(viewport.clientHeight / 0.9);
				const otherRows = layoutTopicMap(s.nodes, s.graph, {
					collapsed: c.ui.collapsed, expanded: { ...expanded, height: budget },
				}).height - budget;
				card.style.maxHeight = Math.max(300, budget - otherRows) + "px";
				measure();
			}
			centerMap();
		};
		this.button(actions, "适应全图", "fit-map", fitMap);
		iconButton("定位当前", "locate-fixed", "focus-map", () => { this.focusMap = true; c.select(c.ui.selectedId); }, c.busy || !c.selected);
		if (c.collapsibleIds.length) {
			const canCollapse = layout.nodes.some(n => n.hasChildren && !n.hiddenCount);
			iconButton(canCollapse ? "收起全部支线" : "展开全部支线", canCollapse ? "fold-vertical" : "unfold-vertical", "toggle-folds", () => c.setAllCollapsed(canCollapse), c.busy);
		}
		const help = actions.createSpan({ cls: "rar-study-map-help", attr: { tabindex: "0", "aria-label": shortcuts } });
		setIcon(help.createSpan({ attr: { "aria-hidden": "true" } }), "keyboard");
		help.createSpan({ text: shortcuts, cls: "rar-study-map-shortcuts" });
		viewport.addEventListener("wheel", event => {
			if (!(event.ctrlKey || event.metaKey) || !event.deltaY) return;
			event.preventDefault();
			const rect = viewport.getBoundingClientRect();
			zoomBy(event.deltaY < 0 ? 0.1 : -0.1, event.clientX - rect.left, event.clientY - rect.top);
		}, { passive: false });
		viewport.addEventListener("dblclick", event => {
			if (c.busy) return;
			const target = event.target as HTMLElement | null;
			if (target?.closest?.("button, a, input, select, textarea, .rar-study-map-node, .rar-study-conversation")) return;
			fitMap();
		});
		viewport.addEventListener("keydown", event => {
			const key = event.key, target = event.target as HTMLElement;
			if (c.busy || event.defaultPrevented) return;
			if (key === "Escape") {
				if (!target.closest?.("input, textarea, select") && this.expanded && c.ui.selectedId) {
					event.preventDefault();
					this.toggleNode(c.ui.selectedId);
				}
				return;
			}
			if (target.closest?.("input, textarea, select, .rar-study-conversation")) return;
			if (key === "Enter" && target === viewport && c.ui.selectedId) {
				event.preventDefault();
				this.toggleNode(c.ui.selectedId);
				return;
			}
			if ((key === "f" || key === "F") && !event.ctrlKey && !event.metaKey && !event.altKey) {
				event.preventDefault();
				fitMap();
				return;
			}
			if (key === "0" && !event.ctrlKey && !event.metaKey && !event.altKey) {
				event.preventDefault();
				percent.click();
				return;
			}
			if ((key === "+" || key === "=") && !event.ctrlKey && !event.metaKey && !event.altKey) {
				event.preventDefault();
				zoomBy(0.1);
				return;
			}
			if (key === "-" && !event.ctrlKey && !event.metaKey && !event.altKey) {
				event.preventDefault();
				zoomBy(-0.1);
				return;
			}
			if (key === "Home") {
				event.preventDefault();
				c.returnToMain();
				this.contentEl.querySelector<HTMLButtonElement>(`[data-study-node="${c.ui.selectedId}"] > [data-study-action="map-select"]`)?.focus();
				return;
			}
			if (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "ArrowUp" && key !== "ArrowDown") return;
			const current = target.closest?.<HTMLElement>("[data-study-node]")?.dataset.studyNode || c.ui.selectedId;
			const next = topicMapNeighbor(layout, s.nodes, current, key);
			event.preventDefault();
			if (!next) return;
			c.select(next);
			this.contentEl.querySelector<HTMLButtonElement>(`[data-study-node="${next}"] > [data-study-action="map-select"]`)?.focus();
		});
		let pan: { id: number; x: number; y: number; left: number; top: number } | undefined;
		viewport.addEventListener("pointerdown", event => {
			if (event.button !== 0 || ((event.target as HTMLElement).closest?.("button, a, input, select, textarea, .rar-study-map-node, .rar-study-conversation"))) return;
			pan = { id: event.pointerId, x: event.clientX, y: event.clientY, left: viewport.scrollLeft, top: viewport.scrollTop };
			viewport.classList.add("is-panning");
			viewport.setPointerCapture(event.pointerId);
		});
		viewport.addEventListener("pointermove", event => {
			if (!pan || event.pointerId !== pan.id) return;
			viewport.scrollLeft = pan.left - (event.clientX - pan.x);
			viewport.scrollTop = pan.top - (event.clientY - pan.y);
		});
		const stopPan = (event: PointerEvent) => {
			if (!pan || event.pointerId !== pan.id) return;
			pan = undefined;
			viewport.classList.remove("is-panning");
		};
		viewport.addEventListener("pointerup", stopPan);
		viewport.addEventListener("pointercancel", stopPan);
		viewport.addEventListener("lostpointercapture", () => { pan = undefined; viewport.classList.remove("is-panning"); });

		// Only move cards and paths on resize so selection and focused controls survive.
		function measure() {
			if (!expanded) return;
			const height = cards.get(expanded.nodeId)!.offsetHeight;
			if (!(height > 0) || height === expanded.height) return;
			expanded.height = height;
			layout = calculate();
			position();
		}
		if (expanded) {
			const card = cards.get(expanded.nodeId)!;
			measure();
			const win = doc.defaultView;
			if (win) {
				let frame = 0;
				const schedule = () => {
					if (!frame) frame = win.requestAnimationFrame(() => {
						frame = 0;
						if (card.offsetHeight === expanded.height) return;
						measure();
						if (this.overview?.fit) centerMap();
					});
				};
				const observer = new win.ResizeObserver(schedule);
				observer.observe(card);
				this.renderer!.register(() => { observer.disconnect(); win.cancelAnimationFrame(frame); });
			}
		}
		viewport.scrollLeft = c.ui.mapX;
		viewport.scrollTop = c.ui.mapY;
		const selected = layout.nodes.find(n => n.id === c.ui.selectedId);
		if (selected && (this.focusMap || this.mapSelection !== undefined && this.mapSelection !== c.ui.selectedId)) {
			const x = selected.x * c.ui.zoom, y = selected.y * c.ui.zoom;
			const width = selected.width * c.ui.zoom, height = selected.height * c.ui.zoom;
			if (layout.width * c.ui.zoom <= viewport.clientWidth) viewport.scrollLeft = 0;
			else if (this.focusMap || x < viewport.scrollLeft || x + width > viewport.scrollLeft + viewport.clientWidth)
				viewport.scrollLeft = Math.max(0, x - Math.max(12, (viewport.clientWidth - width) / 2));
			if (layout.height * c.ui.zoom <= viewport.clientHeight) viewport.scrollTop = 0;
			else if (this.focusMap || y < viewport.scrollTop || y + height > viewport.scrollTop + viewport.clientHeight)
				viewport.scrollTop = Math.max(0, y - Math.max(12, (viewport.clientHeight - height) / 2));
			c.ui.mapX = viewport.scrollLeft; c.ui.mapY = viewport.scrollTop;
		}
		this.mapSelection = c.ui.selectedId; this.focusMap = false;
		viewport.onscroll = saveScroll;
		if (refit || this.overview?.fit) fitMap();
	}
}

/** Restores workspaces that still contain a standalone map tab. */
export class TopicStudyView extends ItemView {
	private readonly panel: TopicStudyPanel;
	private passage?: TopicPassage;
	private passageTopic = "";
	private restoring: Promise<void> = Promise.resolve();
	private closed = false;
	constructor(leaf: WorkspaceLeaf, host: TopicStudyHost) {
		super(leaf);
		this.panel = new TopicStudyPanel(this.app, this.contentEl, host, {
			back: () => host.activateLearningSpace({ kind: "topic", screen: "home" }),
			editRoute: () => host.activateLearningSpace({ kind: "topic", screen: "route", sessionId: this.controller.topicId }),
			source: () => ({ passage: this.passageTopic === this.controller.topicId ? this.passage : undefined }),
		});
	}
	get controller(): TopicStudyController { return this.panel.controller; }
	getViewType(): string { return TOPIC_STUDY_VIEW_TYPE; }
	getDisplayText(): string { return "学习导图"; }
	getIcon(): string { return "git-fork"; }
	getState(): Record<string, unknown> { return { ...this.panel.getState(), passage: this.passage, passageTopic: this.passageTopic }; }
	async setState(raw: unknown): Promise<void> {
		const state = raw as { passage?: TopicPassage; passageTopic?: string } | undefined;
		this.restoring = this.restoring.catch(() => undefined).then(async () => {
			if (this.closed) return;
			this.passage = state?.passage;
			this.passageTopic = state?.passageTopic || "";
			await this.panel.restore(raw, true);
			this.panel.render();
		});
		await this.restoring;
	}
	async openStudy(topicId: string, route: string, passage?: TopicPassage): Promise<void> {
		await this.restoring;
		if (this.closed || this.controller.busy) return;
		const blocked = this.controller.hasDrafts && (this.controller.topicId !== topicId || this.controller.route !== route);
		if (!blocked && (passage || topicId !== this.passageTopic)) { this.passage = passage; this.passageTopic = topicId; }
		await this.panel.open(topicId, route);
	}
	async onOpen(): Promise<void> { this.panel.render(); }
	async onClose(): Promise<void> { this.closed = true; this.panel.dispose(); this.contentEl.empty(); }
}
