import { questionStatus } from "../reading/question-status";
import { topicScopeControl } from "./topic-scope";
import { renderTopicComparison } from "./topic-comparison";
import { citationOrigin, continuationIssue, excerptWarning, parseMaterials, retrievalSummary, scopeNames, sentRangeLabel, TOPIC_CITATION_LIMIT, type TopicMaterials, type TopicCitation, type TopicSentRange } from "../topic-learning/materials";
import { renderTopicCitation } from "./topic-citation";
import type { TopicPassage } from "../learning/entry";
import { learningAncestors } from "../learning/graph";
import { readingWebQuery } from "../reading/web";
import { safeLearningMarkdown } from "../learning/presentation";
import { Component, ItemView, MarkdownRenderer, Modal, setIcon, type App, type WorkspaceLeaf } from "obsidian";
import { layoutTopicMap, topicMapNeighbor, type TopicMapNodeLayout } from "../topic-learning/map-layout";
import { citationUsage, coverageLabel, topicAnswerMarkdown, topicAnswerWeb, topicAttemptDraft, topicPartialDraft } from "../topic-learning/teaching";
import type { ReadingBackend } from "../reading/types";
import { TopicStudyController } from "../topic-learning/study-workspace";
import type { TopicGenerateAction, TopicGenerationPhase, TopicLiveNodeState, TopicStudyService } from "../topic-learning/study-service";
import { assessmentPassage, assessmentQuestion, isAssessment, isFeedback, STUDY_PROMPT_VERSION, topicWebInput, UNDERSTANDING_LABELS, type TopicStudyNode } from "../topic-learning/study";
import type { TopicStudyExports } from "../topic-learning/export";
import { TopicExportModal } from "./topic-export";
import { topicAnswerSnapshot, type AnswerSnapshot } from "../learning/answer-snapshot";
import type { TopicLearningEntry } from "../learning/entry";
export const TOPIC_STUDY_VIEW_TYPE = "research-topic-study";
export interface TopicModelOption {
	id: string;
	name: string;
	model: string;
	targetKey?: string;
	vision?: boolean;
	webSearch?: boolean;
	webMode?: "native" | "tavily";
	webReason?: string;
	reasoningEfforts?: string[];
}
export interface TopicPendingImage {
	id: string;
	label: string;
	dataUrl: string;
}
export interface TopicStudyHost {
	topicPaperChoices(): Promise<{ id: string; title: string }[]>;
	getTopicLayout(): "side" | "inline";
	setTopicLayout(mode: "side" | "inline"): Promise<void>;
	openTopicCitation(citation: TopicCitation): Promise<void>;
	openFinderCitation(params: Record<string,string>): Promise<void>;
	verifyTopicPassage(passage: TopicPassage): Promise<void>;
	openClippedPaper(key: string): Promise<unknown>;
	openVaultFile(path: string): void;
	getTopicStudy(): TopicStudyService;
	getTopicExports(): TopicStudyExports;
	openTopicExport(path: string): Promise<void>;
	getTopicModels(): TopicModelOption[];
	openModelSettings?(context: "topic", onReturn?: () => void): void;
	getTopicDefaultProfileId(): string;
	setTopicDefaultProfileId(id: string): Promise<void>;
	getTopicReasoningEffort?(): string;
	setTopicReasoningEffort?(effort: string): Promise<void>;
	createTopicBackend(profileId: string, options?: { streaming?: boolean; reasoningEffort?: string; requestWeb?: boolean }): ReadingBackend;
	topicFigureChoices?(materials: TopicMaterials): Promise<{ path: string; label: string }[]>;
	readTopicFigure?(path: string): Promise<{ label: string; dataUrl: string }>;
	openExternalTopicUrl?(url: string): void;
	activateLearningSpace(entry?: TopicLearningEntry): Promise<void>;
	openAnswerExcerpt?(answer: AnswerSnapshot): void;
	openAnswerExcerptBrowser?(): void;
	openSavedContent?(scope: import("../services/saved-content").SavedScope): void;
}

const statusLabels = { done: "讲解已返回", failed: "生成失败", cancelled: "生成已取消", interrupted: "生成中断" };
const livePhaseLabels: Record<TopicGenerationPhase, string> = {
	retrieving: "检索中…",
	web: "联网中…",
	thinking: "思考中…",
	streaming: "生成中…",
};
const effortLabels: Record<string, string> = {
	none: "关闭 (none)",
	low: "低 (low)",
	medium: "中 (medium)",
	high: "高 (high)",
	xhigh: "超高 (xhigh)",
	max: "最大 (max)",
};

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
interface MapCard {
	node: TopicStudyNode; element: HTMLElement;
	ancestor: boolean; draft: boolean; busy: boolean; locked: boolean;
	mark?: string; hasChildren: boolean; hiddenCount: number;
}

export async function openTopicSource(host: TopicStudyHost, { origin, passage }: TopicSource): Promise<void> {
	if (passage?.digest && (passage.page !== undefined || passage.at !== undefined)) {
		await host.openFinderCitation({ source: passage.source, digest: passage.digest, ...(passage.page === undefined ? { at: passage.at! } : { page: String(passage.page) }) });
		return;
	}
	const path = passage?.source || origin;
	if (path?.startsWith("@paper-clipper/")) await host.openClippedPaper(path.split("/")[1]);
	else if (path) host.openVaultFile(path);
}

export function defaultTopicModel(models: TopicModelOption[], saved?: string): TopicModelOption | undefined {
	return saved ? models.find(m => m.id === saved) : models[0];
}

export function sameTopicModel(expected: TopicModelOption, actual?: TopicModelOption): boolean {
	return !!actual && expected.id === actual.id && expected.model === actual.model && expected.targetKey === actual.targetKey
		&& expected.webMode === actual.webMode && expected.webSearch === actual.webSearch;
}

/** One in-memory selection per tab. Never substitute a different recipient during a redraw or a send. */
class TopicModelSelection {
	private selected?: TopicModelOption;
	private invalidated = false;
	private hasOptions = false;
	constructor(private readonly host: TopicStudyHost) {}

	get current(): TopicModelOption | undefined { return this.selected; }
	get needsChoice(): boolean { return this.hasOptions && this.invalidated; }
	private active(models: TopicModelOption[]) {
		return defaultTopicModel(models, this.host.getTopicDefaultProfileId?.());
	}
	show(models: TopicModelOption[]): void {
		const active = this.active(models);
		this.hasOptions = models.length > 0;
		if ((this.hasOptions && !active) || (this.selected && !sameTopicModel(this.selected, active))) this.invalidated = true;
		this.selected = this.invalidated ? undefined : active;
	}
	choose(model: TopicModelOption): void {
		this.selected = model;
		this.invalidated = false;
	}
	check(expected?: TopicModelOption): void {
		const models = this.host.getTopicModels?.() ?? [];
		if (!expected && !models.length) return; // Offline creation only.
		if (expected && !this.invalidated && sameTopicModel(expected, this.active(models))) return;
		this.invalidated = true;
		throw new Error("讲解模型或连接配置已变化，请重新选择讲解模型后再发送。");
	}
	backend(expected: TopicModelOption, options?: Parameters<TopicStudyHost["createTopicBackend"]>[1]): ReadingBackend {
		this.check(expected);
		const backend = this.host.createTopicBackend(expected.id, options);
		return {
			name: backend.name, model: backend.model, images: backend.images, topicStreaming: backend.topicStreaming,
			profileId: backend.profileId, webSearch: backend.webSearch?.bind(backend),
			complete: request => {
				// Planning, optional web searches and committing the request can yield before dispatch.
				this.check(expected);
				return backend.complete(request);
			},
		};
	}
}

export function topicModelControl(root: HTMLElement, host: TopicStudyHost, disabled: boolean, change: (id: string) => void, selection = new TopicModelSelection(host), onReturn?: () => void): void {
	const models = (host.getTopicModels?.() ?? []).map(m => ({ ...m }));
	selection.show(models);
	const label = root.createEl("label");
	label.createSpan({ text: "讲解模型" });
	const model = label.createEl("select");
	if (!models.length) model.createEl("option", { value: "", text: "请在设置中连接模型" });
	else if (selection.needsChoice) model.createEl("option", { value: "", text: "请重新选择讲解模型" }).disabled = true;
	for (const p of models) model.createEl("option", { value: p.id, text: p.name + " · " + p.model });
	const current = selection.current;
	model.value = current?.id ?? "";
	model.disabled = disabled || !models.length;
	if (!current && host.openModelSettings && onReturn) {
		const connect = root.createEl("button", { text: "连接并测试模型", attr: { type: "button", "data-topic-action": "connect-model" } });
		connect.disabled = disabled;
		connect.onclick = () => host.openModelSettings?.("topic", onReturn);
	}
	model.onchange = () => {
		const picked = models.find(p => p.id === model.value);
		if (!picked) return;
		selection.choose(picked);
		change(picked.id);
	};
	if (current?.reasoningEfforts?.length && host.getTopicReasoningEffort && host.setTopicReasoningEffort) {
		const effortField = root.createEl("label", { cls: "rar-topic-effort" });
		effortField.createSpan({ text: "推理强度" });
		const effort = effortField.createEl("select", { attr: { "aria-label": "推理强度" } });
		effort.createEl("option", { value: "", text: "默认" });
		for (const level of current.reasoningEfforts) effort.createEl("option", { value: level, text: effortLabels[level] || level });
		const saved = host.getTopicReasoningEffort();
		effort.value = current.reasoningEfforts.includes(saved) ? saved : "";
		effort.disabled = disabled;
		effort.onchange = () => { void host.setTopicReasoningEffort!(effort.value).then(() => change(model.value)); };
	}
}

function readImageBlob(file: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		if (file.size > 5 * 1024 * 1024) { reject(new Error("图片大小超过 5 MB 上限")); return; }
		const reader = new FileReader();
		reader.onload = () => typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("读取图片失败"));
		reader.onerror = () => reject(new Error("读取图片失败"));
		reader.readAsDataURL(file);
	});
}

class TopicFigureModal extends Modal {
	constructor(app: App, private readonly choices: { path: string; label: string }[], private readonly choose: (path: string) => void, private readonly vaultWide: boolean) { super(app); }
	onOpen(): void {
		this.setTitle(this.vaultWide ? "从全库选图" : "选择论文附图");
		this.contentEl.empty();
		if (!this.choices.length) {
			this.contentEl.createEl("p", { text: this.vaultWide ? "全库没有可选图片。" : "所选文献未找到图表。可关闭后使用「全库选图」。", cls: "rar-topic-muted" });
			return;
		}
		const search = this.contentEl.createEl("input", { type: "search", placeholder: "搜索图片文件名或路径", attr: { "aria-label": "搜索图片" } });
		const list = this.contentEl.createDiv("rar-topic-paper-list");
		const more = this.contentEl.createEl("button", { text: "显示更多", attr: { type: "button" } });
		let limit = 40;
		const render = () => {
			list.empty();
			const query = search.value.trim().toLowerCase();
			const matches = this.choices.filter(item => item.path.toLowerCase().includes(query));
			more.hidden = matches.length <= limit;
			if (!matches.length) list.createEl("p", { text: "没有匹配图片。" });
			for (const item of matches.slice(0, limit)) {
				const btn = list.createEl("button", { text: item.label, attr: { type: "button" } });
				btn.onclick = () => { this.close(); this.choose(item.path); };
			}
		};
		search.oninput = () => { limit = 40; render(); };
		more.onclick = () => { limit += 40; render(); };
		render();
	}
}

export function topicSendStatus(model: TopicModelOption | undefined, materials: TopicMaterials | string, web = false, images = 0): string {
	const scope = typeof materials === "string" ? materials : scopeNames[materials.mode]
		+ (materials.mode === "selected" ? "（" + materials.papers.length + " 篇）" : "");
	const network = web && model && model.webSearch !== false
		? model.webMode === "tavily" ? "联网开启（Tavily）" : "联网开启"
		: "联网关闭";
	const recipient = model && [...new Set([model.name, model.model].filter(Boolean))].join(" / ");
	return questionStatus(recipient, scope + (images ? " · 附图 " + images + " 张" : ""), network);
}

export function attachTopicComposerExtras(opts: {
	app: App;
	host: TopicStudyHost;
	model?: TopicModelOption;
	doc: Document;
	send: "home" | "next" | "ask" | "retry";
	actionsRoot: HTMLElement;
	chipsRoot: HTMLElement;
	materials: TopicMaterials;
	images: TopicPendingImage[];
	requestWeb: boolean;
	webInput: () => { question: string; title: string };
	passageQuote?: string;
	disabled: boolean;
	textarea?: HTMLTextAreaElement;
	studyAttr?: boolean;
	onImagesChange: (next: TopicPendingImage[]) => void;
	onWebChange: (next: boolean) => void;
	onError: (message: string) => void;
}) {
	const { app, host, doc, actionsRoot, chipsRoot, materials, images, requestWeb, disabled, textarea, studyAttr, onImagesChange, onWebChange, onError } = opts;
	const attrKey = studyAttr ? "data-study-action" : "data-topic-action";
	const addBtn = (text: string, action: string, run: () => void, btnDisabled = false, title = "") => {
		const b = actionsRoot.createEl("button", { text, attr: { type: "button", [attrKey]: action } });
		b.disabled = btnDisabled;
		if (title) b.title = title;
		b.onclick = run;
		return b;
	};
	const appendImages = async (items: Array<{ label: string; dataUrl: string }>) => {
		if (!items.length || disabled || actionsRoot.isConnected === false) return;
		const next = [...images];
		for (const item of items) {
			if (next.length >= 4) { onError("单轮最多附加 4 张图片"); break; }
			next.push({ id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, ...item });
		}
		onImagesChange(next);
	};
	addBtn("附图", "add-image", () => {
		const picker = doc.createElement?.("input");
		if (!picker) return;
		picker.type = "file";
		picker.accept = "image/png,image/jpeg,image/webp";
		picker.multiple = true;
		picker.onchange = () => {
			const files = Array.from(picker.files || []);
			void Promise.all(files.slice(0, 4).map(async f => ({ label: f.name || "附图", dataUrl: await readImageBlob(f) })))
				.then(list => appendImages(list))
				.catch(e => onError(e instanceof Error ? e.message : String(e)));
		};
		picker.click();
	}, disabled || images.length >= 4, "上传 PNG / JPG / WEBP 图片（也可直接在输入框粘贴截图）");
	if (host.topicFigureChoices && host.readTopicFigure) {
		const pick = (vaultWide: boolean) => {
			void host.topicFigureChoices!(vaultWide ? { mode: "vault", papers: [] } : materials).then(choices => {
				if (actionsRoot.isConnected === false) return;
				new TopicFigureModal(app, choices, chosen => {
					if (actionsRoot.isConnected === false) return;
					void host.readTopicFigure!(chosen).then(fig => actionsRoot.isConnected === false ? undefined : appendImages([fig])).catch(e => onError(e instanceof Error ? e.message : String(e)));
				}, vaultWide).open();
			}).catch(e => onError(e instanceof Error ? e.message : String(e)));
		};
		if (materials.mode === "selected") addBtn("论文图表", "pick-figure", () => pick(false), disabled || images.length >= 4, "选择所选文献引用的图片或目录中的图表");
		addBtn("全库选图", "pick-vault-figure", () => pick(true), disabled || images.length >= 4, "浏览整个知识库中的图片");
	}
	const model = opts.model;
	const webBlocked = Boolean(model && model.webSearch === false);
	const webBtn = addBtn(
		"联网补充",
		"toggle-web",
		() => onWebChange(!requestWeb),
		disabled || webBlocked,
		webBlocked ? (model?.webReason || "当前模型未启用联网搜索") : "开启后本轮将联网检索补充资料，并与库内证据区分展示",
	);
	webBtn.setAttribute("aria-pressed", String(Boolean(requestWeb && !webBlocked)));
	chipsRoot.createSpan({ text: topicSendStatus(model, materials, requestWeb, images.length), cls: "rar-question-status", attr: { "data-topic-send": opts.send } });
	let include: HTMLInputElement | undefined, preview: HTMLElement | undefined;
	const webQuote = () => include?.checked ? opts.passageQuote?.trim() : undefined;
	const updatePreview = () => {
		if (!preview) return;
		const { question, title } = opts.webInput(), quote = webQuote();
		const query = readingWebQuery(quote ? question + " " + quote : question, title);
		preview.setText(query ? "Tavily 检索词预览 · " + query : "输入问题后可预览 Tavily 检索词。");
	};
	if (requestWeb && !webBlocked && model?.webMode === "tavily") {
		if (opts.passageQuote) {
			const label = chipsRoot.createEl("label");
			include = label.createEl("input", { attr: { type: "checkbox", [attrKey]: "include-web-quote" } });
			include.checked = false;
			include.disabled = disabled;
			include.onchange = updatePreview;
			label.createSpan({ text: "将选段文字加入本次 Tavily 检索" });
		}
		preview = chipsRoot.createEl("p", { cls: "rar-study-muted", attr: { "data-web-preview": "tavily" } });
		updatePreview();
	}
	if (typeof textarea?.addEventListener === "function") {
		textarea.addEventListener("paste", event => {
			const items = Array.from(event.clipboardData?.items || []).filter(item => /^image\/(png|jpeg|webp)$/i.test(item.type));
			if (!items.length) return;
			event.preventDefault();
			const blobs = items.map(item => item.getAsFile()).filter((f): f is File => Boolean(f));
			void Promise.all(blobs.slice(0, 4).map(async (f, i) => ({ label: f.name || `粘贴截图 ${images.length + i + 1}`, dataUrl: await readImageBlob(f) })))
				.then(list => appendImages(list))
				.catch(e => onError(e instanceof Error ? e.message : String(e)));
		});
	}
	if (images.length) {
		const chips = chipsRoot.createDiv("rar-study-image-chips");
		for (const img of images) {
			const chip = chips.createSpan({ cls: "rar-study-image-chip" });
			chip.createSpan({ text: img.label });
			const rm = chip.createEl("button", { text: "×", attr: { type: "button", "aria-label": `移除 ${img.label}`, [attrKey]: "remove-image" } });
			rm.disabled = disabled;
			rm.onclick = () => onImagesChange(images.filter(item => item.id !== img.id));
		}
		if (model && model.vision === false) {
			chipsRoot.createEl("p", { text: "当前所选模型未启用识图能力，请切换支持视觉的模型或移除附图。", cls: "rar-study-fallback" });
		}
	}
	return { updatePreview, webQuote };
}

/** Renders the map and answers for the unified tab and restored legacy tabs. */
export class TopicStudyPanel {
	readonly controller: TopicStudyController;
	readonly model: TopicModelSelection;
	private materials?: TopicMaterials;
	private expanded = false;
	private overview?: { zoom: number; mapX: number; mapY: number; fit: boolean };
	private closed = false; private renderer?: Component; private renderId = 0;
	private streamComp?: Component; private streamFrame = 0; private pendingLive?: TopicLiveNodeState; private mountedLiveId = "";
	private mapSelection?: string; private focusMap = false;
	private cards = new Map<string, MapCard>();
	private mapSplit = 0.5;
	private pendingImages: Record<string, TopicPendingImage[]> = {};
	private webDrafts: Record<string, boolean> = {};
	private exportModal?: TopicExportModal;
	private passageCheck?: { topicId: string; route: string; error?: string };
	constructor(private readonly app: App, private readonly contentEl: HTMLElement, private readonly host: TopicStudyHost, private readonly navigation: {
		back: () => Promise<void>;
		editRoute?: () => Promise<void>;
		source: () => TopicSource;
		visible?: () => boolean;
		backgroundChanged?: () => void;
	}) {
		this.model = new TopicModelSelection(host);
		this.controller = new TopicStudyController(
			host.getTopicStudy(),
			() => {
				if (this.navigation.visible?.() === false) this.navigation.backgroundChanged?.();
				else this.render();
				this.persist();
			},
			(live, phaseChanged) => this.handleLiveProgress(live, phaseChanged),
			{
				hasDraft: id => !!this.pendingImages[id]?.length || !!this.webDrafts[id],
				keys: () => [...Object.keys(this.pendingImages), ...Object.keys(this.webDrafts)],
				clear: () => { this.pendingImages = {}; this.webDrafts = {}; },
			},
		);
	}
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
		const v = raw as { materials?: unknown; mapSplit?: unknown; topicId?: string; route?: string } | undefined;
		if (v?.topicId !== this.controller.topicId || v?.route !== this.controller.route) {
			this.pendingImages = {}; this.webDrafts = {};
		}
		try { this.materials = parseMaterials(v?.materials); } catch { this.materials = undefined; }
		this.expanded = false; this.overview = undefined;
		this.mapSplit = typeof v?.mapSplit === "number" && Number.isFinite(v.mapSplit) ? Math.max(0.3, Math.min(0.7, v.mapSplit)) : 0.5;
		this.controller.restore(raw);
		this.passageCheck = undefined;
		if (refresh) { await this.controller.refresh(); await this.checkPassage(); }
	}
	async open(topicId: string, route: string, materials?: TopicMaterials): Promise<void> {
		const c = this.controller;
		if (c.topicId !== topicId || c.route !== route) {
			if (c.hasDrafts) return c.open(topicId, route);
			this.materials = materials; this.expanded = false; this.mapSelection = undefined; this.overview = undefined;
			this.pendingImages = {}; this.webDrafts = {};
		} else if (materials) this.materials = materials;
		this.passageCheck = undefined;
		await c.open(topicId, route);
		await this.checkPassage();
	}
	private async checkPassage(): Promise<boolean> {
		const c = this.controller, study = c.study, passage = study?.session.passage;
		if (!study || !passage) return true;
		const check = { topicId: study.session.id, route: study.routeDigest, error: "" };
		try { await this.host.verifyTopicPassage(passage); }
		catch (error) { check.error = "起始选段只能查看历史快照。" + String(error); }
		if (this.closed || c.study !== study) return false;
		this.passageCheck = check;
		this.render();
		return !check.error;
	}
	private get source(): TopicSource {
		const { study } = this.controller, check = this.passageCheck;
		if (!study?.session.passage) return this.navigation.source();
		return check && !check.error && check.topicId === study.session.id && check.route === study.routeDigest
			? { passage: study.session.passage } : {};
	}
	stageFirstQuestion(images: TopicPendingImage[], requestWeb: boolean): void {
		if (images.length) this.pendingImages.__root__ = images;
		if (requestWeb) this.webDrafts.__root__ = true;
		this.render();
	}
	hide(): void {
		this.cards.clear();
		const win = this.contentEl.doc?.defaultView;
		if (this.streamFrame && win?.cancelAnimationFrame) win.cancelAnimationFrame(this.streamFrame);
		this.streamFrame = 0; this.pendingLive = undefined; this.mountedLiveId = "";
		this.streamComp?.unload(); this.streamComp = undefined;
		this.exportModal?.close(); this.exportModal = undefined; this.renderer?.unload(); this.renderer = undefined;
	}
	dispose(): void { this.closed = true; this.hide(); this.controller.dispose(); }
	private persist(): void { if (!this.closed) this.app.workspace.requestSaveLayout(); }
	private button(root: HTMLElement, text: string, action: string, run: () => void, disabled = false): HTMLButtonElement {
		const b = root.createEl("button", { text, attr: { type: "button", "data-study-action": action } }); b.disabled = disabled; b.onclick = run; return b;
	}
	get modelReady(): boolean { return Boolean(this.model.current); }
	private canSendImages(images: TopicPendingImage[]): boolean {
		return !images.length || this.model.current?.vision !== false;
	}
	revealNode(id: string): void { this.expanded = true; this.focusMap = true; this.controller.select(id); }
	async generate(action: TopicGenerateAction, extras?: { images?: TopicPendingImage[]; requestWeb?: boolean; webQuote?: string; model?: TopicModelOption }): Promise<void> {
		const model = extras?.model ?? this.model.current;
		if (!model) return;
		try { this.model.check(model); }
		catch (error) { this.showError(error); return; }
		if (action.kind === "assessment" && this.controller.study?.session.passage) {
			const c = this.controller;
			if (c.busy) return;
			c.busy = true;
			try { if (!await this.checkPassage()) return; }
			finally { c.busy = false; this.render(); }
		}
		const quiz = action.kind === "assessment" || (action.kind === "retry" && isAssessment(this.controller.study?.nodes.find(n => n.id === action.nodeId)));
		const key = quiz ? undefined : action.kind === "ask" ? action.parentId : action.kind === "retry" ? action.nodeId : "__root__";
		const pending = key ? extras?.images ?? this.pendingImages[key] ?? [] : [];
		if (pending.length && model?.vision === false) {
			this.showError("当前所选模型未启用识图能力，请切换支持视觉的模型或移除附图");
			return;
		}
		const requestWeb = Boolean(key && (extras?.requestWeb ?? this.webDrafts[key]) && model?.webSearch !== false);
		const continuing = action.kind === "retry" && action.continueFrom !== undefined;
		const effort = this.host.getTopicReasoningEffort?.() || "";
		const images = pending.map((img, i) => ({ evidenceId: `topic-img-${i + 1}`, dataUrl: img.dataUrl }));
		const imageLabels = pending.map(img => img.label);
		this.expanded = true;
		const updated = await this.controller.generate(
			action,
			() => this.model.backend(model, { streaming: true, reasoningEffort: effort, requestWeb: requestWeb && !continuing }),
			{
				scope: this.materials,
				...(images.length ? { images, imageLabels } : {}),
				requestWeb,
				...(requestWeb && extras?.webQuote ? { webQuote: extras.webQuote } : {}),
			},
		);
		if (!key || !updated) return;
		// Retries are composed on the failed node, not on the parent or home screen.
		if (updated.status !== "done" && key !== updated.id) {
			if (pending.length) this.pendingImages[updated.id] = pending;
			if (requestWeb) this.webDrafts[updated.id] = true;
		}
		if (updated.status === "done" || key !== updated.id) {
			delete this.pendingImages[key];
			delete this.webDrafts[key];
			if (pending.length || requestWeb) {
				if (this.navigation.visible?.() === false) this.navigation.backgroundChanged?.();
				else this.render();
			}
		}
	}
	private handleLiveProgress(live: TopicLiveNodeState, phaseChanged: boolean): void {
		if (this.closed) return;
		if (this.navigation.visible?.() === false) {
			if (phaseChanged) this.navigation.backgroundChanged?.();
			return;
		}
		if (this.mountedLiveId !== live.node.id || (phaseChanged && live.phase !== "streaming")) {
			this.render();
			return;
		}
		if (phaseChanged) {
			const card = this.contentEl.querySelector?.(`[data-study-node="${live.node.id}"]`);
			if (card && !card.querySelector?.('[data-badge="live"]')) {
				this.render();
				return;
			}
		}
		this.pendingLive = live;
		const win = this.contentEl.doc?.defaultView;
		if (!win?.requestAnimationFrame) {
			this.pendingLive = undefined;
			this.patchLiveDom(live);
			return;
		}
		if (!this.streamFrame) {
			this.streamFrame = win.requestAnimationFrame(() => {
				this.streamFrame = 0;
				const next = this.pendingLive;
				this.pendingLive = undefined;
				if (next && !this.closed) this.patchLiveDom(next);
			});
		}
	}
	private patchLiveDom(live: TopicLiveNodeState): void {
		const card = this.contentEl.querySelector?.(`[data-study-node="${live.node.id}"]`) as HTMLElement | null;
		if (card) {
			card.dataset.livePhase = live.phase;
			const titleBtn = card.querySelector?.('[data-study-action="map-select"]') as HTMLButtonElement | null;
			if (titleBtn && live.title) { titleBtn.setText(live.title); titleBtn.title = live.title; }
			const badge = card.querySelector?.('[data-badge="live"]') as HTMLElement | null;
			badge?.setText(livePhaseLabels[live.phase]);
		} else if (this.mountedLiveId !== live.node.id) {
			this.render();
			return;
		}
		if (this.controller.ui.selectedId !== live.node.id) return;
		const answer = this.contentEl.querySelector?.(`[data-answer-node="${live.node.id}"]`) as HTMLElement | null;
		if (!answer) return;
		const phaseEl = answer.querySelector?.(".rar-study-live-phase") as HTMLElement | null;
		phaseEl?.setText(livePhaseLabels[live.phase]);
		const body = answer.querySelector?.(".rar-study-stream-body") as HTMLElement | null;
		if (!body || !live.content) return;
		this.streamComp?.unload();
		this.streamComp = new Component();
		this.streamComp.load();
		body.empty();
		const serial = this.renderId;
		const md = safeLearningMarkdown(live.content);
		try { void MarkdownRenderer.render(this.app, md, body, "", this.streamComp).catch(() => { if (!this.closed && serial === this.renderId) body.setText(live.content); }); }
		catch { body.setText(live.content); }
	}
	private displayStudy() {
		const c = this.controller, s = c.study!;
		const live = c.live && c.live.topicId === c.topicId && c.live.route === c.route ? c.live : undefined;
		if (!live) return { nodes: s.nodes, graph: s.graph, selected: c.selected, live: undefined };
		const idx = s.nodes.findIndex(n => n.id === live.node.id);
		const liveNode: TopicStudyNode = {
			...live.node,
			title: live.title || live.node.question,
			content: live.content,
			status: "interrupted",
			attempts: [{
				requestId: "e-00000000-0000-0000-0000-000000000000",
				provider: "",
				model: "",
				promptVersion: STUDY_PROMPT_VERSION,
				date: "",
				contextIds: [],
				omitted: 0,
				evidence: {
					materials: live.materials,
					citations: live.citations,
					sent: live.sent,
					coverage: live.coverage,
					scan: live.scan,
					...(live.images ? { images: live.images } : {}),
					...(live.web ? { web: live.web } : {}),
				},
			}],
		};
		if (idx >= 0) {
			const nodes = [...s.nodes];
			nodes[idx] = liveNode;
			return { nodes, graph: s.graph, selected: nodes.find(n => n.id === c.ui.selectedId), live };
		}
		const nodes = [...s.nodes, liveNode];
		const graph = {
			mainIds: live.node.branchId ? s.graph.mainIds : [...s.graph.mainIds, live.node.id],
			branches: live.node.branchId
				? (s.graph.branches.some(b => b.id === live.node.branchId)
					? s.graph.branches.map(b => b.id === live.node.branchId ? { ...b, nodeIds: [...b.nodeIds, live.node.id] } : b)
					: [...s.graph.branches, { id: live.node.branchId, parentNodeId: live.node.parentId!, nodeIds: [live.node.id] }])
				: s.graph.branches,
			collapsed: s.graph.collapsed,
		};
		return { nodes, graph, selected: nodes.find(n => n.id === c.ui.selectedId), live };
	}
	private showError(error: unknown): void { this.controller.message = String(error); this.render(); }
	private renderRecoveries(root: HTMLElement): void {
		const c = this.controller;
		if (!c.recoveries.length) return;
		const panel = root.createDiv("rar-study-recovery");
		for (const item of c.recoveries) {
			const detail = panel.createEl("details");
			detail.open = true;
			detail.createEl("summary", { text: "回答尚未保存 · " + item.question.slice(0, 80) });
			detail.createEl("p", { text: "仅在本次插件运行期间保留。关闭应用前请复制或补交。", cls: "rar-study-fallback" });
			const actions = detail.createDiv("rar-study-tools");
			this.button(actions, "复制回答", "copy-unpublished", async () => {
				try {
					const clipboard = this.contentEl.doc?.defaultView?.navigator?.clipboard ?? navigator.clipboard;
					await clipboard.writeText(item.text);
					c.message = "已复制未保存的回答。"; this.render();
				} catch { this.showError("无法写入剪贴板，请选中下方回答手动复制。"); }
			});
			if (item.canSave) this.button(actions, "确认补交回答", "save-unpublished", () => c.saveUnpublished(item.requestId), c.busy);
			else detail.createEl("p", { text: "原请求或后续记录无法确认兼容，仅可复制。", cls: "rar-study-muted" });
			detail.createEl("pre", { text: item.text });
			const sources = detail.createEl("details");
			sources.createEl("summary", { text: "原请求资料 · " + scopeNames[item.evidence.materials.mode] + " · " + item.requestId });
			for (const [i, cite] of item.evidence.citations.entries()) {
				sources.createEl("p", { text: "[" + (i + 1) + "] " + cite.title + " · " + cite.source });
				renderTopicCitation(sources, cite, item.evidence.sent?.[i]);
			}
			for (const [i, src] of (item.evidence.web?.sources || []).entries()) sources.createEl("p", { text: "[网络 W" + (i + 1) + "] " + src.title + " · " + src.url });
			for (const image of item.evidence.images || []) sources.createEl("p", { text: "附图 · " + image.label });
		}
	}
	private returnButton(root: HTMLElement): void {
		const source = this.source;
		if (this.passageCheck?.error) root.createSpan({ text: this.passageCheck.error, cls: "rar-study-fallback" });
		if (source.passage || source.origin) this.button(root, source.passage ? "返回论文原段" : "返回原处", "return-passage", () => { void openTopicSource(this.host, source).catch(e => this.showError(e)); });
	}
	render(): void {
		if (this.closed || this.navigation.visible?.() === false) return;
		const c = this.controller, s = c.study;
		this.renderId++;
		const win = this.contentEl.doc?.defaultView;
		if (this.streamFrame && win?.cancelAnimationFrame) win.cancelAnimationFrame(this.streamFrame);
		this.streamFrame = 0; this.pendingLive = undefined; this.mountedLiveId = "";
		this.streamComp?.unload(); this.streamComp = undefined;
		this.renderer?.unload(); this.renderer = new Component(); this.renderer.load(); this.contentEl.empty(); this.contentEl.addClass("rar-study");
		if (!s?.nodes.length) this.cards.clear();
		if (s) { this.renderTopicMap(); return; }
		this.mountedLiveId = "";
		const header = this.contentEl.createDiv("rar-study-header"), title = header.createDiv(); title.createEl("h1", { text: "主题学习" });
		title.createEl("p", { text: "开发预览 · 一般知识讲解，尚未完成独立教学审阅。", cls: "rar-study-muted" });
		this.button(header, "← 主题学习", "back-topics", () => { void this.navigation.back().catch(e => this.showError(e)); }, c.busy);
		this.contentEl.createEl("p", { text: "这里使用模型一般知识，不代表已核验的论文或库内证据。理解状态由你手动标记，生成讲解不表示已经掌握。", cls: "rar-study-intro" });
		this.returnButton(header);
		this.renderRecoveries(this.contentEl);
		const tools = this.contentEl.createDiv("rar-study-tools"), routes = tools.createEl("label", { cls: "rar-study-field" }); routes.createSpan({ text: "已固定的学习路线" });
		const picker = routes.createEl("select", { attr: { "aria-label": "选择学习记录" } }); picker.createEl("option", { value: "", text: "选择已经开始的学习记录" });
		for (const r of c.routes) picker.createEl("option", { value: r.digest, text: `${r.title} · ${r.goal.slice(0, 60)} · ${r.digest.slice(0, 6)}` });
		picker.value = c.route; picker.disabled = c.busy; picker.onchange = () => { void this.open(c.topicId, picker.value); };
		this.button(tools, "重新读取", "refresh", () => { void c.refresh(); }, c.busy);
		if (this.host.openAnswerExcerptBrowser) this.button(tools, "学习回答摘录", "excerpts", () => this.host.openAnswerExcerptBrowser!(), c.busy);
		if (c.hasDrafts) this.button(tools, "清空问题、附图与联网选择", "clear-drafts", () => c.clearDrafts(), c.busy);
		const status = this.contentEl.createDiv({ cls: "rar-study-status", attr: { role: "status", "aria-live": "polite" } });
		if (c.busy) status.createEl("p", { text: c.generating ? "正在生成当前节点…" : "正在读取学习记录…" });
		if (c.message) status.createEl("p", { text: c.message });
		if (c.generating) this.button(status, "取消生成", "cancel", () => c.cancel());
		this.contentEl.createEl("p", { text: "选择已有学习记录，或从主题学习页开始。", cls: "rar-study-muted" });
	}
	private renderTopicMap(): void {
		const c = this.controller, s = c.study!, view = this.displayStudy(), root = this.contentEl.createDiv("rar-study-page");
		this.mountedLiveId = view.live?.node.id || "";
		if (!this.materials) {
			const last = s.nodes[s.nodes.length - 1];
			const draft = last && topicPartialDraft(last);
			this.materials = (draft ? draft.evidence : last?.attempts.slice(-1)[0]?.evidence)?.materials || s.session.materials || {mode:"free",papers:[]};
		}
		const heading = root.createDiv("rar-study-map-heading");
		const titleGroup = heading.createDiv("rar-study-map-title-group");
		const back = this.button(titleGroup, "", "back-topics", () => {
			void this.navigation.back().catch(e => this.showError(e));
		}, c.locked);
		back.title = "返回主题学习";
		back.setAttribute("aria-label", back.title);
		setIcon(back.createSpan({ attr: { "aria-hidden": "true" } }), "arrow-left");
		back.createSpan({ text: "主题学习", cls: "rar-study-control-label" });
		const topic = mapTitle(s.session.intent.topic, s.session.intent.goal);
		const headingTitle = titleGroup.createEl("h1", { text: view.nodes.length ? topic.text : "学习导图" });
		if (view.nodes.length) {
			headingTitle.title = topic.full;
			titleGroup.createSpan({ text: `${view.nodes.length} 节点`, cls: "rar-study-map-stat" });
			const reviewNodes = view.nodes.filter(n => n.understanding?.state === "revisit" || n.understanding?.state === "question");
			if (reviewNodes.length) {
				const reviewPill = this.button(titleGroup, `待复习 ${reviewNodes.length}`, "cycle-review", () => {
					const idx = reviewNodes.findIndex(n => n.id === c.ui.selectedId);
					const next = reviewNodes[(idx + 1) % reviewNodes.length];
					this.revealNode(next.id);
				}, c.locked);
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
		topicModelControl(bar, this.host, c.busy, id => { void this.host.setTopicDefaultProfileId(id).then(() => this.render()).catch(e => this.showError(e)); }, this.model, () => this.render());
		if (this.host.openSavedContent) this.button(bar, "已保存内容", "saved-content", () => this.host.openSavedContent!({ kind: "topic", id: s.session.id, title: s.session.intent.topic }), c.locked);
		const editRoute = this.navigation.editRoute;
		if (editRoute && (s.session.plan?.modules.length || 0) > 1) this.button(bar, "查看/编辑路线", "edit-route", () => { void editRoute().catch(e => this.showError(e)); }, c.busy);
		this.returnButton(bar);
		if (c.hasDrafts && !this.expanded) this.button(bar, "清空问题、附图与联网选择", "clear-drafts", () => c.clearDrafts(), c.busy);
		if (c.generating) this.button(bar,"取消生成","cancel",()=>c.cancel());
		if (c.message) bar.createSpan({ text: c.message, cls: "rar-study-status", attr: { role: "status" } });
		this.renderRecoveries(root);
		const showSide = layout === "side" && this.expanded && !!view.selected;
		const columns = root.createDiv(showSide ? "rar-study-body is-split" : "rar-study-body"), map = columns.createDiv("rar-study-map-panel");
		if (!view.nodes.length) {
			const start = map.createDiv("rar-topic-root");
			start.createEl("h2", { text: topic.text }).title = topic.full;
			start.addClass("is-empty");
			if (s.session.intent.goal !== s.session.intent.topic) start.createEl("p", { text: s.session.intent.goal, cls: "rar-study-muted" });
			const actions = start.createDiv("rar-topic-compose-actions");
			const chipsRoot = start.createDiv("rar-study-compose-extras");
			this.renderScope(actions);
			const rootImgs = this.pendingImages.__root__ || [];
			attachTopicComposerExtras({
				app: this.app, host: this.host, model: this.model.current, doc: this.contentEl.doc, actionsRoot: actions, chipsRoot,
				send: "next", materials: this.materials!, images: rootImgs, requestWeb: Boolean(this.webDrafts.__root__), disabled: c.busy, studyAttr: true,
				webInput: () => { const first = s.session.plan!.modules[0]; return topicWebInput(s.session, first.question, first.id); },
				onImagesChange: next => { if (next.length) this.pendingImages.__root__ = next; else delete this.pendingImages.__root__; this.render(); },
				onWebChange: next => { if (next) this.webDrafts.__root__ = true; else delete this.webDrafts.__root__; this.render(); },
				onError: msg => this.showError(msg),
			});
			if (!this.modelReady && !this.model.needsChoice) start.createEl("p", { text: "请在插件设置中连接并测试讲解模型，再回答这个问题。", cls: "rar-study-muted" });
			this.button(actions, "回答这个问题", "next", () => { void this.generate({ kind: "next" }); }, c.busy || !this.modelReady || !this.canSendImages(rootImgs)).addClass("mod-cta");
			return;
		}
		if (s.graph.mainIds.length < s.session.plan!.modules.length) {
			bar.createSpan({ cls: "rar-question-status", text: topicSendStatus(this.model.current, this.materials), attr: { "data-topic-send": "next" } });
			this.button(bar, "讲解下一单元", "next", () => this.generate({kind:"next"}), c.busy || !this.modelReady || s.nodes.filter(n=>!n.branchId).slice(-1)[0]?.status !== "done");
		}
		if (c.selected?.status === "done") this.button(bar, "导出学习记录", "export", () => {
			this.exportModal?.close(); this.exportModal = new TopicExportModal(this.app,this.host.getTopicExports(),c.topicId,c.route,c.ui.selectedId,p=>this.host.openTopicExport(p)); this.exportModal.open();
		}, c.locked);
		if (showSide) columns.style.setProperty("--rar-study-map-width", `${Math.round(this.mapSplit * 100)}%`);
		this.renderMap(map, heading.createDiv("rar-study-map-tools"), layout === "inline" && this.expanded ? view.selected : undefined, view);
		if (showSide && view.selected) {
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
			this.renderAnswer(columns.createDiv("rar-study-conversation"), view.selected, view.nodes);
		}
	}
	private renderScope(root: HTMLElement): void {
		const current = this.materials || { mode: "free" as const, papers: [] };
		topicScopeControl(this.app, root, current, () => this.host.topicPaperChoices(), value => {
			this.materials = value; this.render(); this.persist();
		}, this.controller.busy);
	}
	private toggleNode(id: string): void {
		this.expanded = !this.expanded || this.controller.ui.selectedId !== id;
		if (this.expanded) this.focusMap = true;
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
	private renderAnswer(root: HTMLElement, node: TopicStudyNode, nodes = this.controller.study?.nodes): void {
		const c = this.controller, article = root.createEl("article"); article.dataset.answerNode = node.id;
		const isLive = c.live?.topicId === c.topicId && c.live?.route === c.route && c.live.node.id === node.id ? c.live : undefined;
		const nodeList = nodes || c.study?.nodes;
		const ancestors = nodeList?.some(n => n.id === node.id) ? activeTreeLineage(nodeList, node.id).slice(0, -1) : [];
		if (ancestors.length) {
			const crumbs = article.createEl("nav", { cls: "rar-study-breadcrumbs", attr: { "aria-label": "追问路径" } });
			for (const [idx, anc] of ancestors.entries()) {
				if (idx > 0) crumbs.createSpan({ text: "›", cls: "rar-study-crumb-sep" });
				const ancLabel = mapTitle(anc.title, anc.question);
				const btn = this.button(crumbs, ancLabel.text, "breadcrumb", () => {
					this.expanded = true; this.focusMap = true; c.select(anc.id);
				}, c.locked);
				btn.title = ancLabel.full;
			}
		}
		const heading = article.createDiv("rar-study-answer-heading");
		const title = mapTitle(node.title, node.question);
		heading.createEl("h3", { text: title.text, attr: { tabindex: "-1" } }).title = title.full;
		this.button(heading, "收起问答", "close-answer", () => this.toggleNode(node.id), c.locked);
		const parent = nodeList?.find(n => n.id === node.parentId);
		const quiz = isAssessment(node), feedback = parent && isFeedback(node, parent);
		const sepIdx = node.question.indexOf("\n\n参考选段");
		const primaryQ = (sepIdx >= 0 ? node.question.slice(0, sepIdx) : node.question).trim();
		const start = node.id === c.study?.graph.mainIds[0] ? c.study.session : undefined;
		const saved = start?.passage;
		const savedGoal = start?.intent.goal ?? "", offset = savedGoal.indexOf("\n\n参考选段");
		const passageRef = quiz ? assessmentPassage(node) : saved ? saved.quote
			: offset >= 0 ? savedGoal.slice(offset + 2).trim() : sepIdx >= 0 ? node.question.slice(sepIdx + 2).trim() : "";
		if (feedback) {
			article.createEl("p", { text: "自测题：" + assessmentQuestion(parent), cls: "rar-study-question" });
			article.createEl("p", { text: "我的作答：" + node.question });
			article.createEl("strong", { text: "AI 反馈" });
		} else if (quiz) article.createEl("strong", { text: "AI 自测题" });
		else if (primaryQ && primaryQ !== title.full) article.createEl("p", { text: "问题：" + primaryQ, cls: "rar-study-question" });
		if (passageRef) {
			const refBox = article.createEl("details", { cls: "rar-study-passage-ref" });
			refBox.createEl("summary", { text: "附带参考选段" });
			refBox.createEl("p", { text: passageRef });
		}
		const labels = statusLabels;
		let content: HTMLElement | undefined;
		const partial = isLive ? undefined : topicPartialDraft(node);
		const evidence = partial ? partial.evidence : node.attempts.slice(-1)[0]?.evidence;
		const stateText = isLive ? livePhaseLabels[isLive.phase] : labels[node.status];
		if (partial) article.createEl("p", { text: "草稿与资料来自第 " + (partial.index + 1) + " 次请求。", cls: "rar-study-muted" });
		article.createEl("p", { text: stateText + " · " + scopeNames[evidence?.materials.mode || "free"] + (evidence?.images?.length ? " · 附图 " + evidence.images.length + " 张" : "") + (evidence?.web ? " · 已请求联网" : ""), cls: "rar-study-muted" });
		const usage = citationUsage(node.status === "done" ? node.content : "", evidence?.citations.length ?? 0);
		if (node.status === "done" && (evidence?.citations.length || usage.invalid.size)) {
			article.createEl("p", { text: usage.summary, cls: usage.invalid.size || !usage.used.size ? "rar-study-fallback" : "rar-study-muted" });
		}
		const summary = isLive?.phase === "retrieving" ? undefined : retrievalSummary(evidence);
		if (summary && evidence) {
			const warning = excerptWarning(evidence.scan);
			if (warning) article.createEl("p", { text: warning, cls: "rar-study-fallback" });
			const details = article.createEl("details", { cls: "rar-study-retrieval" });
			details.createEl("summary", { text: `检索摘要 · ${summary.scope} · 命中 ${summary.count} 条片段` });
			if (summary.distribution) details.createEl("p", { text: summary.distribution, cls: "rar-study-muted" });
			if (evidence.scan) {
				const { files, pdfReads, pdfBytes, libraryReads, rankingReads } = evidence.scan;
				const steps = [libraryReads && "文献核验 " + libraryReads + " 次", rankingReads && "笔记排序 " + rankingReads + " 次"].filter(Boolean);
				const total = "文件扫描共 " + files + " 次" + (steps.length ? "（含" + steps.join("、") + "）" : "");
				details.createEl("p", { text: total + " · 正文检索读取 PDF " + pdfReads + " 份，共 " + pdfBytes.toLocaleString() + " 字节", cls: "rar-study-muted" });
			}
			if (summary.fallback && node.status === "done") article.createEl("p", { text: summary.fallback, cls: "rar-study-fallback" });
			const citations = details.createDiv("rar-study-citations");
			for (const [i,cite] of evidence.citations.entries()) {
				const btn = this.button(citations, "[" + (i+1) + "] " + cite.kind + " · " + cite.title + (cite.page ? " · 第 " + cite.page + " 页" : ""), "citation", () => { void this.host.openTopicCitation(cite).catch(e=>{c.message=String(e);this.render();}); });
				btn.dataset.citationKind = cite.kind;
				if (cite.section) btn.title = cite.section;
				const range = isLive && !evidence.sent ? "" : sentRangeLabel(cite, evidence.sent?.[i]);
				const detail = [citationOrigin(evidence, i + 1), range].filter(Boolean).join(" · ");
				if (detail) citations.createSpan({ text: detail, cls: "rar-study-muted" });
			}
		}
		const web = partial ? evidence?.web : evidence?.web && topicAnswerWeb(c.study!, node);
		if (web) {
			const webSources = web.sources;
			const webBox = article.createEl("details", { cls: "rar-study-web-sources" });
			webBox.createEl("summary", { text: (web.mode === "native" ? "回答提供的新增链接" : "Tavily 返回的来源") + " · " + webSources.length + " 条（与库内证据严格区分）" });
			if (web.warning) webBox.createEl("p", { text: web.warning, cls: "rar-study-muted" });
			if (webSources.length) {
				const links = webBox.createDiv("rar-study-citations");
				for (const [i, src] of webSources.entries()) {
					const btn = this.button(links, `[网络 W${i + 1}] ${src.title || src.url}`, "web-source", () => {
						this.host.openExternalTopicUrl?.(src.url);
					});
					btn.dataset.citationKind = "web";
					btn.title = src.url;
				}
			}
		}
		if (isLive) {
			article.createEl("p", { text: livePhaseLabels[isLive.phase], cls: "rar-study-live-phase" });
			const body = article.createDiv("rar-study-answer rar-study-stream-body");
			if (isLive.content) {
				const serial = this.renderId;
				const md = safeLearningMarkdown(isLive.content);
				try { void MarkdownRenderer.render(this.app, md, body, "", this.renderer!).catch(() => { if (!this.closed && serial === this.renderId) body.setText(isLive.content); }); }
				catch { body.setText(isLive.content); }
			} else {
				body.createEl("p", { text: "正在组织讲解… 你可以继续浏览或切换其他节点。", cls: "rar-study-muted" });
			}
			const liveActions = article.createDiv("rar-study-tools");
			this.button(liveActions, "取消生成", "cancel", () => c.cancel());
			return;
		}
		if (node.status === "done") {
			const serial = this.renderId;
			content = article.createDiv("rar-study-answer");
			try { void MarkdownRenderer.render(this.app, topicAnswerMarkdown(node), content, "", this.renderer!).then(() => {
				if (!this.closed && serial === this.renderId && content && evidence?.citations.length) this.linkCitations(content, evidence.citations, evidence.sent);
			}).catch(() => { if (!this.closed && serial === this.renderId) content?.setText(node.content); }); }
			catch { content.setText(node.content); }
		} else {
			const lastAttempt = node.attempts[node.attempts.length - 1];
			article.createEl("p", { text: lastAttempt?.result?.error || "没有已提交的返回正文，重载不会自动重发请求。" });
			if (partial) {
				article.createEl("p", { text: "已保留未完成的草稿。继续生成沿用这份草稿的资料片段和网页，不重新检索。", cls: "rar-study-partial-banner" });
				const serial = this.renderId;
				const partialEl = article.createDiv("rar-study-answer rar-study-partial-preview");
				const safePartial = safeLearningMarkdown(partial.content);
				try { void MarkdownRenderer.render(this.app, safePartial, partialEl, "", this.renderer!).catch(() => { if (!this.closed && serial === this.renderId) partialEl.setText(partial.content); }); }
				catch { partialEl.setText(partial.content); }
			}
			const retry = article.createDiv("rar-topic-compose-actions");
			const chipsRoot = article.createDiv("rar-study-compose-extras");
			this.renderScope(retry);
			const retryImgs = quiz ? [] : this.pendingImages[node.id] || [];
			if (!quiz) attachTopicComposerExtras({
				app: this.app, host: this.host, model: this.model.current, doc: this.contentEl.doc, actionsRoot: retry, chipsRoot,
				send: "retry", materials: this.materials!, images: retryImgs, requestWeb: Boolean(this.webDrafts[node.id]), disabled: c.busy, studyAttr: true,
				webInput: () => topicWebInput(c.study!.session, node.question, node.moduleId),
				onImagesChange: next => { if (next.length) this.pendingImages[node.id] = next; else delete this.pendingImages[node.id]; this.render(); },
				onWebChange: next => { if (next) this.webDrafts[node.id] = true; else delete this.webDrafts[node.id]; this.render(); },
				onError: msg => this.showError(msg),
			});
			if (quiz) retry.createSpan({ cls: "rar-question-status", text: topicSendStatus(this.model.current, this.materials!), attr: { "data-topic-send": "retry" } });
			if (partial) {
				const useWeb = Boolean(!quiz && this.webDrafts[node.id] && this.model.current?.webSearch !== false);
				const issue = quiz && (evidence?.web || evidence?.images?.length)
					? "旧自测草稿带有附图或联网资料，请重新生成自测题。"
					: continuationIssue(evidence, this.materials, retryImgs.length, useWeb);
				if (issue) article.createEl("p", { text: issue, cls: "rar-study-fallback" });
				const contBtn = this.button(retry, "继续生成", "continue", () => this.generate({
					kind: "retry", nodeId: node.id, continueFrom: partial.text, draftRequestId: partial.requestId,
				}), Boolean(issue) || c.busy || !this.modelReady || !this.canSendImages(retryImgs));
				contBtn.addClass("mod-cta");
			}
			this.button(retry, partial ? "重新生成" : "重试此节点", "retry", () => this.generate({ kind: "retry", nodeId: node.id }), c.busy || !this.modelReady || !this.canSendImages(retryImgs));
		}
		const history = article.createEl("details"); history.createEl("summary", { text: `${node.attempts.length} 次请求与用量记录` });
		for (const [index, attempt] of node.attempts.entries()) {
			const draft = index === partial?.index ? undefined : topicAttemptDraft(node, index);
			if (draft) {
				const saved = history.createEl("details");
				saved.createEl("summary", { text: "查看第 " + (index + 1) + " 次请求的草稿" });
				saved.createEl("pre", { text: draft.text });
				for (const [i, cite] of (draft.evidence?.citations || []).entries()) saved.createEl("p", { text: "[" + (i + 1) + "] " + cite.title + " · " + cite.source });
				for (const [i, src] of (draft.evidence?.web?.sources || []).entries()) saved.createEl("p", { text: "[网络 W" + (i + 1) + "] " + src.title + " · " + src.url });
			}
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
		const { passage } = this.source;
		if (passage) {
			this.button(understanding, "让 AI 问我一道题", "ask-assessment", () => this.generate({ kind: "assessment", parentId: node.id, quote: passage.quote }), c.busy || !this.modelReady);
			understanding.createSpan({ cls: "rar-question-status", text: topicSendStatus(this.model.current, this.materials!), attr: { "data-topic-send": "assessment" } });
		}
		const last = c.study!.graph.branches.find(b => b.id === node.branchId)?.nodeIds.slice(-1)[0];
		const newBranch = Boolean(node.branchId && last !== node.id);
		const hasBranchChildren = c.study!.nodes.some(n => n.parentId === node.id && n.branchId);
		if (evidence?.coverage?.length) {
			const rows = evidence.coverage, covered = rows.filter(row => row.numbers.length).length;
			const prepare = (papers: string[], question: string) => {
				if (c.busy) return;
				if (c.hasDraft(node.id)) { this.showError("请先发送或清空此节点的草稿，再切换补查范围。"); return; }
				this.materials = { mode: "selected", papers };
				c.ui.drafts[node.id] = question;
				this.render(); this.persist();
			};
			const details = article.createEl("details", { cls: "rar-study-retrieval" });
			const unit = rows.some(row => row.supplement) ? " 份资料" : " 篇";
			details.createEl("summary", { text: "已选 " + rows.length + unit + "，本轮覆盖 " + covered + unit + (covered < rows.length ? " · 部分资料没有检索到可用片段" : "") });
			for (const [index, row] of rows.entries()) details.createEl("p", { text: [rows.length > 1 && "资料 " + (index + 1), row.title, row.supplement, coverageLabel(row, usage.used, true)].filter(Boolean).join(" · "), cls: row.numbers.length ? "rar-study-muted" : "rar-study-fallback" });
			const remaining = quiz ? [] : rows.filter(row => row.status === "limit");
			for (let i = 0; i < remaining.length; i += TOPIC_CITATION_LIMIT) {
				const batch = remaining.slice(i, i + TOPIC_CITATION_LIMIT);
				this.button(details, "选择未覆盖的第 " + (1 + i / TOPIC_CITATION_LIMIT) + " 批（" + batch.length + " 篇）", "select-batch", () => {
					prepare(batch.map(r => r.id), primaryQ);
				}, c.busy);
			}
			if ((rows.length > 1 || rows[0].comparison) && rows.some(row => !row.supplement) && (!isLive || evidence.sent || !evidence.citations.length)) renderTopicComparison(article, c.study!.nodes, node, evidence, usage.used,
				cite => { void this.host.openTopicCitation(cite).catch(error => this.showError(error)); }, quiz ? undefined : prepare, c.busy);
		}
		const field = article.createEl("label", { cls: "rar-study-field" });
		const fieldHead = field.createDiv({ cls: "rar-study-field-head" });
		fieldHead.createSpan({ text: quiz ? "我的作答" : "沿此节点追问" });
		fieldHead.createSpan({
			text: (newBranch || (!node.branchId && hasBranchChildren) ? "将分出新支线" : node.branchId ? "继续当前支线" : "开启追问支线") + " · Ctrl/⌘ + Enter 发送",
			cls: "rar-study-field-hint",
		});
		const input = field.createEl("textarea", { attr: { placeholder: quiz ? "写下答案，请 AI 给出反馈…" : "写下想继续探讨的问题…", rows: "3", maxlength: "2000", "aria-label": quiz ? "自测作答" : "主题追问" } }); input.value = c.ui.drafts[node.id] || ""; input.disabled = c.busy;
		const actions = article.createDiv("rar-study-tools");
		const chipsRoot = article.createDiv("rar-study-compose-extras");
		this.renderScope(actions);
		const nodeImgs = this.pendingImages[node.id] || [];
		const extras = attachTopicComposerExtras({
			app: this.app, host: this.host, model: this.model.current, doc: this.contentEl.doc, actionsRoot: actions, chipsRoot,
			send: "ask", materials: this.materials!, images: nodeImgs, requestWeb: Boolean(this.webDrafts[node.id]), disabled: c.busy, textarea: input, studyAttr: true,
			webInput: () => topicWebInput(c.study!.session, input.value.trim(), null),
			onImagesChange: next => { if (next.length) this.pendingImages[node.id] = next; else delete this.pendingImages[node.id]; this.render(); },
			onWebChange: next => { if (next) this.webDrafts[node.id] = true; else delete this.webDrafts[node.id]; this.render(); },
			onError: msg => this.showError(msg),
		});
		const disabled = () => c.busy || !this.modelReady || !input.value.trim() || !this.canSendImages(nodeImgs);
		const follow = this.button(actions, quiz ? "提交作答" : "追问", "ask", () => this.generate({
			kind: "ask", parentId: node.id, question: input.value, newBranch,
		}), disabled());
		const clarify = quiz && this.button(actions, "作为普通追问", "clarify", () => this.generate({
			kind: "ask", parentId: node.id, question: input.value, newBranch: true, followup: true,
		}), disabled());
		follow.addClass("mod-cta");
		const updateDraft = () => {
			c.ui.drafts[node.id] = input.value;
			extras.updatePreview();
			follow.disabled = disabled();
			if (clarify) clarify.disabled = follow.disabled;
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
	private linkCitations(root: HTMLElement, citations: TopicCitation[], sent?: TopicSentRange[]): void {
		const doc = root.ownerDocument;
		if (!doc?.createTreeWalker) return;
		const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */), texts: Text[] = [];
		while (walker.nextNode()) {
			const text = walker.currentNode as Text;
			if (text.data.includes("[") && !text.parentElement?.closest("a, button, code, pre, .math, mjx-container")) texts.push(text);
		}
		for (const text of texts) {
			const fragment = doc.createDocumentFragment();
			let start = 0;
			for (const match of text.data.matchAll(/\[(\d+)\]/g)) {
				const cite = citations[Number(match[1]) - 1];
				if (!cite) continue;
				fragment.append(text.data.slice(start, match.index));
				const button = doc.createElement("button");
				button.type = "button"; button.className = "rar-study-inline-cite"; button.textContent = match[0];
				button.title = "预览出处 · " + cite.title;
				button.onclick = () => {
					const modal = new Modal(this.app);
					modal.setTitle(match[0] + " " + cite.title);
					modal.contentEl.createEl("p", { text: [cite.kind, cite.section, cite.page && "第 " + cite.page + " 页"].filter(Boolean).join(" · ") });
					renderTopicCitation(modal.contentEl, cite, sent?.[Number(match[1]) - 1]);
					this.button(modal.contentEl, "打开原文", "open-citation", () => {
						modal.close(); void this.host.openTopicCitation(cite).catch(error => this.showError(error));
					});
					modal.open();
				};
				fragment.append(button); start = match.index! + match[0].length;
			}
			if (start) { fragment.append(text.data.slice(start)); text.replaceWith(fragment); }
		}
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
	private renderCard(canvas: HTMLElement, node: TopicStudyNode, point: TopicMapNodeLayout, inline: boolean, isAncestor = false, live?: TopicLiveNodeState, nodes?: TopicStudyNode[]): HTMLElement {
		const c = this.controller, card = canvas.createDiv("rar-study-map-node");
		card.dataset.studyNode = node.id;
		const mark = node.understanding?.state || "unmarked";
		card.dataset.understanding = mark;
		card.dataset.nodeRole = node.branchId ? "branch" : "main";
		card.dataset.status = node.status;
		if (live) card.dataset.livePhase = live.phase;
		if (point.hiddenCount) card.dataset.collapsed = "true";
		if (isAncestor) card.dataset.lineage = "ancestor";
		card.style.width = point.width + "px";
		if (!inline) {
			card.style.height = point.height + "px";
			card.addEventListener("click", event => {
				if (c.locked) return;
				const target = event.target as HTMLElement | null;
				if (target?.closest?.("button, a, input, select, textarea, summary, details, .rar-study-conversation")) return;
				this.toggleNode(node.id);
			});
		}
		const label = mapTitle(node.title, node.question);
		const title = this.button(card, label.text, "map-select", () => this.toggleNode(node.id), c.locked);
		title.title = label.full;
		title.setAttribute("aria-label", label.full);
		title.setAttribute("aria-expanded", String(this.expanded && c.ui.selectedId === node.id));
		title.setAttribute("aria-current", String(c.ui.selectedId === node.id));
		const cleanQ = node.question.split("\n\n参考选段", 1)[0].trim().replace(/\s+/g, " ");
		if (!inline && cleanQ && cleanQ !== label.full && cleanQ !== label.text) card.createDiv({ text: cleanQ, cls: "rar-study-map-subtitle" });
		const partial = live ? undefined : topicPartialDraft(node);
		const evidence = partial ? partial.evidence : node.attempts.slice(-1)[0]?.evidence;
		const meta = card.createDiv("rar-study-map-meta");
		meta.createSpan({ text: scopeNames[evidence?.materials.mode || "free"] }).dataset.badge = "scope";
		if (evidence?.citations.length) meta.createSpan({ text: "片段 " + evidence.citations.length }).dataset.badge = "citations";
		else if (!live && node.status === "done" && retrievalSummary(evidence)?.fallback) meta.createSpan({ text: evidence?.web || evidence?.images?.length ? "无库内命中" : "一般知识" }).dataset.badge = "fallback";
		if (evidence?.images?.length) meta.createSpan({ text: "附图 " + evidence.images.length }).dataset.badge = "images";
		if (evidence?.web) meta.createSpan({ text: "联网" }).dataset.badge = "web";
		if (live) meta.createSpan({ text: livePhaseLabels[live.phase] }).dataset.badge = "live";
		else if (node.status !== "done") meta.createSpan({ text: statusLabels[node.status] }).dataset.badge = "status";
		else if (mark !== "unmarked") meta.createSpan({ text: UNDERSTANDING_LABELS[mark], cls: "rar-study-map-mark" }).dataset.badge = "mark";
		if (partial || c.hasDraft(node.id)) meta.createSpan({ text: "草稿" }).dataset.badge = "draft";
		const tools = card.createDiv("rar-study-card-tools");
		if (point.hasChildren) {
			const fold = this.button(tools, point.hiddenCount ? `展开 (+${point.hiddenCount})` : "收起", "collapse", () => {
				if (!point.hiddenCount && this.expanded && this.host.getTopicLayout() === "inline" && c.ui.selectedId !== node.id) {
					const current = this.displayStudy().nodes;
					if (current.some(n => n.id === c.ui.selectedId) && activeTreeLineage(current, c.ui.selectedId).some(n => n.id === node.id)) this.expanded = false;
				}
				c.toggle(node.id);
			}, c.locked);
			fold.setAttribute("aria-expanded", String(!point.hiddenCount));
		}
		if (live) {
			this.button(tools, "取消", "cancel", () => c.cancel());
		} else if (node.status === "done") this.button(tools, "+ 追问", "quick-ask", () => {
			this.revealNode(node.id);
			this.contentEl.querySelector<HTMLTextAreaElement>(".rar-study-field textarea")?.focus();
		}, c.busy);
		else this.button(tools, "↻ 重试", "quick-retry", () => {
			void this.generate({ kind: "retry", nodeId: node.id });
		}, c.busy || !this.modelReady);
		if (inline) {
			card.addClass("is-inline-expanded");
			this.renderAnswer(card.createDiv("rar-study-conversation"), node, nodes);
		}
		return card;
	}
	private renderMap(root: HTMLElement, actions: HTMLElement, inline: TopicStudyNode | undefined, view: ReturnType<TopicStudyPanel["displayStudy"]>): void {
		const c = this.controller, doc = this.contentEl.doc;
		const nodes = view.nodes, graph = view.graph, live = view.live;
		const wasOverview = c.ui.zoom < 0.4;
		let refit = !inline && this.overview?.fit;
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
		if ((wasOverview || c.ui.zoom < 0.4) && (this.focusMap || this.mapSelection !== undefined && this.mapSelection !== c.ui.selectedId)) {
			c.ui.zoom = 1;
			if (this.overview) this.overview.fit = false;
			refit = false;
			this.focusMap = true;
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
		const calculate = () => layoutTopicMap(nodes, graph, { collapsed: c.ui.collapsed, expanded });
		let layout = calculate();
		const byId = new Map(nodes.map(n => [n.id, n]));
		const lineageIds = new Set(activeTreeLineage(nodes, c.ui.selectedId).map(n => n.id));
		const paths = layout.edges.map(() => svg.appendChild(doc.createElementNS("http://www.w3.org/2000/svg", "path")));
		// Reuse only passive, completed cards from the last frame. The selected answer,
		// live output and retry controls always belong to the current renderer.
		const previous = this.cards;
		this.cards = new Map();
		const cards = new Map<string, HTMLElement>();
		for (const point of layout.nodes) {
			const node = byId.get(point.id)!, selected = node.id === c.ui.selectedId;
			const ancestor = !selected && lineageIds.has(node.id);
			const stream = live?.node.id === node.id ? live : undefined;
			if (selected || stream || node.status !== "done") {
				cards.set(node.id, this.renderCard(canvas, node, point, inline?.id === node.id, ancestor, stream, nodes));
				continue;
			}
			const old = previous.get(node.id), draft = c.hasDraft(node.id), mark = node.understanding?.state;
			const { hasChildren, hiddenCount } = point;
			const reuse = old?.node === node && old.ancestor === ancestor && old.draft === draft && old.mark === mark &&
				old.busy === c.busy && old.locked === c.locked && old.hasChildren === hasChildren && old.hiddenCount === hiddenCount;
			const element = reuse ? canvas.appendChild(old.element) : this.renderCard(canvas, node, point, false, ancestor);
			this.cards.set(node.id, { node, element, ancestor, draft, mark, busy: c.busy, locked: c.locked, hasChildren, hiddenCount });
			cards.set(node.id, element);
		}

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
			const value = (c.ui.zoom < 0.01 ? "<1" : Math.round(c.ui.zoom * 100)) + "%";
			percent.setText((inline && c.ui.zoom < 0.9 || c.ui.zoom < 0.4) ? value + " · 恢复原大" : value);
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
				const card = cards.get(point.id);
				if (!card) return;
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
			if (step < 0 && previous <= 0.4) return;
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
			// Fit is an overview, independent of the manual reading zoom floor.
			c.ui.zoom = Math.min(1.2, clientWidth / layout.width, clientHeight / layout.height);
			scale();
			viewport.scrollLeft = viewport.scrollTop = 0;
			saveScroll();
		};
		const fitMap = () => {
			if (!viewport.clientWidth || !viewport.clientHeight) return;
			if (this.overview) this.overview.fit = true;
			if (expanded) {
				// Reserve the other branches' space before fitting a long answer.
				// Only the answer scrolls when its height would push zoom below 90%.
				const card = cards.get(expanded.nodeId);
				if (card) {
					const budget = Math.floor(viewport.clientHeight / 0.9);
					const otherRows = layoutTopicMap(nodes, graph, {
						collapsed: c.ui.collapsed, expanded: { ...expanded, height: budget },
					}).height - budget;
					card.style.maxHeight = Math.max(300, budget - otherRows) + "px";
					measure();
				}
			}
			centerMap();
		};
		this.button(actions, "适应全图", "fit-map", fitMap);
		iconButton("定位当前", "locate-fixed", "focus-map", () => { this.focusMap = true; c.select(c.ui.selectedId); }, c.locked || !view.selected);
		if (c.collapsibleIds.length) {
			const canCollapse = layout.nodes.some(n => n.hasChildren && !n.hiddenCount);
			iconButton(canCollapse ? "收起全部支线" : "展开全部支线", canCollapse ? "fold-vertical" : "unfold-vertical", "toggle-folds", () => {
				if (canCollapse && this.expanded && this.host.getTopicLayout() === "inline" && view.selected?.branchId) {
					this.expanded = false;
				}
				c.setAllCollapsed(canCollapse);
			}, c.locked);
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
			if (c.locked) return;
			const target = event.target as HTMLElement | null;
			if (target?.closest?.("button, a, input, select, textarea, .rar-study-map-node, .rar-study-conversation")) return;
			fitMap();
		});
		viewport.addEventListener("keydown", event => {
			const key = event.key, target = event.target as HTMLElement;
			if (c.locked || event.defaultPrevented) return;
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
			const next = topicMapNeighbor(layout, nodes, current, key);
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
			const card = cards.get(expanded.nodeId);
			if (!card) return;
			const height = card.offsetHeight;
			if (!(height > 0) || height === expanded.height) return;
			expanded.height = height;
			layout = calculate();
			position();
		}
		const expandedCard = expanded ? cards.get(expanded.nodeId) : undefined;
		if (expanded && expandedCard) {
			measure();
			const win = doc.defaultView;
			if (win?.ResizeObserver) {
				let frame = 0;
				const schedule = () => {
					if (!frame) frame = win.requestAnimationFrame(() => {
						frame = 0;
						if (expandedCard.offsetHeight === expanded.height) return;
						measure();
						if (this.overview?.fit) centerMap();
					});
				};
				const observer = new win.ResizeObserver(schedule);
				observer.observe(expandedCard);
				this.renderer!.register(() => { observer.disconnect(); win.cancelAnimationFrame?.(frame); });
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
