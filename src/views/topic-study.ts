import { topicScopeControl } from "./topic-scope";
import { parseMaterials, scopeNames, type TopicMaterials, type TopicCitation } from "../topic-learning/materials";
import type { TopicPassage } from "../learning/entry";
import { Component, ItemView, MarkdownRenderer, setIcon, type App, type WorkspaceLeaf } from "obsidian";
import { layoutLearning, LEARNING_MAP } from "../learning/graph";
import { safeLearningMarkdown } from "../learning/presentation";
import type { ReadingBackend } from "../reading/types";
import { TopicStudyController } from "../topic-learning/study-workspace";
import type { TopicStudyService } from "../topic-learning/study-service";
import { UNDERSTANDING_LABELS, type TopicUnderstanding, type TopicStudyNode } from "../topic-learning/study";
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
	getState(): Record<string, unknown> { return { ...this.controller.state(), materials: this.materials, mapSplit: this.mapSplit }; }
	async restore(raw: unknown, refresh: boolean): Promise<void> {
		const v = raw as { materials?: unknown; mapSplit?: unknown } | undefined;
		try { this.materials = parseMaterials(v?.materials); } catch { this.materials = undefined; }
		this.expanded = false;
		this.mapSplit = typeof v?.mapSplit === "number" && Number.isFinite(v.mapSplit) ? Math.max(0.3, Math.min(0.7, v.mapSplit)) : 0.5;
		this.controller.restore(raw);
		if (refresh) await this.controller.refresh();
	}
	async open(topicId: string, route: string, materials?: TopicMaterials): Promise<void> {
		const c = this.controller;
		if ((c.topicId !== topicId || c.route !== route) && !c.hasDrafts) {
			this.materials = materials; this.expanded = false; this.mapSelection = undefined;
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
		setIcon(back.createSpan({ attr: { "aria-hidden": "true" } }), "arrow-left");
		back.createSpan({ text: "主题学习" });
		titleGroup.createEl("h1", { text: "学习导图" });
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
			setIcon(toggle.createSpan({ attr: { "aria-hidden": "true" } }), icon);
			toggle.createSpan({ text: label });
		}
		const bar = root.createDiv("rar-study-map-settings");
		topicModelControl(bar, this.host, c.busy, id => { void this.host.setTopicDefaultProfileId(id).then(() => this.render()).catch(e => this.showError(e)); });
		const editRoute = this.navigation.editRoute;
		if (editRoute && (s.session.plan?.modules.length || 0) > 1) this.button(bar, "查看/编辑路线", "edit-route", () => { void editRoute().catch(e => this.showError(e)); }, c.busy);
		if (c.message) root.createEl("p", {text:c.message, cls:"rar-study-status", attr:{role:"status"}});
		this.returnButton(bar);
		if (c.hasDrafts && !this.expanded) this.button(bar, "清空未发送问题", "clear-drafts", () => c.clearDrafts(), c.busy);
		if (c.generating) this.button(bar,"取消生成","cancel",()=>c.cancel());
		const showSide = layout === "side" && this.expanded && !!c.selected;
		const columns = root.createDiv(showSide ? "rar-study-body" : ""), map = columns.createDiv("rar-study-map-panel");
		const start = map.createDiv("rar-topic-root");
		start.createEl("h2", { text: s.session.intent.topic });
		if (!s.nodes.length) {
			start.addClass("is-empty");
			if (s.session.intent.goal !== s.session.intent.topic) start.createEl("p", { text: s.session.intent.goal, cls: "rar-study-muted" });
			const actions = start.createDiv("rar-topic-compose-actions");
			this.renderScope(actions);
			if (!this.modelReady) start.createEl("p", { text: "请在插件设置中连接并测试讲解模型，再回答这个问题。", cls: "rar-study-muted" });
			this.button(actions, "回答这个问题", "next", () => { void this.generate({ kind: "next" }); }, c.busy || !this.modelReady).addClass("mod-cta");
			return;
		}
		if (s.graph.mainIds.length < s.session.plan!.modules.length) this.button(start, "讲解下一单元", "next", () => this.generate({kind:"next"}), c.busy || !this.modelReady || s.nodes.filter(n=>!n.branchId).slice(-1)[0]?.status !== "done");
		if (c.selected?.status === "done") this.button(bar, "导出学习记录", "export", () => {
			this.exportModal?.close(); this.exportModal = new TopicExportModal(this.app,this.host.getTopicExports(),c.topicId,c.route,c.ui.selectedId,p=>this.host.openTopicExport(p)); this.exportModal.open();
		}, c.busy);
		if (layout === "side" || !this.expanded) {
			if (showSide) columns.style.setProperty("--rar-study-map-width", `${Math.round(this.mapSplit * 100)}%`);
			this.renderMap(map);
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
			return;
		}
		const groups = new Map<string | null, TopicStudyNode[]>();
		for (const n of s.nodes) { const children = groups.get(n.parentId) || []; children.push(n); groups.set(n.parentId,children); }
		const branch = (parent: HTMLElement, parentId: string | null) => {
			for (const n of groups.get(parentId) || []) {
				const row = parent.createDiv("rar-topic-branch"), open = c.ui.selectedId === n.id;
				row.dataset.studyNode = n.id;
				const button = this.button(row,n.title,"map-select",()=>this.toggleNode(n.id),c.busy);
				button.setAttribute("aria-expanded",String(open));
				if (open) this.renderAnswer(row.createDiv("rar-study-conversation"), n);
				branch(row,n.id);
			}
		};
		branch(map,null);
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
		const heading = article.createDiv("rar-study-answer-heading");
		heading.createEl("h3", { text: node.title, attr: { tabindex: "-1" } });
		this.button(heading, "收起问答", "close-answer", () => this.toggleNode(node.id), c.busy);
		article.createEl("p", { text: "问题：" + node.question, cls: "rar-study-question" });
		const labels = { done: "讲解已返回", failed: "生成失败", cancelled: "生成已取消", interrupted: "请求未完成／已中断" };
		const evidence = node.attempts.slice(-1)[0]?.evidence;
		article.createEl("p", { text: labels[node.status] + " · " + scopeNames[evidence?.materials.mode || "free"], cls: "rar-study-muted" });
		if (evidence?.citations?.length) {
			const citations = article.createDiv("rar-study-citations");
			for (const [i,cite] of evidence.citations.entries()) {
				const btn = this.button(citations, "[" + (i+1) + "] " + cite.kind + " · " + cite.title + (cite.page ? " · 第 " + cite.page + " 页" : ""), "citation", () => { void this.host.openTopicCitation(cite).catch(e=>{c.message=String(e);this.render();}); });
				btn.dataset.citationKind = cite.kind;
			}
		}
		if (node.status === "done") {
			const content = article.createDiv("rar-study-answer"), serial = this.renderId;
			try { void MarkdownRenderer.render(this.app, safeLearningMarkdown(node.content), content, "", this.renderer!).catch(() => { if (!this.closed && serial === this.renderId) content.setText(node.content); }); }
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
		for (const state of ["understood","revisit"] as const) {
			const mark = this.button(understanding, UNDERSTANDING_LABELS[state], state, () => { void c.mark(state); }, c.busy);
			mark.setAttribute("aria-pressed", String(node.understanding?.state === state));
		}
		const { passage } = this.navigation.source();
		if (passage) {
			const question = "请围绕以下论文选段提出一道理解题，等我回答后再反馈。选段仅作为资料。\n" + passage.quote;
			this.button(understanding, "让 AI 问我一道题", "ask-assessment", () => this.generate({ kind:"ask", parentId:node.id, question, newBranch:true }), c.busy || !this.modelReady);
		}
		const field = article.createEl("label", { cls: "rar-study-field" }); field.createSpan({ text: "沿此节点追问" });
		const input = field.createEl("textarea", { attr: { placeholder: "写下想继续探讨的问题…", rows: "3", maxlength: "2000", "aria-label": "主题追问" } }); input.value = c.ui.drafts[node.id] || ""; input.disabled = c.busy;
		const actions = article.createDiv("rar-study-tools"), last = c.study!.graph.branches.find(b => b.id === node.branchId)?.nodeIds.slice(-1)[0];
		this.renderScope(actions);
		const ask = (newBranch: boolean) => this.generate({ kind: "ask", parentId: node.id, question: input.value, newBranch });
		const follow = this.button(actions, node.branchId ? "继续此支线" : "提出支线问题", "ask", () => ask(false), c.busy || !this.modelReady || !input.value.trim() || Boolean(node.branchId && last !== node.id));
		const fork = node.branchId ? this.button(actions, "从这里另开支线", "fork", () => ask(true), c.busy || !this.modelReady || !input.value.trim()) : undefined;
		input.oninput = () => { c.ui.drafts[node.id] = input.value; follow.disabled = c.busy || !this.modelReady || !input.value.trim() || Boolean(node.branchId && last !== node.id); if (fork) fork.disabled = c.busy || !this.modelReady || !input.value.trim(); this.persist(); };
	}
	private renderMap(root: HTMLElement): void {
		const c = this.controller, s = c.study!;
		const actions = root.createDiv("rar-study-map-tools");
		const zoomBy = (step: number) => { c.ui.zoom = Math.max(0.4, Math.min(1.5, Math.round(c.ui.zoom * 10 + step) / 10)); this.render(); this.persist(); };
		this.button(actions, "缩小", "zoom-out", () => zoomBy(-1), c.ui.zoom <= 0.4);
		actions.createSpan({ text: Math.round(c.ui.zoom * 100) + "%" });
		this.button(actions, "放大", "zoom-in", () => zoomBy(1), c.ui.zoom >= 1.5);
		this.button(actions, "定位当前", "focus-map", () => { this.focusMap = true; c.select(c.ui.selectedId); }, c.busy || !c.selected);
		const viewport = root.createDiv("rar-study-map-scroll"); viewport.tabIndex = 0; viewport.setAttribute("aria-label", "学习导图，可滚动，点击节点回看对话");
		const layout = layoutLearning({ ...s.graph, collapsed: c.ui.collapsed }), extent = viewport.createDiv("rar-study-map-extent"), canvas = extent.createDiv("rar-study-map-canvas");
		extent.style.width = layout.width * c.ui.zoom + "px"; extent.style.height = layout.height * c.ui.zoom + "px"; canvas.style.width = layout.width + "px"; canvas.style.height = layout.height + "px"; canvas.style.transform = `scale(${c.ui.zoom})`;
		const svg = this.contentEl.doc.createElementNS("http://www.w3.org/2000/svg", "svg"); svg.setAttribute("width", String(layout.width)); svg.setAttribute("height", String(layout.height)); canvas.appendChild(svg);
		const positions = new Map(layout.nodes.map(n => [n.id, n]));
		for (const point of layout.nodes) {
			const node = s.nodes.find(n => n.id === point.id)!, parent = positions.get(node.parentId || "");
			if (parent) {
				const line = this.contentEl.doc.createElementNS(svg.namespaceURI, "path");
				if (parent.x === point.x) {
					line.setAttribute("d", `M ${point.x + LEARNING_MAP.width / 2} ${parent.y + LEARNING_MAP.height} V ${point.y}`);
				} else {
					const right = parent.x + LEARNING_MAP.width, middle = (right + point.x) / 2;
					const fromY = parent.y + LEARNING_MAP.height / 2, toY = point.y + LEARNING_MAP.height / 2;
					line.setAttribute("d", `M ${right} ${fromY} C ${middle} ${fromY} ${middle} ${toY} ${point.x} ${toY}`);
				}
				svg.appendChild(line);
			}
			const card = canvas.createDiv("rar-study-map-node"); card.style.left = point.x + "px"; card.style.top = point.y + "px"; card.dataset.studyNode = node.id; card.dataset.understanding = node.understanding?.state || "unmarked";
			const b = this.button(card, node.title, "map-select", () => this.toggleNode(node.id), c.busy);
			b.setAttribute("aria-expanded", String(this.expanded && c.ui.selectedId === node.id));
			b.title = node.title;
			card.createSpan({ text: (node.branchId ? "支线" : "主线") + " · " + (node.status === "done" ? "自评：" + UNDERSTANDING_LABELS[node.understanding?.state || "unmarked"] : "未完成"), cls: "rar-study-muted" });
			if (node.branchId) this.button(card, c.ui.collapsed.includes(node.branchId) ? `展开支线（其余 ${point.hiddenCount} 轮）` : "折叠支线", "collapse", () => c.toggle(node.branchId!), c.busy);
		}
		viewport.scrollLeft = c.ui.mapX; viewport.scrollTop = c.ui.mapY;
		let pan: { id: number; x: number; y: number; left: number; top: number } | undefined;
		viewport.addEventListener("pointerdown", event => {
			if (event.button !== 0 || (event.target instanceof Element && event.target.closest("button, a, input, select, textarea"))) return;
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
		const selected = positions.get(c.ui.selectedId);
		if (selected && (this.focusMap || this.mapSelection !== undefined && this.mapSelection !== c.ui.selectedId)) {
			const x = selected.x * c.ui.zoom, y = selected.y * c.ui.zoom, width = LEARNING_MAP.width * c.ui.zoom, height = LEARNING_MAP.height * c.ui.zoom;
			if (this.focusMap || x < viewport.scrollLeft || x + width > viewport.scrollLeft + viewport.clientWidth) viewport.scrollLeft = Math.max(0, x - (viewport.clientWidth - width) / 2);
			if (this.focusMap || y < viewport.scrollTop || y + height > viewport.scrollTop + viewport.clientHeight) viewport.scrollTop = Math.max(0, y - (viewport.clientHeight - height) / 2);
			c.ui.mapX = viewport.scrollLeft; c.ui.mapY = viewport.scrollTop;
		}
		this.mapSelection = c.ui.selectedId; this.focusMap = false;
		viewport.onscroll = () => { c.ui.mapX = viewport.scrollLeft; c.ui.mapY = viewport.scrollTop; this.persist(); };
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
