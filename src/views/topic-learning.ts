import { topicScopeControl } from "./topic-scope";
import { TopicReviewPanel } from "./topic-review";
import { parseMaterials, parseTopicFileRef, scopeNames, type TopicMaterials } from "../topic-learning/materials";
import type { LearningEntry, TopicLearningEntry, TopicPassage } from "../learning/entry";
import { ItemView, Notice, setIcon, type WorkspaceLeaf } from "obsidian";
import type { TopicLearningService } from "../topic-learning/service";
import type { TopicPlanPaper, TopicPlanPreview, TopicPlanOrigin } from "../topic-learning/types";
import { restoreTopicDraft, TopicWorkspaceController, type TopicFilter } from "../topic-learning/workspace";
import { openTopicSource, topicModelControl, topicSendStatus, attachTopicComposerExtras, TopicStudyPanel, type TopicPendingImage, type TopicStudyHost } from "./topic-study";

export const TOPIC_LEARNING_VIEW_TYPE = "research-topic-learning";
let homeDate: Intl.DateTimeFormat | undefined, routeDate: Intl.DateTimeFormat | undefined;
export interface TopicLearningHost extends TopicStudyHost {
	getTopicLearning(): TopicLearningService;
	previewTopicPapers(scope: TopicMaterials, signal: AbortSignal): Promise<TopicPlanPreview[]>;
	activateLearningSpace(entry?: LearningEntry): Promise<void>;
}

type TopicScreen = NonNullable<TopicLearningEntry["screen"]>;
const freeMaterials = (): TopicMaterials => ({ mode: "free", papers: [] });

export class TopicLearningView extends ItemView {
	readonly controller: TopicWorkspaceController;
	private readonly map: TopicStudyPanel;
	private paintHistory?: () => void;
	private review?: TopicReviewPanel;
	private screen: TopicScreen = "home";
	private question = "";
	private contextTitle = "";
	private contextTopic = "";
	private origin = "";
	private materials = freeMaterials();
	private opening = false;
	private focusQuestion = false;
	private passage?: TopicPassage;
	private query = "";
	private filter: TopicFilter = "all";
	private pendingImages: TopicPendingImage[] = [];
	private requestWeb = false;
	private backgroundTopic = "";
	private closed = false;
	private restoring: Promise<void> = Promise.resolve();
	constructor(leaf: WorkspaceLeaf, private readonly host: TopicLearningHost) {
		super(leaf);
		this.controller = new TopicWorkspaceController(host.getTopicLearning(), () => {
			if (this.screen === "map") return;
			if (this.controller.loadingTotal) { this.paintHistory?.(); return; }
			this.render(); this.persist();
		}, host.getTopicStudy().store, this.app);
		this.map = new TopicStudyPanel(this.app, this.contentEl, host, {
			back: () => this.showHome(),
			editRoute: () => this.navigate(() => this.openRoute(this.studyController.topicId), true),
			source: () => this.contextTopic === this.studyController.topicId ? this.source : {},
			visible: () => this.screen === "map",
			backgroundChanged: () => {
				if (this.screen === "home" && this.backgroundTopic) {
					this.updateBackgroundActivity(); this.render();
				}
			},
		});
	}
	get studyController() { return this.map.controller; }
	revealStudyNode(topicId: string, route: string, nodeId: string): void {
		const c = this.studyController;
		if (this.screen !== "map" || c.busy || c.topicId !== topicId || c.route !== route || !c.study?.nodes.some(n => n.id === nodeId)) throw new Error("当前导图已切换，请从摘录重新打开");
		this.map.revealNode(nodeId);
	}
	getViewType(): string { return TOPIC_LEARNING_VIEW_TYPE; }
	getDisplayText(): string { return "主题学习"; }
	getIcon(): string { return "route"; }
	getState(): Record<string, unknown> {
		return { screen: this.screen, question: this.question, contextTitle: this.contextTitle, contextTopic: this.contextTopic,
			materials: this.materials, origin: this.origin, passage: this.passage, draft: structuredClone(this.controller.draft), study: this.map.getState(), query: this.query };
	}
	async setState(raw: unknown): Promise<void> {
		const state = raw as { screen?: unknown; deferHistory?: boolean; question?: unknown; contextTitle?: string; contextTopic?: string; origin?: string; passage?: TopicPassage; materials?: unknown; draft?: unknown; study?: unknown; query?: unknown } | undefined;
		this.restoring = this.restoring.catch(() => undefined).then(async () => {
			if (this.closed) return;
			this.closeReview();
			try { this.materials = parseMaterials(state?.materials); } catch { this.materials = freeMaterials(); }
			this.passage = state?.passage;
			this.origin = typeof state?.origin === "string" ? state.origin : "";
			this.contextTitle = typeof state?.contextTitle === "string" ? state.contextTitle : "";
			const draft = restoreTopicDraft(state?.draft);
			const screen = state?.screen;
			this.setScreen(screen === "map" || screen === "route" || screen === "home" ? screen : draft.id || draft.plan ? "route" : "home");
			this.contextTopic = typeof state?.contextTopic === "string" ? state.contextTopic : draft.id;
			this.question = typeof state?.question === "string" ? state.question.slice(0, 500) : this.screen === "home" ? (draft.intent.goal || draft.intent.topic).slice(0, 500) : "";
			this.query = typeof state?.query === "string" ? state.query.slice(0, 160) : "";
			this.controller.setDraft(!screen && this.screen === "home" ? undefined : draft, false);
			// A restored map paints itself when its route is verified.
			if (this.screen === "map") {
				this.paintHistory = undefined;
				this.contentEl.dataset.topicScreen = "map";
				this.contentEl.removeClass("rar-topic");
			}
			await this.map.restore(state?.study, this.screen === "map");
			if (this.screen === "map" && this.studyController.topicId) return;
			if (this.screen !== "map" && !(this.screen === "home" && state?.deferHistory)) await this.controller.refresh();
			else this.render();
		}); await this.restoring;
	}
	async applyEntry(entry: TopicLearningEntry, confirmedRevision?: string): Promise<void> {
		await this.restoring;
		if (this.closed) return;
		const incomingContext = entry.subject !== undefined || entry.contextTitle !== undefined || entry.materials !== undefined || entry.origin !== undefined || entry.passage !== undefined;
		if (!incomingContext && !entry.sessionId && !entry.screen && !entry.route) return;
		if (this.review?.hasDraft) { new Notice("复习中有尚未核对的作答，请先核对或返回主题首页。"); return; }
		if (this.busy || this.controller.dirty || this.studyController.hasDrafts) {
			new Notice(this.busy ? "主题学习正在处理当前任务，请完成或取消后再切换。" : this.controller.dirty ? "请先保存或恢复当前路线修改，再切换主题。" : "当前导图有未发送的问题、附图或联网选择，请先发送或清空。");
			return;
		}
		if (incomingContext && this.protectHomeDraft()) return;
		this.closeReview();
		if (!entry.sessionId && entry.screen === "home") {
			if (incomingContext) this.applyContext(entry);
			this.focusQuestion = incomingContext;
			await this.showHome();
			return;
		}
		await this.navigate(async () => {
			if (entry.sessionId) {
				await this.openSavedSession(entry.sessionId, entry.screen, entry.route, confirmedRevision, incomingContext ? entry : undefined);
				return;
			}
			if ((entry.screen === "map" || entry.screen === undefined && entry.route !== undefined) && this.studyController.topicId) {
				const { topicId, route } = this.studyController;
				await this.openMap(topicId, entry.route ?? route, undefined, incomingContext ? entry : undefined);
				return;
			}
			if (incomingContext) this.applyContext(entry);
			if (entry.screen === "route") await this.beginRoute();
			else await this.showHome();
			this.focusQuestion = this.screen === "home" && incomingContext;
		});
	}
	private get busy(): boolean { return this.opening || this.controller.busy || this.studyController.busy || !!this.review?.busy; }
	private get readingCatalogOnly(): boolean {
		return this.controller.phase === "loading" && this.controller.loadingTotal > 0 && !this.opening && !this.studyController.busy && !this.review;
	}
	private closeReview(): void {
		if (!this.review) return;
		this.review.dispose(); this.review = undefined; this.contentEl.scrollTop = 0;
	}
	private get source() {
		const file = this.materials.mode === "selected" && this.materials.papers.length === 1 ? parseTopicFileRef(this.materials.papers[0]) : undefined;
		return { origin: this.origin || file, passage: this.passage };
	}
	private get hasHomeDraft(): boolean {
		return !!this.question.trim() || !!this.pendingImages.length || this.requestWeb;
	}
	private protectHomeDraft(): boolean {
		if (!this.hasHomeDraft) return false;
		new Notice("主题首页有未发送的问题、附图或联网选择。请先发送或清空首页草稿，再切换。");
		return true;
	}
	private clearHomeDraft(): void {
		this.question = ""; this.pendingImages = []; this.requestWeb = false;
	}
	private applyContext(entry?: TopicLearningEntry, topicId = ""): void {
		const materials = entry?.materials ? parseMaterials(entry.materials) : freeMaterials();
		this.contextTitle = entry?.contextTitle || "";
		this.contextTopic = topicId;
		this.origin = entry?.origin || "";
		this.passage = entry?.passage;
		this.materials = materials;
		this.clearHomeDraft();
		this.question = entry?.subject?.slice(0, 500) || "";
	}
	private setScreen(screen: TopicScreen): void {
		if (this.screen === screen) return;
		if (this.screen === "map") this.map.hide();
		if (this.screen === "route") this.controller.preview = undefined;
		this.screen = screen;
		this.contentEl.scrollTop = 0;
	}
	private updateBackgroundActivity(): void {
		const task = this.studyController;
		if (!task.busy && this.backgroundTopic === task.topicId && task.study) this.controller.recordActivity(task.study, task.lastActivity);
	}
	private async showHome(): Promise<void> {
		this.backgroundTopic = this.studyController.generating ? this.studyController.topicId : "";
		this.setScreen("home");
		if (this.controller.loadingTotal) {
			// An early-opened map can change while other topics are still being checked.
			const task = this.studyController;
			if (!task.busy && task.study) this.controller.recordActivity(task.study, task.lastActivity);
			this.render();
		}
		await this.controller.refresh();
		// The refresh already rendered the final page. A background answer may have arrived during the scan.
		if (this.backgroundTopic && !this.studyController.busy) {
			this.updateBackgroundActivity();
			this.render(); this.persist();
		}
	}
	private async beginRoute(): Promise<void> {
		if (!this.controller.dirty) {
			await this.controller.select("", true);
			this.contextTopic = "";
			this.controller.setDraft({ intent: { topic: this.question.trim().slice(0, 160), goal: this.question.trim(), background: "" } });
		}
		this.setScreen("route");
	}
	private async openRoute(id: string, context?: TopicLearningEntry): Promise<void> {
		if (id !== this.contextTopic && this.protectHomeDraft()) return;
		const c = this.controller;
		await c.ensureCatalog();
		if (this.closed) return;
		if (c.draft.id !== id || !c.dirty) {
			await c.select(id);
			if (c.draft.id !== id) return;
		}
		if (context || this.contextTopic !== id) this.applyContext(context, id);
		this.setScreen("route");
	}
	private async openSavedSession(id: string, screen?: TopicScreen, route?: string, revision?: string, context?: TopicLearningEntry): Promise<void> {
		if (screen === "home") {
			if (context) this.applyContext(context, id);
			await this.showHome(); return;
		}
		if (screen === "route") { await this.openRoute(id, context); return; }
		if (route === undefined && !revision) {
			const history = await this.host.getTopicLearning().store.read(id);
			if (history.current?.session.confirmation && !history.errors.length) revision = history.current.digest;
			else if (screen === "map") route = "";
			else { await this.openRoute(id, context); return; }
		}
		await this.openMap(id, route, revision, context);
	}
	private async openMap(id: string, route?: string, revision?: string, context?: TopicLearningEntry): Promise<void> {
		if (id !== this.contextTopic && this.protectHomeDraft()) return;
		const pinned = route ?? (revision ? await this.host.getTopicStudy().start(id, revision) : "");
		if (this.closed) return;
		if (context) this.applyContext(context, id);
		else if (id !== this.contextTopic) this.applyContext(undefined, id);
		this.setScreen("map");
		await this.map.open(id, pinned, context?.materials);
	}
	async onOpen(): Promise<void> { this.render(); }
	async onClose(): Promise<void> { this.closed = true; this.paintHistory = undefined; this.closeReview(); this.controller.dispose(); this.map.dispose(); this.contentEl.empty(); }
	private persist(): void { if (!this.closed) this.app.workspace.requestSaveLayout(); }
	private button(parent: HTMLElement, text: string, action: string, run: () => void, disabled = false): HTMLButtonElement {
		const b = parent.createEl("button", { text, attr: { type: "button", "data-topic-action": action } }); b.disabled = disabled; b.onclick = run; return b;
	}
	private field(parent: HTMLElement, text: string, key: string, value: string, max: number, update: (text: string) => void, multiline = false, disabled = false): void {
		const label = parent.createEl("label", { cls: "rar-topic-field" }); label.createSpan({ text });
		const input = multiline ? label.createEl("textarea", { attr: { rows: "3" } }) : label.createEl("input", { type: "text" });
		input.value = value; input.maxLength = max; input.dataset.topicField = key; input.disabled = disabled;
		let composing = false;
		input.addEventListener("compositionstart", () => { composing = true; });
		const onInput = () => {
			update(input.value);
			if (key !== "history-search") this.refreshDraftControls();
			else if (!composing) this.paintHistory?.();
			this.persist();
		};
		input.addEventListener("compositionend", () => { composing = false; onInput(); });
		input.oninput = onInput;
	}
	/** Keep input elements alive while typing, including IME composition and native undo history. */
	private refreshDraftControls(): void {
		const c = this.controller, root = this.contentEl;
		const disable = (action: string, disabled: boolean) => root.querySelectorAll<HTMLButtonElement>(`[data-topic-action="${action}"]`).forEach(b => { b.disabled = disabled; });
		const { dirty, intentDirty, editable } = c;
		const intent = c.draft.intent, resets = intentDirty && Boolean(c.draft.plan || c.current?.session.plan);
		const saveIntent = root.querySelector<HTMLButtonElement>('[data-topic-action="save-intent"]');
		saveIntent?.setText(resets ? "保存目标并重置路线" : "保存目标");
		disable("save-intent", !editable || !intentDirty || !intent.topic.trim() || !intent.goal.trim());
		const resetHint = root.querySelector<HTMLElement>("[data-topic-reset-hint]"); if (resetHint) resetHint.hidden = !resets;
		const discard = root.querySelector<HTMLButtonElement>('[data-topic-action="discard"]'); if (discard) { discard.hidden = !dirty && !c.stale; discard.disabled = c.busy; }
		disable("save-plan", !this.canSaveRoute(dirty, intentDirty));
		disable("confirm", !editable || dirty || !!c.preview || !c.current?.session.plan || Boolean(c.current?.session.confirmation));
		disable("study", !editable || dirty || !c.current?.session.confirmation || this.studyController.hasDrafts);
		disable("generate", !editable || dirty || Boolean(c.current?.session.confirmation) || !this.map.modelReady);
		disable("plan-preview", !editable || dirty || Boolean(c.current?.session.confirmation));
		disable("plan-send", !this.canSendPlan(dirty));
		disable("add-unit", !editable || intentDirty || (c.draft.plan?.modules.length || 0) >= 12);
		disable("copy-revision", c.busy || dirty); disable("copy-draft", c.busy || !intent.topic.trim() || !intent.goal.trim());
		const hint = root.querySelector<HTMLElement>("[data-topic-dirty-hint]"); if (hint) hint.hidden = !dirty;
		const cards = new Map([...root.querySelectorAll<HTMLElement>("[data-unit-id]")].map(card => [card.dataset.unitId, card]));
		const disabled = !editable || intentDirty;
		for (const [index, unit] of (c.draft.plan?.modules || []).entries()) {
			const card = cards.get(unit.id); if (!card) continue;
			card.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLFieldSetElement>("input,textarea,fieldset").forEach(el => { el.disabled = disabled; });
			card.querySelectorAll<HTMLButtonElement>("button").forEach(b => { b.disabled = disabled || b.dataset.topicAction === "up" && index === 0 || b.dataset.topicAction === "down" && index === c.draft.plan!.modules.length - 1; });
			for (const check of card.querySelectorAll<HTMLInputElement>("[data-prerequisite]")) {
				const label = check.parentElement?.querySelector("span"); if (label) label.textContent = c.draft.plan!.modules.find(m => m.id === check.dataset.prerequisite)?.title || "未命名单元";
			}
		}
	}
	private render(): void {
		if (this.closed) return;
		this.paintHistory = undefined;
		if (this.review) { this.review.render(); return; }
		this.contentEl.dataset.topicScreen = this.screen;
		if (this.screen === "map") {
			this.contentEl.removeClass("rar-topic");
			this.map.render(); return;
		}
		const active = this.contentEl.doc.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
		const field = active?.dataset?.topicField, start = active?.selectionStart, end = active?.selectionEnd, scroll = this.contentEl.scrollTop;
		this.contentEl.empty(); this.contentEl.removeClass("rar-study"); this.contentEl.addClass("rar-topic");
		if (this.screen === "home") this.renderHome();
		else this.renderRoute();
		if (field) {
			const next = [...this.contentEl.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-topic-field]")].find(el => el.dataset.topicField === field);
			if (next && !next.disabled) { next.focus({ preventScroll: true }); if (start != null && end != null) next.setSelectionRange(start, end); }
		}
		this.contentEl.scrollTop = scroll;
	}
	private reportError(error: unknown): void {
		const status = this.screen === "map" ? this.studyController : this.controller;
		status.message = error instanceof Error ? error.message : String(error);
		this.render();
	}
	private renderContext(home: HTMLElement): void {
		if (!this.contextTitle && !this.origin && !this.passage && this.materials.mode !== "selected") return;
		const card = home.createEl("section", { cls: "rar-topic-context" });
		const source = this.source, filename = (source.passage?.source || source.origin)?.split("/").pop();
		const title = this.contextTitle || filename || `已选 ${this.materials.papers.length} 篇文献`;
		const open = () => { void openTopicSource(this.host, source).catch(e => this.reportError(e)); };
		if (source.passage || source.origin) this.button(card, title, "context-source", open).addClass("rar-topic-context-title");
		else card.createEl("strong", { text: title, cls: "rar-topic-context-title" });
		if (source.passage) {
			card.createEl("p", { text: source.passage.page ? `PDF · 第 ${source.passage.page} 页` : filename, cls: "rar-topic-muted" });
			card.createEl("blockquote", { text: source.passage.quote });
		}
		const actions = card.createDiv("rar-topic-actions");
		if (source.passage || source.origin) this.button(actions, "返回原处", "return-source", open);
		this.button(actions, "清除上下文", "clear-context", () => {
			this.contextTitle = this.contextTopic = this.origin = "";
			this.passage = undefined; this.materials = freeMaterials();
			this.focusQuestion = true; this.render(); this.persist();
		}, this.opening);
	}
	private suggestions(): string[] {
		if (this.passage) return ["结合上下文解释这段话的核心含义", "这段话在全文论证中起什么作用？", "拆解其中涉及的前置概念"];
		if (this.materials.mode === "selected" && this.materials.papers.length > 1) return ["逐篇比较研究问题、样本、方法、结果和局限", "对比所选文献的研究问题与方法异同", "归纳这些文献的共同结论与主要分歧"];
		if (this.materials.mode === "selected" && this.materials.papers.length === 1) return ["梳理本文的核心问题、方法与主要结论", "本文方法有哪些关键假设与局限？", "拆解本文的实验设计与评估指标"];
		return ["从零梳理核心概念与直觉", "对比常见方法与适用边界"];
	}
	private renderHome(): void {
		const c = this.controller, dirty = c.dirty;
		const home = this.contentEl.createDiv("rar-topic-home");
		const header = home.createDiv("rar-topic-page-heading");
		setIcon(header.createSpan({ cls: "rar-topic-emblem", attr: { "aria-hidden": "true" } }), "git-branch");
		header.createEl("h1", { text: "主题学习" });
		const review = this.button(header, "待复习 " + c.reviewCount + " 题", "review-queue", () => {
			this.review = new TopicReviewPanel(this.app, this.contentEl, c, this.host, () => {
				this.closeReview(); this.render();
			});
			this.contentEl.scrollTop = 0; this.render();
		}, this.busy);
		review.addClass("rar-review-entry");
		review.title = "汇总所有主题中标记为「仍有疑问」或「还想再看」的问题";
		const task = this.studyController;
		if (this.backgroundTopic && this.backgroundTopic === task.topicId) {
			const banner = home.createDiv("rar-topic-context");
			banner.createEl("strong", { text: (task.generating ? "后台生成中 · " : "后台任务 · ") + (task.study?.session.intent.topic || "主题学习") });
			if (!task.generating) banner.createEl("p", { text: task.message, attr: { role: "status" } });
			const actions = banner.createDiv("rar-topic-compose-actions");
			this.button(actions, "返回问答", "return-task", () => {
				this.setScreen("map");
				this.map.revealNode(task.live?.node.id || task.ui.selectedId);
				this.render(); this.persist();
			});
			if (task.generating) this.button(actions, "取消生成", "cancel-task", () => task.cancel());
		}
		this.renderContext(home);

		const composer = home.createEl("section", { cls: "rar-topic-composer" });
		const field = composer.createEl("label", { cls: "rar-topic-prompt" });
		field.createSpan({ text: "新建主题" });
		const input = field.createEl("textarea", { attr: { placeholder: "输入想研究的主题，或写下一个问题…", rows: "2", maxlength: "500", "data-topic-field": "question" } });
		input.value = this.question;
		input.readOnly = this.opening;
		const chips = composer.createDiv("rar-topic-suggestions");
		const actions = composer.createDiv("rar-topic-compose-actions");
		const extras = composer.createDiv("rar-study-compose-extras");
		topicScopeControl(this.app, actions, this.materials, () => this.host.topicPaperChoices(), value => {
			this.materials = value; this.render(); this.persist();
		}, this.opening);
		topicModelControl(actions, this.host, this.opening, id => { void this.host.setTopicDefaultProfileId(id).then(() => this.render()).catch(e => this.reportError(e)); }, this.map.model, () => this.render());
		const controls = attachTopicComposerExtras({
			app: this.app, host: this.host, model: this.map.model.current, doc: this.contentEl.doc, actionsRoot: actions, chipsRoot: extras,
			send: "home", materials: this.materials, images: this.pendingImages, requestWeb: this.requestWeb, disabled: this.opening, textarea: input, studyAttr: false,
			webInput: () => ({ question: input.value.trim(), title: "" }), passageQuote: this.passage?.quote,
			onImagesChange: next => { this.pendingImages = next; this.render(); },
			onWebChange: next => { this.requestWeb = next; this.render(); },
			onError: msg => this.reportError(msg),
		});
		this.button(actions, dirty ? "继续编辑路线" : "规划多单元路线", "plan-route", () => { void this.navigate(() => this.beginRoute()); }, this.busy);
		const blocked = this.busy || dirty || this.studyController.hasDrafts || this.map.model.needsChoice;
		const visionBlocked = this.pendingImages.length > 0 && this.map.model.current?.vision === false;
		const start = this.button(actions, !this.map.modelReady && !this.map.model.needsChoice ? "仅创建导图" : "开始学习", "start-map", () => {
			const question = input.value.trim();
			if (!question || this.busy || this.studyController.hasDrafts) return;
			const model = this.map.model.current;
			try { this.map.model.check(model); }
			catch (error) { this.reportError(error); return; }
			const images = [...this.pendingImages];
			const requestWeb = this.requestWeb && model?.webSearch !== false;
			const webQuote = controls.webQuote();
			void this.navigate(async () => {
				const passage = this.passage && { ...this.passage, label: this.passage.page ? `PDF 第 ${this.passage.page} 页` : this.passage.source.split("/").pop() };
				const rev = await this.host.getTopicLearning().createMap(question, this.materials, passage);
				const id = rev.session.id, route = await this.host.getTopicStudy().start(id, rev.digest);
				if (this.closed) return;
				// Keep the composer intact until a verified, empty map can own this request.
				await this.map.open(id, route, this.materials);
				if (this.closed) return;
				const task = this.studyController;
				if (task.study?.session.id !== id || task.study.routeDigest !== route || task.study.nodes.length) {
					throw new Error(task.message || "新导图未能打开，首页草稿已保留。");
				}
				this.contextTopic = id;
				this.clearHomeDraft();
				this.setScreen("map");
				this.map.stageFirstQuestion(images, requestWeb);
				if (model) void this.map.generate({ kind: "next" }, { webQuote, model });
			});
		}, !input.value.trim() || blocked || visionBlocked);
		start.addClass("mod-cta");
		setIcon(start.createSpan({ attr: { "aria-hidden": "true" } }), "arrow-right");
		const clear = this.button(actions, "清空首页草稿", "clear-home-draft", () => {
			this.clearHomeDraft(); this.focusQuestion = true; this.render(); this.persist();
		}, this.opening);
		clear.hidden = !this.hasHomeDraft;
		const updateQuestion = () => {
			this.question = input.value;
			clear.hidden = !this.hasHomeDraft;
			controls.updatePreview();
			start.disabled = !input.value.trim() || blocked || visionBlocked;
			this.persist();
		};
		input.oninput = updateQuestion;
		for (const suggestion of this.suggestions()) this.button(chips, suggestion, "suggest-question", () => {
			input.value = suggestion; updateQuestion(); input.focus();
		}, this.opening);
		if (this.focusQuestion && !this.opening && !c.busy) { this.focusQuestion = false; input.focus({ preventScroll: true }); }
		input.onkeydown = event => {
			if (event.key !== "Enter" || event.shiftKey || event.isComposing || event.keyCode === 229) return;
			event.preventDefault(); start.click();
		};
		const status = home.createDiv({ cls: "rar-topic-status", attr: { role: "status" } });
		const statusText = c.message || (this.opening ? "正在打开主题…" : c.busy ? "正在读取已有主题…" : dirty ? "请先完成当前路线的修改，再开始新主题。" : "");
		const progress = statusText ? status.createSpan({ text: statusText }) : undefined;
		if (this.studyController.hasDrafts) this.button(status, "返回未发送的追问", "resume-map", () => {
			const { topicId, route } = this.studyController;
			void this.navigate(async () => {
				await this.openMap(topicId, route);
				const id = task.firstDraft;
				if (this.screen === "map" && id && id !== "__root__") this.map.revealNode(id);
			});
		}, this.busy || dirty);

		const history = home.createEl("section", { cls: "rar-topic-recent" });
		history.createEl("h2", { text: "已有主题" });
		history.createEl("p", { text: "历史问答属于 AI 学习记录。全库检索会排除这些记录和笔记中的学习摘录。", cls: "rar-topic-muted" });
		const filters = history.createDiv("rar-topic-history-filters");
		this.field(filters, "搜索主题、问题或论文名", "history-search", this.query, 160, value => { this.query = value; c.limit = 40; });
		const state = filters.createEl("select", { attr: { "aria-label": "按学习状态筛选", "data-topic-field": "history-filter" } });
		for (const [value,text] of Object.entries({all:"全部主题", draft:"有草稿", question:"仍有疑问", revisit:"还想再看"})) state.createEl("option", { value, text });
		state.value = this.filter;
		state.onchange = () => { this.filter = state.value as TopicFilter; c.limit = 40; this.paintHistory?.(); };
		const list = history.createDiv("rar-topic-recent-list");
		const more = this.moreButton(history);
		// Leave the composer and search input intact during incremental loading, including IME composition.
		this.paintHistory = () => {
			if (c.loadingTotal && !this.opening) {
				progress?.setText("正在核对已有主题，已读取 " + c.total + " / " + c.loadingTotal + " 个");
				review.setText("待复习 " + c.reviewCount + " 题");
			}
			list.empty();
			this.renderHistoryRows(list, more, blocked);
		};
		this.paintHistory();
	}
	private moreButton(parent: HTMLElement): HTMLButtonElement {
		const c = this.controller;
		return this.button(parent, "显示更多主题", "more", () => { c.limit += 40; this.paintHistory?.(); }, c.busy || this.opening);
	}
	private renderHistoryRows(list: HTMLElement, more: HTMLButtonElement, blocked: boolean): void {
		const c = this.controller, task = this.studyController;
		const page = c.page(this.query, this.filter, task.hasDrafts ? { topicId: task.topicId, route: task.route, nodeId: task.firstDraft } : undefined);
		const dirty = this.filter === "draft" && c.dirty;
		const canOpenDuringScan = this.readingCatalogOnly && !c.dirty && !task.hasDrafts && !this.map.model.needsChoice;
		homeDate ??= new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "short", day: "numeric" });
		for (const item of page.items) {
			const { route, nodeId, editor } = item.match ?? {};
			const resume = this.filter === "draft" && !this.busy && (editor ? dirty && c.draft.id === item.id
				: !dirty && task.hasDrafts && task.topicId === item.id && task.route === route);
			// A verified map is independent of the rest of the catalog. Editing and review need the full list.
			const early = canOpenDuringScan && !editor && !!(route || item.scope);
			const row = this.button(list, "", "open-map", () => { void this.navigate(async () => {
				await this.openSavedSession(item.id, editor ? "route" : undefined, route);
				if (this.screen !== "map" || !nodeId || nodeId === "__root__") return;
				if (task.topicId !== item.id || task.route !== route || !task.study?.nodes.some(n => n.id === nodeId)) {
					throw new Error("匹配的问答已变化，请返回首页重新检索。");
				}
				this.map.revealNode(nodeId);
			}, early); }, blocked && !resume && !early);
			row.dataset.topicId = item.id;
			setIcon(row.createSpan({ cls: "rar-topic-row-icon", attr: { "aria-hidden": "true" } }), "git-branch");
			const info = row.createSpan({ cls: "rar-topic-row-info" });
			info.createEl("strong", { text: item.title });
			const flags = [item.scope ? scopeNames[item.scope] : item.status];
			if (item.activity.some(a => a.question)) flags.push("仍有疑问");
			if (item.activity.some(a => a.revisit)) flags.push("还想再看");
			if (item.draft || item.activity.some(a => a.draft) || task.hasDrafts && task.topicId === item.id) flags.push("有草稿");
			info.createSpan({ text: flags.join(" · "), cls: "rar-topic-row-meta" });
			if (item.updatedAt) row.createEl("time", { text: homeDate.format(new Date(item.updatedAt)), attr: { datetime: item.updatedAt, title: "最近活动日期" } });
			setIcon(row.createSpan({ cls: "rar-topic-row-arrow", attr: { "aria-hidden": "true" } }), "chevron-right");
		}
		if (page.pending) list.createEl("p", { cls: "rar-topic-muted", text: "正在核对搜索记录…" });
		else if (!page.count && !c.busy && !c.message) list.createEl("p", { cls: "rar-topic-empty", text: c.total ? "没有符合条件的主题。" : "还没有保存的主题。" });
		more.hidden = !!c.loadingTotal || page.items.length >= page.count;
	}
	private async navigate(run: () => Promise<void>, allowDuringScan = false): Promise<void> {
		if (this.closed || (this.busy && !(allowDuringScan && this.readingCatalogOnly))) return;
		this.opening = true; this.controller.message = ""; this.render();
		try { await run(); }
		catch (error) {
			if (this.screen === "home") await this.controller.ensureCatalog();
			this.reportError(error);
		}
		finally { this.opening = false; this.render(); this.persist(); }
	}
	private renderRoute(): void {
		const c = this.controller;
		const header = this.contentEl.createDiv("rar-topic-header"), title = header.createDiv();
		this.button(title, "← 返回主题首页", "back-home", () => { void this.showHome(); }, this.busy);
		title.createEl("h1", { text: "主题路线" }); title.createEl("p", { text: "预览 · 先安排想学的内容，再逐步深入。", cls: "rar-topic-muted" });
		const source = this.source;
		if (source.origin || source.passage) this.button(header, source.passage ? "返回论文原段" : "返回原处", "return-source", () => { void openTopicSource(this.host, source).catch(e => this.reportError(e)); });
		this.button(header, "从资料开始", "document", () => { void this.host.activateLearningSpace({ kind: "document" }).catch(e => { c.message = String(e); this.render(); }); }, c.busy);
		this.contentEl.createEl("p", { text: "默认根据学习目标和已有基础规划。选定文献后，也可以先核对将发送的资料，再生成路线。确认路线后可打开学习导图。", cls: "rar-topic-intro" });
		const status = this.contentEl.createDiv({ cls: "rar-topic-status", attr: { role: "status", "aria-live": "polite" } });
		const phases = { idle: "", loading: "正在读取已保存主题…", saving: "正在保存…", previewing: "正在本地读取所选文献，尚未发送。", generating: "正在生成路线，可取消，不会自动重试。" };
		if (phases[c.phase]) status.createEl("p", { text: phases[c.phase] });
		if (c.message) status.createEl("p", { text: c.message });
		if (c.phase === "generating") this.button(status, "取消生成", "cancel", () => c.cancel());
		if (c.phase === "previewing") this.button(status, "取消预览", "cancel", () => c.cancel());
		if (c.usage) {
			const u = c.usage, state = { running: "请求中", returned: "已返回", failed: "失败", cancelled: "已取消" }[u.state];
			status.createEl("p", { cls: "rar-topic-muted", text: `本次请求${state} · ${u.provider} · ${u.model} · 输入 ${u.input ?? "未报告"} / 输出 ${u.output ?? "未报告"} token${u.cachedInput === undefined ? "" : `（输入中缓存 ${u.cachedInput}）`}。仅展示本次打开期间的接口报告，用量缺失不代表零消耗。` });
		}
		const body = this.contentEl.createDiv("rar-topic-body"), sidebar = body.createDiv("rar-topic-sidebar"), editor = body.createDiv("rar-topic-editor");
		const historyActions = sidebar.createDiv("rar-topic-actions");
		this.button(historyActions, "新建主题", "new", () => { void this.navigate(() => this.openRoute("")); }, this.busy);
		this.button(historyActions, "重新读取", "refresh", () => { void c.refresh(); }, c.busy);
		this.field(sidebar, "搜索主题、问题或论文名", "history-search", this.query, 160, value => { this.query = value; c.limit = 40; });
		const count = sidebar.createEl("p", { cls: "rar-topic-muted" });
		const list = sidebar.createDiv("rar-topic-history"), more = this.moreButton(sidebar);
		this.paintHistory = () => {
			routeDate ??= new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
			count.setText(`已读取 ${c.items.length} / ${c.total} 个主题`);
			list.empty();
			const page = c.page(this.query), matches = page.items;
			for (const item of matches) {
				const b = this.button(list, "", "select", () => { void this.navigate(() => this.openRoute(item.id)); }, this.busy); b.dataset.topicId = item.id; b.setAttribute("aria-pressed", String(item.id === c.draft.id));
				b.createEl("strong", { text: item.title }); b.createSpan({ text: item.status });
				b.createSpan({ text: item.goal.length > 90 ? item.goal.slice(0, 90) + "…" : item.goal });
				if (item.updatedAt) b.createSpan({ text: routeDate.format(new Date(item.updatedAt)) });
			}
			if (page.pending) list.createEl("p", { text: "正在核对搜索记录…" });
			else if (!c.items.length && !c.busy) list.createEl("p", { text: "还没有保存的主题，从右侧填写目标开始。", cls: "rar-topic-muted" });
			else if (!matches.length && !c.busy) list.createEl("p", { text: "没有匹配的主题，可修改关键词或读取更多主题。", cls: "rar-topic-muted" });
			more.hidden = matches.length >= page.count;
		};
		this.paintHistory();
		if (c.stale) editor.createEl("p", { text: "已保存版本变化或历史需要处理。本地草稿仍保留；可查看历史、恢复已保存内容，或将本地目标另存为新主题。", cls: "rar-topic-warning" });
		if (c.history?.pending.length) editor.createEl("p", { text: `${c.history.pending.length} 次未完成的保存已保留，不作为当前版本。`, cls: "rar-topic-warning" });
		for (const error of c.history?.errors || []) editor.createEl("p", { text: error, cls: "rar-topic-warning" });
		const form = editor.createEl("section"); form.createEl("h2", { text: c.draft.id ? "学习目标" : "想学习什么" });
		const intent = c.draft.intent;
		this.field(form, "主题", "topic", intent.topic, 160, v => { intent.topic = v; }, false, c.busy);
		this.field(form, "希望达到的目标", "goal", intent.goal, 2000, v => { intent.goal = v; }, true, c.busy);
		this.field(form, "已有基础（可选）", "background", intent.background, 2000, v => { intent.background = v; }, true, c.busy);
		if (!c.draft.id) {
			topicScopeControl(this.app, form.createDiv("rar-topic-compose-actions"), this.materials, () => this.host.topicPaperChoices(),
				value => { this.materials = value; this.render(); this.persist(); }, this.busy);
			form.createEl("p", { cls: "rar-topic-muted", text: "保存目标时记住所选范围。仅在选择「选定文献」后可预览规划资料。" });
		}
		const intentActions = form.createDiv("rar-topic-actions");
		const resets = c.intentDirty && Boolean(c.draft.plan || c.current?.session.plan);
		this.button(intentActions, resets ? "保存目标并重置路线" : "保存目标", "save-intent", () => { void this.saveRouteIntent(); }, !c.editable || !c.intentDirty || !intent.topic.trim() || !intent.goal.trim());
		form.createEl("p", { text: "目标变化后需要重新安排路线；已保存的旧路线仍可在历史版本中查看。", cls: "rar-topic-muted", attr: { "data-topic-reset-hint": "" } }).hidden = !resets;
		this.button(intentActions, "恢复已保存内容", "discard", () => { void c.select(c.draft.id, true); }, c.busy).hidden = !c.dirty && !c.stale;
		if (c.stale) this.button(intentActions, "本地目标另存为新主题", "copy-draft", () => { void c.copyDraft(); }, c.busy || !intent.topic.trim() || !intent.goal.trim());
		if (c.draft.id) this.button(intentActions, "查看学习记录", "study-history", () => { void this.navigate(() => this.openMap(c.draft.id, "")); }, this.busy || c.dirty || this.studyController.hasDrafts);
		if (c.current) this.renderPlan(editor);
		this.renderHistory(editor);
	}
	private async saveRouteIntent(): Promise<void> {
		const c = this.controller;
		const id = c.draft.id;
		await c.saveIntent(this.materials.mode === "free" ? undefined : this.materials, this.passage);
		if (!id && c.draft.id) { this.contextTopic = c.draft.id; this.persist(); }
	}
	private canSaveRoute(dirty = this.controller.dirty, intentDirty = this.controller.intentDirty): boolean {
		const c = this.controller;
		const minimum = c.current?.session.plan?.modules.length === 1 ? 1 : 2;
		return c.editable && !intentDirty && dirty && (c.draft.plan?.modules.length || 0) >= minimum;
	}
	private canSendPlan(dirty = this.controller.dirty): boolean {
		const c = this.controller;
		if (!c.preview || !c.editable || dirty || c.current?.session.confirmation || !this.map.modelReady) return false;
		try { return c.approvedPapers(c.preview).length > 0; } catch { return false; }
	}
	private planPaperText(root: HTMLElement, paper: TopicPlanPaper): void {
		if (paper.abstract) root.createEl("p", { text: "摘要片段　" + paper.abstract });
		if (paper.sections) root.createEl("p", { text: "章节标题　" + paper.sections.join(" · ") });
	}
	private planOrigin(root: HTMLElement, origin?: TopicPlanOrigin): void {
		if (!origin) return;
		if (origin.kind === "selected-papers") {
			const details = root.createEl("details", { cls: "rar-plan-papers" });
			details.createEl("summary", { text: "已保存路线基于 " + origin.papers.length + " 篇文献 · " + origin.provider + " · " + origin.model });
			for (const paper of origin.papers) {
				const row = details.createDiv("rar-plan-paper");
				row.createEl("strong", { text: (paper.index + 1) + ". " + paper.title });
				this.planPaperText(row, paper);
			}
			return;
		}
		root.createEl("p", { cls: "rar-topic-muted", text: origin.kind === "user" ? "路线由用户编写或修改。" : "路线由模型根据一般知识生成 · " + origin.provider + " · " + origin.model });
	}
	private renderPlanPreview(section: HTMLElement): void {
		const c = this.controller, preview = c.preview!;
		const box = section.createDiv("rar-plan-papers");
		box.createEl("h3", { text: "核对规划资料" });
		box.createEl("p", { text: "预览在本地完成。生成时只将勾选的预览内容与已保存的主题、目标、基础发给所选模型。资料快照随路线保存。勾选仅影响本次规划。", cls: "rar-topic-muted" });
		const only = box.createEl("label");
		const toggle = only.createEl("input", { type: "checkbox", attr: { "data-topic-action": "plan-titles" } });
		toggle.checked = preview.titlesOnly; toggle.disabled = c.busy;
		toggle.onchange = () => { preview.titlesOnly = toggle.checked; this.render(); };
		only.createSpan({ text: "仅发送文献标题" });
		const list = box.createDiv("rar-plan-list");
		for (const [index, { paper, note }] of preview.rows.entries()) {
			const row = list.createDiv("rar-plan-paper");
			if (!paper) {
				row.createEl("p", { cls: "rar-topic-warning", text: (index + 1) + ". " + c.current!.session.materials!.papers[index] + " · " + note });
				continue;
			}
			const label = row.createEl("label");
			const check = label.createEl("input", { type: "checkbox", attr: { "data-topic-action": "plan-paper" } });
			check.checked = preview.included.has(index); check.disabled = c.busy;
			check.onchange = () => {
				if (check.checked) preview.included.add(index); else preview.included.delete(index);
				refresh();
			};
			label.createEl("strong", { text: (index + 1) + ". " + paper.title });
			if (note) row.createEl("p", { cls: "rar-topic-muted", text: note });
			if (!preview.titlesOnly) this.planPaperText(row, paper);
		}
		const status = box.createEl("p", { attr: { role: "status", "data-topic-send": "plan-preview" }, cls: "rar-question-status" });
		const actions = box.createDiv("rar-topic-actions");
		const send = this.button(actions, "发送所选资料并生成路线草稿", "plan-send", () => {
			const model = this.map.model.current;
			if (model) void c.generate(() => this.map.model.backend(model), preview);
		});
		send.addClass("mod-cta");
		const refresh = () => {
			send.disabled = !this.canSendPlan();
			try {
				const scope = "本次规划选中 " + c.approvedPapers(preview).length + " 篇" + (preview.titlesOnly ? "（仅标题）" : "（预览片段）");
				status.setText(topicSendStatus(this.map.model.current, scope));
			}
			catch (error) { status.setText(error instanceof Error ? error.message : String(error)); }
		};
		refresh();
		this.button(actions, "退出预览", "plan-dismiss", () => { c.preview = undefined; this.render(); }, c.busy);
	}
	private renderPlan(editor: HTMLElement): void {
		const c = this.controller, section = editor.createEl("section"); section.createEl("h2", { text: "学习路线" });
		const confirmed = c.current?.session.confirmation;
		section.createEl("p", { text: confirmed ? "已保存路线已确认；修改并保存后需重新确认。" : "待确认 · 填写 2–12 个单元，先修关系只指向前面的单元。", cls: "rar-topic-muted" });
		this.planOrigin(section, c.current?.session.planOrigin);
		topicModelControl(section.createDiv("rar-topic-compose-actions"), this.host, this.busy, id => { void this.host.setTopicDefaultProfileId(id).then(() => this.render()).catch(e => this.reportError(e)); }, this.map.model, () => this.render());
		if (!this.map.modelReady && !this.map.model.needsChoice) section.createEl("p", { text: "可先手动填写路线。使用模型时，请在插件设置中配置并测试 Direct API。", cls: "rar-topic-muted" });
		if (c.preview) this.renderPlanPreview(section);
		else {
			const generate = section.createDiv("rar-topic-actions");
			const blocked = !c.editable || c.dirty || Boolean(confirmed);
			generate.createSpan({ cls: "rar-question-status", text: topicSendStatus(this.map.model.current, "仅学习目标与已有基础"), attr: { "data-topic-send": "plan" } });
			this.button(generate, c.current?.session.plan ? "重新生成路线草稿" : "生成路线草稿", "generate", () => {
				const model = this.map.model.current;
				if (model) void c.generate(() => this.map.model.backend(model));
			}, blocked || !this.map.modelReady);
			const scope = c.current?.session.materials;
			if (scope?.mode === "selected" && scope.papers.length) {
				this.button(generate, "根据所选文献规划", "plan-preview", () => {
					void c.previewPapers((materials, signal) => this.host.previewTopicPapers(materials, signal));
				}, blocked);
			}
			section.createEl("p", { text: "默认只发送主题、目标和基础。根据文献规划需先预览并确认发送。重新生成时旧版本会保留在历史中。", cls: "rar-topic-muted" });
		}
		for (const [index, unit] of (c.draft.plan?.modules || []).entries()) {
			const card = section.createDiv("rar-topic-unit"); card.dataset.unitId = unit.id;
			card.createEl("h3", { text: `单元 ${index + 1}` });
			const disabled = !c.editable || c.intentDirty;
			this.field(card, "标题", unit.id + ":title", unit.title, 160, v => { unit.title = v; }, false, disabled);
			this.field(card, "中心问题", unit.id + ":question", unit.question, 500, v => { unit.question = v; }, true, disabled);
			this.field(card, "学习目标", unit.id + ":objective", unit.objective, 1000, v => { unit.objective = v; }, true, disabled);
			const prereqs = card.createEl("fieldset"); prereqs.disabled = disabled; prereqs.createEl("legend", { text: "先修单元" });
			const previous = c.draft.plan!.modules.slice(0, index);
			if (!previous.length) prereqs.createEl("span", { text: "无前置单元", cls: "rar-topic-muted" });
			for (const candidate of previous) {
				const label = prereqs.createEl("label"), check = label.createEl("input", { type: "checkbox" }); check.checked = unit.prerequisites.includes(candidate.id); check.dataset.prerequisite = candidate.id;
				label.createSpan({ text: candidate.title || "未命名单元" }); check.onchange = () => { unit.prerequisites = check.checked ? [...unit.prerequisites, candidate.id] : unit.prerequisites.filter(id => id !== candidate.id); this.render(); this.persist(); };
			}
			const actions = card.createDiv("rar-topic-actions");
			this.button(actions, "上移", "up", () => c.moveModule(unit.id, -1), disabled || index === 0);
			this.button(actions, "下移", "down", () => c.moveModule(unit.id, 1), disabled || index === c.draft.plan!.modules.length - 1);
			this.button(actions, "移除此单元", "remove-unit", () => c.removeModule(unit.id), disabled);
		}
		const actions = section.createDiv("rar-topic-actions");
		this.button(actions, "添加单元", "add-unit", () => c.addModule(), !c.editable || c.intentDirty || (c.draft.plan?.modules.length || 0) >= 12);
		this.button(actions, "保存路线", "save-plan", () => { void c.savePlan(); }, !this.canSaveRoute());
		this.button(actions, "确认路线", "confirm", () => { void c.confirm(); }, !c.editable || c.dirty || !!c.preview || !c.current?.session.plan || Boolean(confirmed));
		this.button(actions, "打开学习导图", "study", () => {
			void this.navigate(() => this.openMap(c.draft.id, undefined, c.current!.digest));
		}, !c.editable || c.dirty || !confirmed || this.studyController.hasDrafts);
		section.createEl("p", { text: "有未保存修改；表单草稿随当前标签页保留，请保存后确认或切换主题。", cls: "rar-topic-muted", attr: { "data-topic-dirty-hint": "" } }).hidden = !c.dirty;
	}
	private renderHistory(parent: HTMLElement): void {
		const c = this.controller; if (!c.history?.revisions.length) return;
		const history = parent.createEl("details", { cls: "rar-topic-revisions" }); history.createEl("summary", { text: `查看 ${c.history.revisions.length} 个已保存版本` });
		const disabled = c.busy || c.dirty;
		for (const r of [...c.history.revisions].sort((a, b) => b.session.updatedAt.localeCompare(a.session.updatedAt) || a.id.localeCompare(b.id))) {
			const entry = history.createEl("details"); entry.createEl("summary", { text: `${r.session.updatedAt.replace("T", " ").replace(".000Z", " UTC")} · ${r.session.intent.topic}${r.digest === c.current?.digest ? " · 当前版本" : ""}` });
			entry.createEl("p", { text: "目标：" + r.session.intent.goal }); entry.createEl("p", { text: "基础：" + (r.session.intent.background || "未填写") });
			this.planOrigin(entry, r.session.planOrigin);
			for (const unit of r.session.plan?.modules || []) entry.createEl("p", { text: `${unit.title}：${unit.question}；目标：${unit.objective}；先修：${unit.prerequisites.map(id => r.session.plan!.modules.find(m => m.id === id)?.title || id).join("、") || "无"}` });
			entry.createEl("p", { text: "复制将创建新主题，保留原历史，清除副本中的路线确认。", cls: "rar-topic-muted" });
			this.button(entry, "从此版本创建副本", "copy-revision", () => { void c.copyRevision(r.digest); }, disabled);
		}
	}
}
