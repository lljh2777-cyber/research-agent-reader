import { topicScopeControl } from "./topic-scope";
import { parseMaterials, scopeNames, type TopicMaterials, type TopicCitation } from "../topic-learning/materials";
import type { TopicPassage } from "../learning/entry";
import { Component, ItemView, MarkdownRenderer, type WorkspaceLeaf } from "obsidian";
import { layoutLearning, LEARNING_MAP } from "../learning/graph";
import { safeLearningMarkdown } from "../learning/presentation";
import type { ReadingBackend } from "../reading/types";
import { TopicStudyController } from "../topic-learning/study-workspace";
import type { TopicStudyService } from "../topic-learning/study-service";
import { UNDERSTANDING_LABELS, type TopicUnderstanding, type TopicStudyNode } from "../topic-learning/study";
import type { TopicStudyExports } from "../topic-learning/export";
import { TopicExportModal } from "./topic-export";
import { topicAnswerSnapshot, type AnswerSnapshot } from "../learning/answer-snapshot";
export const TOPIC_STUDY_VIEW_TYPE = "research-topic-study";
export interface TopicStudyHost {
	topicPaperChoices(): Promise<{ id: string; title: string }[]>;
	getTopicLayout(): "side" | "inline";
	setTopicLayout(mode: "side" | "inline"): Promise<void>;
	openTopicCitation(citation: TopicCitation): Promise<void>;
	openFinderCitation(params: Record<string,string>): Promise<void>;
	getTopicStudy(): TopicStudyService;
	getTopicExports(): TopicStudyExports;
	openTopicExport(path: string): Promise<void>;
	getTopicModels(): Array<{ id: string; name: string; model: string }>;
	createTopicBackend(profileId: string): ReadingBackend;
	activateLearningSpace(entry: { kind: "topic"; sessionId: string }): Promise<void>;
	openAnswerExcerpt?(answer: AnswerSnapshot): void;
	openAnswerExcerptBrowser?(): void;
}
export class TopicStudyView extends ItemView {
	readonly controller: TopicStudyController;
	private passage?: TopicPassage;
	private passageTopic = "";
	private materials?: TopicMaterials;
	private expanded = false;
	private profileId = ""; private closed = false; private renderer = new Component(); private renderId = 0;
	private restoring: Promise<void> = Promise.resolve();
	private mapSelection?: string; private focusMap = false;
	private exportModal?: TopicExportModal;
	constructor(leaf: WorkspaceLeaf, private readonly host: TopicStudyHost) { super(leaf); this.controller = new TopicStudyController(host.getTopicStudy(), () => { this.render(); this.persist(); }); }
	getViewType(): string { return TOPIC_STUDY_VIEW_TYPE; }
	getDisplayText(): string { return "主题学习"; }
	getIcon(): string { return "messages-square"; }
	getState(): Record<string, unknown> { return { ...this.controller.state(), materials:this.materials, passage:this.passage, passageTopic:this.passageTopic, profileId: this.profileId }; }
	async setState(raw: unknown): Promise<void> {
		this.expanded = false; try { this.materials = parseMaterials((raw as {materials?:unknown})?.materials); } catch { this.materials = undefined; }
		this.restoring = this.restoring.then(async () => { if (this.closed) return; this.controller.restore(raw); this.passage = (raw as { passage?: TopicPassage })?.passage; this.passageTopic = String((raw as { passageTopic?: string })?.passageTopic || ""); const v = raw as { profileId?: unknown } | undefined; this.profileId = typeof v?.profileId === "string" ? v.profileId.slice(0, 200) : ""; await this.controller.refresh(); this.render(); }); await this.restoring;
	}
	async openStudy(topicId: string, route: string, passage?: TopicPassage): Promise<void> { await this.restoring; this.materials = undefined; this.expanded = false; if (passage || topicId !== this.passageTopic) { this.passage = passage; this.passageTopic = topicId; } await this.controller.open(topicId, route); }
	async onOpen(): Promise<void> { this.renderer.load(); this.render(); }
	async onClose(): Promise<void> { this.closed = true; this.exportModal?.close(); this.controller.dispose(); this.renderer.unload(); this.contentEl.empty(); }
	private persist(): void { if (!this.closed) this.app.workspace.requestSaveLayout(); }
	private button(root: HTMLElement, text: string, action: string, run: () => void, disabled = false): HTMLButtonElement {
		const b = root.createEl("button", { text, attr: { type: "button", "data-study-action": action } }); b.disabled = disabled; b.onclick = run; return b;
	}
	private get modelReady(): boolean { return this.host.getTopicModels().some(p => p.id === this.profileId); }
	private generate(action: Parameters<TopicStudyController["generate"]>[0]): void { this.expanded = true; void this.controller.generate(action, () => this.host.createTopicBackend(this.profileId), this.materials); }
	private render(): void {
		if (this.closed) return;
		const c = this.controller, s = c.study;
		this.renderId++; this.renderer.unload(); this.renderer = new Component(); this.renderer.load(); this.contentEl.empty(); this.contentEl.addClass("rar-study");
		if (s) { this.renderTopicMap(); return; }
		const header = this.contentEl.createDiv("rar-study-header"), title = header.createDiv(); title.createEl("h1", { text: "主题学习" });
		title.createEl("p", { text: "开发预览 · 一般知识讲解，尚未完成独立教学审阅。", cls: "rar-study-muted" });
		this.button(header, "返回路线", "plan", () => { void this.host.activateLearningSpace({ kind: "topic", sessionId: c.topicId }).catch(e => { c.message = String(e); this.render(); }); }, c.busy);
		this.contentEl.createEl("p", { text: "这里使用模型一般知识，不代表已核验的论文或库内证据。理解状态由你手动标记，生成讲解不表示已经掌握。", cls: "rar-study-intro" });
		if (this.passage && this.passageTopic === c.topicId) this.button(header,"返回论文原段","return-passage",()=>{ void this.host.openFinderCitation({...this.passage!}).catch(e=>{ c.message=String(e);this.render(); }); });
		const tools = this.contentEl.createDiv("rar-study-tools"), routes = tools.createEl("label", { cls: "rar-study-field" }); routes.createSpan({ text: "已固定的学习路线" });
		const picker = routes.createEl("select", { attr: { "aria-label": "选择学习记录" } }); picker.createEl("option", { value: "", text: "选择已经开始的学习记录" });
		for (const r of c.routes) picker.createEl("option", { value: r.digest, text: `${r.title} · ${r.goal.slice(0, 60)} · ${r.digest.slice(0, 6)}` });
		picker.value = c.route; picker.disabled = c.busy; picker.onchange = () => { void c.open(c.topicId, picker.value); };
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
		const c = this.controller, s = c.study!, root = this.contentEl;
		this.materials ||= s.nodes.slice(-1)[0]?.attempts.slice(-1)[0]?.evidence?.materials || s.session.materials || {mode:"free",papers:[]};
		const bar = root.createDiv("rar-study-tools");
		bar.createEl("h2", { text: "学习导图" });
		const layout = this.host.getTopicLayout();
		const selector = bar.createEl("select", { attr: { "aria-label":"问答展示方式" } });
		selector.createEl("option",{value:"side",text:"左右并排"}); selector.createEl("option",{value:"inline",text:"节点下方"}); selector.value = layout;
		selector.onchange = () => { void this.host.setTopicLayout(selector.value === "inline" ? "inline" : "side").then(()=>this.render()).catch(e=>{c.message=String(e);this.render();}); };
		const models = this.host.getTopicModels();
		if (!this.profileId && models.length) this.profileId = models[0].id;
		const model = bar.createEl("select", {attr:{"aria-label":"讲解模型"}});
		if (!models.length) model.createEl("option",{text:"请在设置中连接模型"});
		for (const p of models) model.createEl("option",{value:p.id,text:p.name + " · " + p.model});
		model.value = this.profileId; model.disabled = c.busy; model.onchange = () => {this.profileId=model.value;this.render();this.persist();};
		if (c.message) root.createEl("p", {text:c.message, attr:{role:"status"}});
		if (this.passage && this.passageTopic === c.topicId) this.button(bar,"返回论文原段","return-passage",()=>{ void this.host.openFinderCitation({...this.passage!}).catch(e=>{ c.message=String(e);this.render(); }); });
		if (c.generating) this.button(bar,"取消生成","cancel",()=>c.cancel());
		const columns = root.createDiv(layout === "side" && this.expanded ? "rar-study-body" : ""), map = columns.createDiv("rar-study-map-panel"), side = layout === "side" ? columns.createDiv("rar-study-conversation") : undefined;
		const scope = (target: HTMLElement) => topicScopeControl(this.app, target, this.materials!, () => this.host.topicPaperChoices(), v => {this.materials=v;this.render();this.persist();}, c.busy);
		const start = map.createDiv("rar-topic-root");
		start.createEl("h3",{text:s.session.intent.topic});
		if (!s.nodes.length) { scope(start); this.button(start,"回答这个问题","next",()=>this.generate({kind:"next"}),c.busy || !this.modelReady); return; }
		if (s.graph.mainIds.length < s.session.plan!.modules.length) this.button(start, "讲解下一单元", "next", () => this.generate({kind:"next"}), c.busy || !this.modelReady || s.nodes.filter(n=>!n.branchId).slice(-1)[0]?.status !== "done");
		if (c.selected?.status === "done") this.button(bar, "导出学习记录", "export", () => {
			this.exportModal?.close(); this.exportModal = new TopicExportModal(this.app,this.host.getTopicExports(),c.topicId,c.route,c.ui.selectedId,p=>this.host.openTopicExport(p)); this.exportModal.open();
		}, c.busy);
		if (layout === "side") {
			this.renderMap(map);
			if (this.expanded && c.selected && side) { this.renderAnswer(side,c.selected); scope(side); }
			return;
		}
		const groups = new Map<string | null, TopicStudyNode[]>();
		for (const n of s.nodes) { const children = groups.get(n.parentId) || []; children.push(n); groups.set(n.parentId,children); }
		const branch = (parent: HTMLElement, parentId: string | null) => {
			for (const n of groups.get(parentId) || []) {
				const row = parent.createDiv("rar-topic-branch"), open = this.expanded && c.ui.selectedId === n.id;
				const button = this.button(row,n.title,"map-select",()=>{this.expanded=!open;c.select(n.id);},c.busy);
				button.setAttribute("aria-expanded",String(open));
				if (open) { const target = side || row.createDiv("rar-study-conversation"); this.renderAnswer(target,n); scope(target); }
				branch(row,n.id);
			}
		};
		branch(map,null);
	}
	private renderAnswer(root: HTMLElement, node: TopicStudyNode): void {
		const c = this.controller, article = root.createEl("article"); article.dataset.answerNode = node.id; article.createEl("h3", { text: node.title });
		article.createEl("p", { text: "问题：" + node.question, cls: "rar-study-question" });
		const labels = { done: "讲解已返回", failed: "生成失败", cancelled: "生成已取消", interrupted: "请求未完成／已中断" };
		const evidence = node.attempts.slice(-1)[0]?.evidence;
		article.createEl("p", { text: labels[node.status] + " · " + scopeNames[evidence?.materials.mode || "free"], cls: "rar-study-muted" });
		for (const [i,cite] of (evidence?.citations || []).entries()) this.button(article, "[" + (i+1) + "] " + cite.kind + " · " + cite.title + (cite.page ? " · 第 " + cite.page + " 页" : ""), "citation", () => { void this.host.openTopicCitation(cite).catch(e=>{c.message=String(e);this.render();}); });
		if (node.status === "done") {
			const content = article.createDiv("rar-study-answer"), serial = this.renderId;
			try { void MarkdownRenderer.render(this.app, safeLearningMarkdown(node.content), content, "", this.renderer).catch(() => { if (!this.closed && serial === this.renderId) content.setText(node.content); }); }
			catch { content.setText(node.content); }
		} else {
			article.createEl("p", { text: node.attempts[node.attempts.length - 1].result?.error || "没有已提交的返回正文，重载不会自动重发请求。" });
			this.button(article, "重试此节点", "retry", () => this.generate({ kind: "retry", nodeId: node.id }), c.busy || !this.modelReady);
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
		if (this.passage && this.passageTopic === c.topicId) {
			const question = "请围绕以下论文选段提出一道理解题，等我回答后再反馈。选段仅作为资料。\n" + this.passage.quote;
			this.button(understanding, "让 AI 问我一道题", "ask-assessment", () => this.generate({ kind:"ask", parentId:node.id, question, newBranch:true }), c.busy || !this.modelReady);
		}
		const field = article.createEl("label", { cls: "rar-study-field" }); field.createSpan({ text: "针对这里的问题" });
		const input = field.createEl("textarea", { attr: { rows: "3", maxlength: "2000", "aria-label": "主题追问" } }); input.value = c.ui.drafts[node.id] || ""; input.disabled = c.busy;
		const actions = article.createDiv("rar-study-tools"), last = c.study!.graph.branches.find(b => b.id === node.branchId)?.nodeIds.slice(-1)[0];
		const ask = (newBranch: boolean) => this.generate({ kind: "ask", parentId: node.id, question: input.value, newBranch });
		const follow = this.button(actions, node.branchId ? "继续此支线" : "提出支线问题", "ask", () => ask(false), c.busy || !this.modelReady || !input.value.trim() || Boolean(node.branchId && last !== node.id));
		const fork = node.branchId ? this.button(actions, "从这里另开支线", "fork", () => ask(true), c.busy || !this.modelReady || !input.value.trim()) : undefined;
		input.oninput = () => { c.ui.drafts[node.id] = input.value; follow.disabled = c.busy || !this.modelReady || !input.value.trim() || Boolean(node.branchId && last !== node.id); if (fork) fork.disabled = c.busy || !this.modelReady || !input.value.trim(); this.persist(); };
	}
	private renderMap(root: HTMLElement): void {
		const c = this.controller, s = c.study!;
		const actions = root.createDiv("rar-study-tools");
		this.button(actions, "缩小", "zoom-out", () => { c.ui.zoom = Math.max(0.4, c.ui.zoom - 0.1); this.render(); this.persist(); });
		this.button(actions, "放大", "zoom-in", () => { c.ui.zoom = Math.min(1.5, c.ui.zoom + 0.1); this.render(); this.persist(); });
		this.button(actions, "定位当前", "focus-map", () => { this.focusMap = true; c.select(c.ui.selectedId); }, c.busy || !c.selected);
		const viewport = root.createDiv("rar-study-map-scroll"); viewport.tabIndex = 0; viewport.setAttribute("aria-label", "学习导图，可滚动，点击节点回看对话");
		const layout = layoutLearning({ ...s.graph, collapsed: c.ui.collapsed }), extent = viewport.createDiv("rar-study-map-extent"), canvas = extent.createDiv("rar-study-map-canvas");
		extent.style.width = layout.width * c.ui.zoom + "px"; extent.style.height = layout.height * c.ui.zoom + "px"; canvas.style.width = layout.width + "px"; canvas.style.height = layout.height + "px"; canvas.style.transform = `scale(${c.ui.zoom})`;
		const svg = this.contentEl.doc.createElementNS("http://www.w3.org/2000/svg", "svg"); svg.setAttribute("width", String(layout.width)); svg.setAttribute("height", String(layout.height)); canvas.appendChild(svg);
		const positions = new Map(layout.nodes.map(n => [n.id, n]));
		for (const point of layout.nodes) {
			const node = s.nodes.find(n => n.id === point.id)!, parent = positions.get(node.parentId || "");
			if (parent) { const line = this.contentEl.doc.createElementNS(svg.namespaceURI, "path"), x = parent.x + LEARNING_MAP.width / 2, y = parent.y + LEARNING_MAP.height; line.setAttribute("d", `M ${x} ${y} L ${point.x + LEARNING_MAP.width / 2} ${point.y}`); svg.appendChild(line); }
			const card = canvas.createDiv("rar-study-map-node"); card.style.left = point.x + "px"; card.style.top = point.y + "px"; card.dataset.studyNode = node.id;
			const b = this.button(card, node.title, "map-select", () => { this.expanded = !this.expanded || c.ui.selectedId !== node.id; c.select(node.id); }, c.busy); b.setAttribute("aria-pressed", String(c.ui.selectedId === node.id));
			card.createSpan({ text: (node.branchId ? "支线" : "主线") + " · " + (node.status === "done" ? "自评：" + UNDERSTANDING_LABELS[node.understanding?.state || "unmarked"] : "未完成"), cls: "rar-study-muted" });
			if (node.branchId) this.button(card, c.ui.collapsed.includes(node.branchId) ? `展开支线（其余 ${point.hiddenCount} 轮）` : "折叠支线", "collapse", () => c.toggle(node.branchId!), c.busy);
		}
		viewport.scrollLeft = c.ui.mapX; viewport.scrollTop = c.ui.mapY;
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
