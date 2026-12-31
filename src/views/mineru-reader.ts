import {
	App,
	Component,
	ItemView,
	MarkdownRenderer,
	Notice,
	TFile,
	setIcon,
	type ViewStateResult,
	type WorkspaceLeaf,
} from "obsidian";

import { MINERU_READER_VIEW_TYPE } from "../config";
import type { DashboardSettings } from "../runtime/settings";
import { bboxToPercent } from "../mineru/normalization";
import { resolvePackageAssetPath } from "../mineru/package-loader";
import { MineruPdfRenderer } from "../mineru/pdf-renderer";
import { PdfPageWindow } from "../mineru/pdf-page-window";
import { ReaderDocumentLoader } from "../reader/document-loader";
import { isBilingualEntry, loadBilingualDocument } from "../reader/bilingual-document";
import { FileSourceStorage } from "../sources/storage";
import { paperGuideEntry } from "../reading/entry";
import { type PaperDiscussionHost, BilingualReader } from "./bilingual-reader";
import { verifyBilingual } from "../annotations/bilingual";
import type { AnnotationRecord } from "../annotations/types";
import { renderJatsBody } from "../reader/jats-renderer";
import {
	applyPdfCaptionContinuationRecovery,
	alignedReaderScrollTop,
	pdfCaptionContinuationRegions,
	prepareReaderMarkdown,
	readerElementOffset,
	readerMarkdownRestoreTarget,
	readerPageBoundaryIndex,
	readerPageAtViewportTop,
} from "../mineru/reader-markdown";
import type {
	MineruReaderMode,
	MineruReaderPackage,
	MineruReaderViewState,
	MineruReaderVisual,
	MineruViewerBlock,
} from "../mineru/types";

interface MineruReaderHost extends PaperDiscussionHost {
	app: App;
	settings: DashboardSettings;
	openReaderSourceMarkdown?(articlePath: string): Promise<void>;
	startTopicFromSource?(path: string): Promise<void>;
	activateReadingWorkspace?(entry: import("../reading/entry").ReadingEntry): Promise<void>;
	openJatsWiki?(key: string): Promise<void>;
	openSelectionAnnotation(): Promise<void>;
	chooseSplitReading?(path: string, leaf?: WorkspaceLeaf): void;
	rememberPaperReference?(state: MineruReaderViewState): void;
	addReadingModeMenu?(menu: import("obsidian").Menu, path: string, leaf?: WorkspaceLeaf): void;
}

const DEFAULT_STATE: MineruReaderViewState = {
	articlePath: "",
	mode: "pdf",
	followPdfReading: true,
	followVisualReading: true,
	showLayoutBoxes: true,
	currentVisualId: "",
	markdownAnchor: "",
	markdownPage: 1,
	pdfPage: 1,
	pdfZoom: 1,
	splitRatio: 0.64,
};

function defaultStateForSettings(settings: DashboardSettings): MineruReaderViewState {
	return {
		...DEFAULT_STATE,
		mode: settings.mineruReaderDefaultMode === "visuals" ? "visuals" : "pdf",
		bilingual: settings.mineruReaderDefaultMode === "bilingual",
		bilingualRatio: settings.mineruReaderBilingualSplitRatio ?? 0.5,
		followPdfReading: settings.mineruReaderFollowPdfReading,
		followVisualReading: settings.mineruReaderFollowVisualReading,
		showLayoutBoxes: settings.mineruReaderShowLayoutBoxes,
		pdfZoom: settings.mineruReaderPdfZoom,
		splitRatio: settings.mineruReaderSplitRatio,
	};
}

function boundedNumber(value: unknown, fallback: number, min: number, max: number): number {
	const numeric = Number(value);
	return Number.isFinite(numeric) ? Math.max(min, Math.min(max, numeric)) : fallback;
}

function isAbortError(error: unknown): boolean {
	return error instanceof DOMException
		? error.name === "AbortError"
		: /abort|cancel|superseded/i.test(error instanceof Error ? error.message : String(error));
}

function normalizeState(
	value: unknown,
	defaults: MineruReaderViewState = DEFAULT_STATE,
): MineruReaderViewState {
	const record = value !== null && typeof value === "object"
		? value as Record<string, unknown>
		: {};
	const mode: MineruReaderMode = record.mode === "visuals"
		? "visuals"
		: record.mode === "pdf"
			? "pdf"
			: defaults.mode;
	const legacyFollowReading = typeof record.followReading === "boolean"
		? record.followReading
		: null;
	const savedReferenceMode = record.mode === "pdf" || record.mode === "visuals";
	return {
		articlePath: String(record.articlePath || ""),
		bilingual: isBilingualEntry(String(record.articlePath || ""))
			&& (typeof record.bilingual === "boolean" ? record.bilingual : !savedReferenceMode && defaults.bilingual === true),
		bilingualRatio: typeof record.bilingualRatio === "number"
			? boundedNumber(record.bilingualRatio, defaults.bilingualRatio ?? 0.5, 0.3, 0.7)
			: defaults.bilingualRatio ?? 0.5,
		...(record.bilingualState && typeof record.bilingualState === "object" ? { bilingualState: record.bilingualState as MineruReaderViewState["bilingualState"] } : {}),
		mode,
		followPdfReading: typeof record.followPdfReading === "boolean"
			? record.followPdfReading
			: legacyFollowReading ?? defaults.followPdfReading,
		followVisualReading: typeof record.followVisualReading === "boolean"
			? record.followVisualReading
			: legacyFollowReading ?? defaults.followVisualReading,
		showLayoutBoxes: typeof record.showLayoutBoxes === "boolean"
			? record.showLayoutBoxes
			: defaults.showLayoutBoxes,
		currentVisualId: String(record.currentVisualId || ""),
		markdownAnchor: String(record.markdownAnchor || ""),
		markdownPage: Math.floor(boundedNumber(record.markdownPage, 1, 1, Number.MAX_SAFE_INTEGER)),
		pdfPage: Math.floor(boundedNumber(record.pdfPage, 1, 1, Number.MAX_SAFE_INTEGER)),
		pdfZoom: boundedNumber(record.pdfZoom, defaults.pdfZoom, 0.4, 4),
		splitRatio: boundedNumber(record.splitRatio, defaults.splitRatio, 0.42, 0.78),
	};
}

function iconButton(
	parent: HTMLElement,
	icon: string,
	label: string,
	className = "",
): HTMLButtonElement {
	const button = parent.createEl("button", {
		cls: `agent-dashboard-mineru-icon-button ${className}`.trim(),
		attr: { "aria-label": label, title: label },
	});
	button.type = "button";
	setIcon(button, icon);
	return button;
}

export class MineruReaderView extends ItemView {
	private readonly plugin: MineruReaderHost;
	private readonly loader: ReaderDocumentLoader;
	private readonly pdfRenderer = new MineruPdfRenderer();
	private readerState: MineruReaderViewState;
	private readerPackage: MineruReaderPackage | null = null;
	private markdownScroller: HTMLElement | null = null;
	private markdownPageStatus: HTMLElement | null = null;
	private markdownPageAnchorCount = 0;
	private referenceHost: HTMLElement | null = null;
	private workspaceEl: HTMLElement | null = null;
	private readingObserver: IntersectionObserver | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private workspaceAbortController: AbortController | null = null;
	private referenceAbortController: AbortController | null = null;
	private markdownComponent: Component | null = null;
	private bilingualReader: BilingualReader | null = null;
	private loadGeneration = 0;
	private referenceGeneration = 0;
	private opened = false;
	private resizeTimer: number | null = null;
	private pdfFollowInteractionSource: "markdown" | "pdf" = "markdown";
	private mountPdfPageWindow: ((pageNumber: number) => void) | null = null;
	private readonly verifiedResourceUrls = new Map<string, string>();

	constructor(leaf: WorkspaceLeaf, plugin: MineruReaderHost) {
		super(leaf);
		this.plugin = plugin;
		this.loader = new ReaderDocumentLoader(plugin.app);
		this.readerState = defaultStateForSettings(plugin.settings);
		this.pdfRenderer.setRenderQuality(plugin.settings.mineruReaderRenderQuality);
		this.navigation = true;
	}

	getViewType(): string {
		return MINERU_READER_VIEW_TYPE;
	}

	getDisplayText(): string {
		return this.readerPackage?.title || "文献阅读器";
	}
	private refreshTabTitle(): void {
		(this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
	}
	hasReadingContent(): boolean { return !!this.readerPackage; }

	getIcon(): string {
		return "book-open-text";
	}

	getState(): Record<string, unknown> {
		return { ...this.readerState, ...(this.bilingualReader ? { bilingualState: this.bilingualReader.snapshot() } : {}) };
	}
	onPaneMenu(menu: import("obsidian").Menu, source: string): void { super.onPaneMenu(menu, source); if (this.readerState.articlePath) this.plugin.addReadingModeMenu?.(menu, this.readerState.articlePath, this.leaf); }
	async openBilingualExcerpt(record: AnnotationRecord, signal?: AbortSignal): Promise<void> {
		await verifyBilingual(this.app, record, signal); signal?.throwIfAborted();
		await this.setArticlePath(record.sourcePath); this.readerState.bilingual = true;
		await this.renderWorkspace(); signal?.throwIfAborted();
		await verifyBilingual(this.app, record, signal);
		if (this.readerState.articlePath !== record.sourcePath || !this.bilingualReader) throw new Error("双语视图已切换，未执行旧定位");
		this.bilingualReader.reveal(record); this.requestStateSave();
	}

	async setState(state: unknown, _result: ViewStateResult): Promise<void> {
		const previousPath = this.readerState.articlePath;
		this.readerState = normalizeState(state, defaultStateForSettings(this.plugin.settings));
		if (this.opened && this.readerState.articlePath) {
			if (this.readerState.articlePath !== previousPath || !this.readerPackage) {
				await this.loadAndRender();
			} else {
				await this.renderWorkspace();
			}
		}
	}

	async setArticlePath(articlePath: string): Promise<void> {
		if (articlePath === this.readerState.articlePath && this.readerPackage) return;
		this.readerState.articlePath = articlePath;
		this.readerState.bilingual = isBilingualEntry(articlePath) && this.plugin.settings.mineruReaderDefaultMode === "bilingual";
		this.readerState.bilingualRatio = this.plugin.settings.mineruReaderBilingualSplitRatio ?? 0.5;
		delete this.readerState.bilingualState;
		this.readerState.currentVisualId = "";
		this.readerState.markdownAnchor = "";
		this.readerState.markdownPage = 1;
		this.readerState.pdfPage = 1;
		if (this.opened) await this.loadAndRender();
		this.requestStateSave();
	}

	/** Explicit evidence navigation must also work in the figure display mode. */
	revealReadingPage(page: number): void {
		const article = this.markdownScroller?.querySelector<HTMLElement>(".agent-dashboard-mineru-article");
		if (!article || !Number.isInteger(page) || page < 1) return;
		this.readerState.markdownAnchor = "";
		this.readerState.markdownPage = page; this.readerState.pdfPage = page;
		this.restoreMarkdownPosition(article, { kind: "page", pageNumber: page });
		if (this.readerState.mode === "pdf") this.scrollPdfToPage(page, "auto");
		this.updateMarkdownPageStatus(); this.requestStateSave();
	}

	async onOpen(): Promise<void> {
		this.opened = true;
		if (!this.readerState.articlePath) {
			this.renderNoDocument();
			return;
		}
		await this.loadAndRender();
	}

	async onClose(): Promise<void> {
		this.opened = false;
		this.loadGeneration += 1;
		this.referenceGeneration += 1;
		this.clearWorkspaceLifecycle();
		if (this.resizeTimer) window.clearTimeout(this.resizeTimer);
		this.resizeTimer = null;
		await this.pdfRenderer.destroy();
		this.revokeVerifiedResourceUrls();
		this.readerPackage = null;
		this.contentEl.empty();
	}

	onResize(): void {
		if (this.resizeTimer) window.clearTimeout(this.resizeTimer);
		this.resizeTimer = window.setTimeout(() => {
			this.resizeTimer = null;
			if (this.readerState.mode === "pdf") void this.renderReference();
		}, 140);
	}

	private async loadAndRender(): Promise<void> {
		const generation = ++this.loadGeneration;
		this.revokeVerifiedResourceUrls();
		this.readerPackage = null;
		this.refreshTabTitle();
		await this.pdfRenderer.destroy();
		this.renderLoading();
		try {
			const loaded = await this.loader.load(this.readerState.articlePath);
			if (!this.opened || generation !== this.loadGeneration) return;
			this.readerPackage = loaded;
			this.refreshTabTitle();
			if (loaded.sourceKind !== "mineru") {this.readerState.mode = "visuals";this.readerState.showLayoutBoxes=false;}
			if (loaded.pdfPath && loaded.verifiedPdfBytes) {
				try {
					await this.pdfRenderer.loadBytes(loaded.verifiedPdfBytes);
					loaded.verifiedPdfBytes = null;
					try {
						const continuationRegions = pdfCaptionContinuationRegions(
							loaded.visuals,
							loaded.viewerIndex,
						);
						const recovered = await Promise.all(continuationRegions.map(async (region) => ({
							...region,
							text: await this.pdfRenderer.extractTextInBbox(region.pageNumber, region.bbox),
						})));
						const recoveredCount = applyPdfCaptionContinuationRecovery(
							loaded.articleMarkdown,
							loaded.visuals,
							loaded.viewerIndex,
							recovered,
						);
						if (recoveredCount > 0) {
							loaded.issues.push(`已从原 PDF 文本层恢复 ${recoveredCount} 处跨栏续图注`);
						} else if (continuationRegions.length > 0) {
							const nonEmptyCount = recovered.filter((candidate) => candidate.text.trim()).length;
							loaded.issues.push(
								nonEmptyCount > 0
									? "检测到跨栏续图注，但 PDF 文本无法唯一映射到 Markdown，已保留原文"
									: "检测到跨栏续图注，但对应 PDF 区域没有可用文本层，已保留原文",
							);
						}
					} catch (recoveryError) {
						loaded.issues.push(
							`跨栏续图注恢复已跳过：${recoveryError instanceof Error ? recoveryError.message : String(recoveryError)}`,
						);
					}
				} catch (error) {
					loaded.issues.push(
						`包内 PDF 无法加载，已保留 Markdown 与原始图片阅读：${error instanceof Error ? error.message : String(error)}`,
					);
					loaded.pdfPath = null;
					await this.pdfRenderer.destroy();
				}
			} else {
				await this.pdfRenderer.destroy();
			}
			if (!this.opened || generation !== this.loadGeneration) return;
			if (!loaded.visuals.some((visual) => visual.id === this.readerState.currentVisualId)) {
				this.readerState.currentVisualId = loaded.visuals[0]?.id || "";
			}
			this.readerState.pdfPage = Math.max(
				1,
				Math.min(this.pdfRenderer.numPages || Number.MAX_SAFE_INTEGER, this.readerState.pdfPage),
			);
			this.readerState.markdownPage = Math.max(
				1,
				Math.min(this.pdfRenderer.numPages || Number.MAX_SAFE_INTEGER, this.readerState.markdownPage),
			);
			this.syncStateForMode();
			await this.renderWorkspace();
			this.requestStateSave();
		} catch (error) {
			if (!this.opened || generation !== this.loadGeneration) return;
			this.readerPackage = null;
			this.refreshTabTitle();
			await this.pdfRenderer.destroy();
			this.renderError(error);
		}
	}

	private renderLoading(): void {
		this.clearWorkspaceLifecycle();
		this.contentEl.empty();
		this.contentEl.addClass("agent-dashboard-mineru-reader-view");
		const state = this.contentEl.createDiv({ cls: "agent-dashboard-mineru-reader-state" });
		state.createDiv({ cls: "agent-dashboard-mineru-reader-spinner" });
		state.createEl("h2", { text: "正在准备文献阅读器" });
		state.createEl("p", { text: "正在识别文档来源、构建图文索引并准备双栏视图。" });
	}

	private renderNoDocument(): void {
		this.clearWorkspaceLifecycle();
		this.contentEl.empty();
		this.contentEl.addClass("agent-dashboard-mineru-reader-view");
		const state = this.contentEl.createDiv({ cls: "agent-dashboard-mineru-reader-state" });
		setIcon(state.createDiv({ cls: "agent-dashboard-mineru-empty-icon" }), "book-open-text");
		state.createEl("h2", { text: "尚未选择文献" });
		state.createEl("p", {
			text: "请在已配置目录中的 Markdown 文档上使用文件菜单，或先打开该文件再运行“打开文献阅读器”。",
		});
	}

	private renderError(error: unknown): void {
		this.clearWorkspaceLifecycle();
		this.contentEl.empty();
		this.contentEl.addClass("agent-dashboard-mineru-reader-view");
		const state = this.contentEl.createDiv({ cls: "agent-dashboard-mineru-reader-state is-error" });
		setIcon(state.createDiv({ cls: "agent-dashboard-mineru-empty-icon" }), "circle-alert");
		state.createEl("h2", { text: "无法打开文献" });
		state.createEl("p", { text: error instanceof Error ? error.message : String(error) });
	}

	private async renderWorkspace(): Promise<void> {
		const readerPackage = this.readerPackage;
		if (!readerPackage) return;
		this.clearWorkspaceLifecycle();
		this.workspaceAbortController = new AbortController();
		this.contentEl.empty();
		this.contentEl.addClass("agent-dashboard-mineru-reader-view");
		const shell = this.contentEl.createDiv({ cls: "agent-dashboard-mineru-reader-shell" });
		this.renderDocumentIdentity(shell, readerPackage);
		if (this.readerState.bilingual && isBilingualEntry(readerPackage.articlePath)) {
			const signal = this.workspaceAbortController.signal;
			try {
				const adapter = this.app.vault.adapter as { getBasePath?: () => string };
				if (!adapter.getBasePath) throw new Error("双语阅读需要桌面本地文件系统");
				const doc = await loadBilingualDocument(new FileSourceStorage(adapter.getBasePath()), readerPackage.articlePath, signal);
				if (signal.aborted || !this.opened || this.readerPackage !== readerPackage) return;
				this.bilingualReader = new BilingualReader({ discussions: this.plugin, app: this.app, host: shell, document: doc, signal, outlineLeaf: this.leaf, annotate: () => this.plugin.openSelectionAnnotation(), ratio: this.readerState.bilingualRatio, defaultLinked: this.plugin.settings.mineruReaderBilingualLinked, state: this.readerState.bilingualState, onState: state => { this.readerState.bilingualState = state; this.requestStateSave(); }, onRatio: ratio => { this.readerState.bilingualRatio = ratio; this.requestStateSave(); }, ordinary: () => this.switchReaderLayout(false) });
				this.bilingualReader.load(); await this.bilingualReader.render(); return;
			} catch (error) {
				if (signal.aborted) return;
				new Notice("无法进入双语对照：" + (error instanceof Error ? error.message : String(error)));
				this.readerState.bilingual = false; this.requestStateSave(); await this.renderWorkspace(); return;
			}
		}
		const workspace = shell.createDiv({ cls: "agent-dashboard-mineru-workspace" });
		workspace.style.setProperty(
			"--agent-dashboard-mineru-markdown-width",
			`${this.readerState.splitRatio * 100}%`,
		);
		this.workspaceEl = workspace;
		await this.renderMarkdownPane(workspace);
		this.renderSplitter(workspace);
		const referencePane = workspace.createEl("section", {
			cls: "agent-dashboard-mineru-reference-pane",
			attr: { "aria-label": "文献参考视图" },
		});
		this.referenceHost = referencePane;
		await this.renderReference();
		this.resizeObserver?.disconnect();
		this.resizeObserver = typeof ResizeObserver === "function"
			? new ResizeObserver(() => this.onResize())
			: null;
		this.resizeObserver?.observe(referencePane);
	}

	private renderDocumentIdentity(parent: HTMLElement, readerPackage: MineruReaderPackage): void {
		const header = parent.createEl("header", {
			cls: "agent-dashboard-mineru-document-header",
			attr: { "aria-label": "当前文献" },
		});
		const identity = header.createDiv({ cls: "agent-dashboard-mineru-document-identity" });
		setIcon(identity.createSpan({ cls: "agent-dashboard-mineru-document-icon" }), "book-open-text");
		const titleBlock = identity.createDiv({ cls: "agent-dashboard-mineru-title-block" });
		titleBlock.createEl("p", {
			text: readerPackage.articlePath,
			attr: { title: readerPackage.articlePath },
		});
		titleBlock.createEl("h1", {
			text: readerPackage.title,
			attr: { title: readerPackage.title },
		});
		const controls = header.createDiv({ cls: "agent-dashboard-mineru-top-controls" });
		if (this.plugin.activateReadingWorkspace) {
			const read = controls.createEl("button", { text: "带读本文", attr: { type: "button", title: "打开带读并核对原文与模型" } });
			if (readerPackage.sourceKind === "jats") read.dataset.jatsAction = "interactive";
			this.onWorkspaceEvent(read, "click", () => { void this.plugin.activateReadingWorkspace!(paperGuideEntry(readerPackage.articlePath)).catch(error => new Notice(String(error))); });
		}
		if (this.plugin.startTopicFromSource) {
			const study = controls.createEl("button", { text: "主题学习", attr: { type: "button", title: "带上本文，可加入其他文献做跨篇比较" } });
			this.onWorkspaceEvent(study, "click", () => { void this.plugin.startTopicFromSource?.(readerPackage.articlePath).catch(error => new Notice(String(error))); });
		}
		const layout = controls.createEl("select", { cls: "agent-dashboard-reader-layout", attr: { "aria-label": "双栏阅读模式" } });
		layout.createEl("option", { value: "reference", text: "正文＋图文／PDF" });
		const bilingual = layout.createEl("option", { value: "bilingual", text: "英文＋中文" });
		bilingual.disabled = !isBilingualEntry(readerPackage.articlePath) && !this.plugin.chooseSplitReading;
		if (!isBilingualEntry(readerPackage.articlePath)) bilingual.textContent = "英文＋中文（选择文件…）";
		layout.value = this.readerState.bilingual ? "bilingual" : "reference";
		this.onWorkspaceEvent(layout, "change", () => this.switchReaderLayout(layout.value === "bilingual"));
		if (this.plugin.chooseSplitReading) { const choose = controls.createEl("button", { text: "选择双栏文件…", attr: { type: "button" } }); this.onWorkspaceEvent(choose, "click", () => this.plugin.chooseSplitReading!(readerPackage.articlePath, this.leaf)); }
		if (readerPackage.sourceKind === "jats" && this.plugin.openJatsWiki) {
			const wiki = controls.createEl("button", { text: "论文笔记", attr: { "data-jats-action": "wiki" } });
			this.onWorkspaceEvent(wiki, "click", () => { void this.plugin.openJatsWiki!(readerPackage.articlePath.split("/")[1]).catch(error => new Notice(String(error))); });
		}
	}

	private switchReaderLayout(bilingual: boolean): void {
		if (bilingual && !isBilingualEntry(this.readerState.articlePath)) { this.plugin.chooseSplitReading?.(this.readerState.articlePath, this.leaf); return; }
		if (bilingual === this.readerState.bilingual) return;
		if (this.bilingualReader) this.readerState.bilingualState = this.bilingualReader.snapshot();
		this.readerState.bilingual = bilingual;
		this.requestStateSave();
		void this.renderWorkspace();
	}

	revealReadingBlock(blockId: string): void {
		if (!this.readerPackage?.document?.structured?.blocks.some(b => b.id === blockId)) throw new Error("JATS 正文块不属于当前原文");
		this.markdownScroller?.querySelector<HTMLElement>(`[data-jats-block="${CSS.escape(blockId)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
	}

	private async renderMarkdownPane(parent: HTMLElement): Promise<void> {
		const readerPackage = this.readerPackage;
		if (!readerPackage) return;
		const pane = parent.createEl("section", {
			cls: "agent-dashboard-mineru-markdown-pane",
			attr: { "aria-label": "Markdown 正文" },
		});
		const paneHeader = pane.createDiv({ cls: "agent-dashboard-mineru-pane-heading" });
		this.markdownPageStatus = paneHeader.createEl("strong");
		this.updateMarkdownPageStatus();
		const annotateButton = paneHeader.createEl("button", {
			cls: "agent-dashboard-mineru-annotate-button",
			text: "批注",
			attr: { type: "button", title: "批注正文中选中的文字" },
		});
		this.onWorkspaceEvent(annotateButton, "click", () => {
			void this.plugin.openSelectionAnnotation();
		});
		const scroller = pane.createDiv({
			cls: "agent-dashboard-mineru-markdown-scroll markdown-reading-view",
		});
		const article = scroller.createEl("article", {
			cls: "agent-dashboard-mineru-article markdown-rendered",
		});
		this.markdownScroller = scroller;
		const activateMarkdownFollowing = (): void => {
			if (this.pdfFollowInteractionSource === "markdown") return;
			this.pdfFollowInteractionSource = "markdown";
			this.updatePdfFollowAffordance();
			if (this.readerState.mode === "pdf" && this.readerState.followPdfReading) {
				this.readerState.pdfPage = this.readerState.markdownPage;
				this.scrollPdfToPage(this.readerState.pdfPage, "auto");
				this.requestStateSave();
			}
		};
		this.onWorkspaceEvent(pane, "pointerenter", activateMarkdownFollowing);
		this.onWorkspaceEvent(pane, "pointerdown", activateMarkdownFollowing);
		this.onWorkspaceEvent(pane, "wheel", activateMarkdownFollowing);
		this.onWorkspaceEvent(pane, "focusin", activateMarkdownFollowing);
		const prepared = prepareReaderMarkdown(
			readerPackage.articleMarkdown,
			readerPackage.visuals,
			readerPackage.viewerIndex,
			{
				removeUnmappedImages: readerPackage.sourceKind === "mineru",
				standaloneImagesOnly: readerPackage.sourceKind !== "mineru",
			},
		);
		this.markdownComponent?.unload();
		this.markdownComponent = new Component();
		this.markdownComponent.load();
		if(readerPackage.sourceKind==="jats")await renderJatsBody(this.app,readerPackage,article,this.markdownComponent,()=>this.opened&&this.readerPackage===readerPackage&&article.isConnected);
		else await MarkdownRenderer.render(
			this.app,
			prepared,
			article,
			readerPackage.articlePath,
			this.markdownComponent,
		);
		this.markdownPageAnchorCount = this.materializePageAnchors(article);
		this.updateMarkdownPageStatus();
		readerPackage.visuals.forEach((visual) => {
			const anchor = article.querySelector<HTMLElement>(`[data-visual-id="${CSS.escape(visual.id)}"]`);
			if (!anchor) return;
			anchor.dataset.label = visual.label;
			anchor.setAttribute("title", `在参考栏查看 ${visual.label}`);
			anchor.setAttribute("role", "button");
			anchor.tabIndex = 0;
			this.onWorkspaceEvent(anchor, "click", () => void this.selectVisual(visual.id, false));
			this.onWorkspaceEvent(anchor, "keydown", (event) => {
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					void this.selectVisual(visual.id, false);
				}
			});
		});
		const restoreTarget = readerMarkdownRestoreTarget(
			this.readerState.mode,
			this.readerState.markdownAnchor,
			this.readerState.markdownPage,
		);
		if (restoreTarget.kind === "top") this.restoreMarkdownPosition(article, restoreTarget);
		this.observeReadingAnchors(article, scroller);
		window.requestAnimationFrame(() => this.restoreMarkdownPosition(article, restoreTarget));
	}

	private materializePageAnchors(article: HTMLElement): number {
		const readerPackage = this.readerPackage;
		if (!readerPackage) return 0;
		const blockSelector = "h1, h2, h3, h4, h5, h6, p, li, blockquote, pre, table";
		const normalizedText = (value: string | null | undefined): string => String(value || "")
			.replace(/<[^>]*>/g, " ")
			.replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
			.replace(/[`*_~#>\[\]]/g, " ")
			.replace(/&(?:nbsp|#160);/gi, " ")
			.replace(/[\u00a0\u202f]/g, " ")
			.replace(/\s+/g, " ")
			.trim();
		// Only visible reading content owns a PDF page. Figure-only anchors are
		// intentionally absent because their assets live in the separate visual
		// rail; assigning them a page would shift the following caption/body text.
		const renderedBlocks = [...article.querySelectorAll<HTMLElement>(blockSelector)]
			.filter((block) => Boolean(normalizedText(block.textContent)));
		if (!renderedBlocks.length) return 0;
		const blockIndex = (element: HTMLElement | null): number => {
			if (!element) return -1;
			const direct = renderedBlocks.indexOf(element);
			if (direct >= 0) return direct;
			return renderedBlocks.findIndex((candidate) => candidate.contains(element));
		};
		const targetForMarker = (marker: HTMLElement): HTMLElement | null => {
			const containing = marker.closest<HTMLElement>(blockSelector);
			if (containing && normalizedText(containing.textContent)) return containing;
			return renderedBlocks.find((candidate) => Boolean(
				marker.compareDocumentPosition(candidate) & Node.DOCUMENT_POSITION_FOLLOWING
			)) || containing;
		};

		const markerTargets = new Map<number, HTMLElement[]>();
		for (const marker of article.querySelectorAll<HTMLElement>(".agent-dashboard-mineru-page-anchor[data-reader-page]")) {
			const pageNumber = Number(marker.dataset.readerPage || 0);
			const target = targetForMarker(marker);
			if (pageNumber > 0 && target) {
				const targets = markerTargets.get(pageNumber) || [];
				targets.push(target);
				markerTargets.set(pageNumber, targets);
			}
			marker.remove();
		}
		// Rebuild one monotonic page chain. Exact inline markers are authoritative;
		// normalized-text search is used only when a marker did not survive.
		renderedBlocks.forEach((block) => block.removeAttribute("data-reader-page"));

		let previousIndex = -1;
		for (const page of [...readerPackage.viewerIndex.pages].sort((left, right) => left.page_idx - right.page_idx)) {
			const pageNumber = page.page_idx + 1;
			const candidateTexts = page.blocks
					.filter((block) => Boolean(block.markdown_text_range || block.markdown_table_range))
					.sort((left, right) => left.page_order - right.page_order)
					.map((block) => normalizedText(block.text?.text))
					.filter((text) => text.length >= 8);
			const textTargets: number[] = [];
			for (const candidateText of candidateTexts) {
				const candidateIndex = renderedBlocks.findIndex((block, index) => {
					if (index <= previousIndex) return false;
					const renderedText = normalizedText(block.textContent);
					const candidatePrefix = candidateText.slice(0, 120);
					const renderedPrefix = renderedText.slice(0, 120);
					return renderedText === candidateText
						|| renderedText.includes(candidateText)
						|| candidateText.includes(renderedText)
						|| (candidatePrefix.length >= 24 && renderedText.includes(candidatePrefix))
						|| (renderedPrefix.length >= 24 && candidateText.includes(renderedPrefix));
				});
				if (candidateIndex >= 0) {
					textTargets.push(candidateIndex);
					break;
				}
			}

			const rawTargets = (markerTargets.get(pageNumber) || [])
				.map((target) => blockIndex(target));
			const targetIndex = readerPageBoundaryIndex(
				rawTargets,
				textTargets,
				previousIndex,
				page.page_idx === 0,
			);
			if (targetIndex < 0) continue;
			renderedBlocks[targetIndex].dataset.readerPage = String(pageNumber);
			previousIndex = targetIndex;
		}
		let owningPage = 1;
		for (const block of renderedBlocks) {
			const boundaryPage = Number(block.dataset.readerPage || 0);
			if (boundaryPage > 0) owningPage = boundaryPage;
			block.dataset.readerPageOwner = String(owningPage);
		}
		return new Set(renderedBlocks
			.map((block) => Number(block.dataset.readerPage || 0))
			.filter((pageNumber) => pageNumber > 0)).size;
	}

	private updateMarkdownPageStatus(): void {
		if (!this.markdownPageStatus) return;
		if(this.readerPackage?.sourceKind==="jats"){this.markdownPageStatus.setText("JATS · 章节与图表");this.markdownPageStatus.setAttribute("title","XML 正文没有 PDF 页码或布局框映射");return;}
		if (this.readerPackage?.sourceKind === "markdown") {
			this.markdownPageStatus.setText("Markdown · 网页全文");
			this.markdownPageStatus.setAttribute("title", "普通 Markdown 图文阅读模式");
			return;
		}
		const totalPages = Math.max(
			this.pdfRenderer.numPages,
			...(this.readerPackage?.viewerIndex.pages.map((page) => page.page_idx + 1) || [1]),
		);
		this.markdownPageStatus.setText(
			`Markdown · 正文第 ${this.readerState.markdownPage} 页`,
		);
		this.markdownPageStatus.setAttribute(
			"title",
			`已映射 ${this.markdownPageAnchorCount}/${totalPages} 个 MinerU 正文页`,
		);
	}

	private renderSplitter(parent: HTMLElement): void {
		const splitter = parent.createDiv({
			cls: "agent-dashboard-mineru-splitter",
			attr: {
				role: "separator",
				"aria-label": "调整 Markdown 与参考栏宽度",
				"aria-orientation": "vertical",
				tabindex: "0",
			},
		});
		splitter.createDiv({ cls: "agent-dashboard-mineru-splitter-grip" });
		const updateRatio = (clientX: number) => {
			const workspace = this.workspaceEl;
			if (!workspace) return;
			const rect = workspace.getBoundingClientRect();
			if (!rect.width) return;
			this.readerState.splitRatio = Math.max(0.42, Math.min(0.78, (clientX - rect.left) / rect.width));
			workspace.style.setProperty(
				"--agent-dashboard-mineru-markdown-width",
				`${this.readerState.splitRatio * 100}%`,
			);
		};
		let move: ((event: PointerEvent) => void) | null = null;
		let up: (() => void) | null = null;
		const stop = () => {
			if (move) document.removeEventListener("pointermove", move);
			if (up) document.removeEventListener("pointerup", up);
			move = null;
			up = null;
			splitter.removeClass("is-dragging");
			document.body.removeClass("agent-dashboard-mineru-resizing");
			this.requestStateSave();
			this.onResize();
		};
		this.onWorkspaceEvent(splitter, "pointerdown", (event) => {
			event.preventDefault();
			splitter.setPointerCapture?.(event.pointerId);
			splitter.addClass("is-dragging");
			document.body.addClass("agent-dashboard-mineru-resizing");
			move = (pointerEvent) => updateRatio(pointerEvent.clientX);
			up = stop;
			document.addEventListener("pointermove", move);
			document.addEventListener("pointerup", up, { once: true });
		});
		this.onWorkspaceEvent(splitter, "keydown", (event) => {
			if (!this.workspaceEl || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
			event.preventDefault();
			this.readerState.splitRatio = Math.max(
				0.42,
				Math.min(0.78, this.readerState.splitRatio + (event.key === "ArrowLeft" ? -0.02 : 0.02)),
			);
			this.workspaceEl.style.setProperty(
				"--agent-dashboard-mineru-markdown-width",
				`${this.readerState.splitRatio * 100}%`,
			);
			this.requestStateSave();
			this.onResize();
		});
		this.workspaceAbortController?.signal.addEventListener("abort", stop, { once: true });
	}

	private async renderReference(): Promise<void> {
		const host = this.referenceHost;
		const readerPackage = this.readerPackage;
		if (!host || !readerPackage) return;
		this.referenceAbortController?.abort();
		this.mountPdfPageWindow = null;
		this.referenceAbortController = new AbortController();
		this.pdfRenderer.cancelPageRender();
		this.pdfRenderer.cancelCropRender();
		const generation = ++this.referenceGeneration;
		host.empty();
		this.revokeVerifiedResourceUrls();
		const header = host.createDiv({ cls: "agent-dashboard-mineru-reference-header" });
		const tabs = header.createDiv({ cls: "agent-dashboard-mineru-reference-tabs", attr: { role: "tablist" } });
		if (readerPackage.sourceKind === "mineru") this.renderModeTab(tabs, "pdf", "原始 PDF");
		this.renderModeTab(tabs, "visuals", "图片与图注");
		this.renderModeFollowToggle(header);
		const body = host.createDiv({ cls: "agent-dashboard-mineru-reference-body" });
		try {
			if (this.readerState.mode === "pdf") {
				await this.renderPdfReference(body, generation);
			} else {
				await this.renderVisualReference(body, generation);
			}
		} catch (error) {
			if (generation !== this.referenceGeneration) return;
			body.empty();
			const state = body.createDiv({ cls: "agent-dashboard-mineru-reference-empty is-error" });
			setIcon(state.createDiv(), "circle-alert");
			state.createEl("strong", { text: "参考视图渲染失败" });
			state.createEl("p", { text: error instanceof Error ? error.message : String(error) });
		}
	}

	private renderModeTab(parent: HTMLElement, mode: MineruReaderMode, label: string): void {
		const active = this.readerState.mode === mode;
		const button = parent.createEl("button", {
			cls: active ? "agent-dashboard-mineru-reference-tab is-active" : "agent-dashboard-mineru-reference-tab",
			text: label,
			attr: { role: "tab", "aria-selected": active ? "true" : "false" },
		});
		button.type = "button";
		this.onReferenceEvent(button, "click", () => {
			if (this.readerState.mode === mode) return;
			this.readerState.mode = mode;
			this.syncStateForMode();
			void this.renderReference();
			this.requestStateSave();
		});
	}

	private renderModeFollowToggle(parent: HTMLElement): void {
		const pdfMode = this.readerState.mode === "pdf";
		const active = pdfMode
			? this.readerState.followPdfReading
			: this.readerState.followVisualReading;
		const label = pdfMode ? "跟随正文页" : "跟随正文图片";
		const button = parent.createEl("button", {
			cls: active
				? "agent-dashboard-mineru-toggle agent-dashboard-mineru-mode-follow is-active"
				: "agent-dashboard-mineru-toggle agent-dashboard-mineru-mode-follow",
			attr: {
				"aria-pressed": active ? "true" : "false",
				title: pdfMode
					? "仅按 Markdown 阅读位置同步原始 PDF 页码"
					: "按 Markdown 中的图片锚点同步图片与图注",
			},
		});
		button.type = "button";
		button.createSpan({ cls: "agent-dashboard-mineru-follow-label", text: label });
		button.createSpan({ cls: "agent-dashboard-mineru-toggle-track" });
		this.onReferenceEvent(button, "click", () => {
			const enabled = button.getAttribute("aria-pressed") !== "true";
			if (pdfMode) {
				this.readerState.followPdfReading = enabled;
				if (enabled) this.pdfFollowInteractionSource = "markdown";
			}
			else this.readerState.followVisualReading = enabled;
			button.toggleClass("is-active", enabled);
			button.setAttribute("aria-pressed", enabled ? "true" : "false");
			this.updatePdfFollowAffordance();
			if (enabled) void this.syncReferenceToReadingPosition();
			this.requestStateSave();
		});
		this.updatePdfFollowAffordance();
	}

	private updatePdfFollowAffordance(): void {
		if (this.readerState.mode !== "pdf") return;
		const button = this.referenceHost?.querySelector<HTMLButtonElement>(
			".agent-dashboard-mineru-mode-follow",
		);
		if (!button) return;
		const paused = this.readerState.followPdfReading && this.pdfFollowInteractionSource === "pdf";
		button.toggleClass("is-paused", paused);
		button.querySelector<HTMLElement>(".agent-dashboard-mineru-follow-label")?.setText(
			paused ? "跟随正文页 · 已暂停" : "跟随正文页",
		);
		button.setAttribute(
			"title",
			paused
				? "正在浏览原始 PDF；把鼠标移回或操作 Markdown 正文即可恢复自动跟随"
				: "操作 Markdown 正文时同步原始 PDF 页；浏览 PDF 时自动暂停",
		);
	}

	private pausePdfFollowingForReferenceInteraction(): void {
		if (this.readerState.mode !== "pdf" || !this.readerState.followPdfReading) return;
		if (this.pdfFollowInteractionSource === "pdf") return;
		this.pdfFollowInteractionSource = "pdf";
		this.updatePdfFollowAffordance();
	}

	private async renderPdfReference(parent: HTMLElement, generation: number): Promise<void> {
		const readerPackage = this.readerPackage;
		if (!readerPackage) return;
		if (!readerPackage.pdfPath || !this.pdfRenderer.numPages) {
			const state = parent.createDiv({ cls: "agent-dashboard-mineru-reference-empty" });
			setIcon(state.createDiv(), "file-warning");
			state.createEl("strong", { text: "文献包未附带原始 PDF" });
			state.createEl("p", {
				text: readerPackage.externalPdfRecorded
					? "清单记录了外部 PDF，但阅读器不会自动读取 Vault 外的绝对路径。重新入库时勾选“在原文包中附带 PDF”即可启用版面框与整图重建。"
					: "重新入库时勾选“在原文包中附带 PDF”，即可启用版面框与整图重建。",
			});
			return;
		}
		const toolbar = parent.createDiv({ cls: "agent-dashboard-mineru-pdf-toolbar" });
		this.onReferenceEvent(toolbar, "pointerenter", () => this.pausePdfFollowingForReferenceInteraction());
		this.onReferenceEvent(toolbar, "pointerdown", () => this.pausePdfFollowingForReferenceInteraction());
		this.onReferenceEvent(toolbar, "focusin", () => this.pausePdfFollowingForReferenceInteraction());
		const previous = iconButton(toolbar, "chevron-left", "上一页");
		previous.disabled = this.readerState.pdfPage <= 1;
		this.onReferenceEvent(previous, "click", () => void this.changePdfPage(-1));
		const pageInput = toolbar.createEl("input", {
			cls: "agent-dashboard-mineru-page-input",
			attr: {
				type: "number",
				min: "1",
				max: String(this.pdfRenderer.numPages),
				value: String(this.readerState.pdfPage),
				"aria-label": "PDF 页码",
			},
		});
		pageInput.value = String(this.readerState.pdfPage);
		this.onReferenceEvent(pageInput, "change", () => {
			const page = Math.floor(boundedNumber(
				pageInput.value,
				this.readerState.pdfPage,
				1,
				this.pdfRenderer.numPages,
			));
			this.readerState.pdfPage = page;
			this.scrollPdfToPage(page, "smooth");
			this.requestStateSave();
		});
		toolbar.createSpan({ cls: "agent-dashboard-mineru-page-count", text: `/ ${this.pdfRenderer.numPages}` });
		const next = iconButton(toolbar, "chevron-right", "下一页");
		next.disabled = this.readerState.pdfPage >= this.pdfRenderer.numPages;
		this.onReferenceEvent(next, "click", () => void this.changePdfPage(1));
		toolbar.createDiv({ cls: "agent-dashboard-mineru-toolbar-divider" });
		const zoomOut = iconButton(toolbar, "minus", "缩小 PDF");
		this.onReferenceEvent(zoomOut, "click", () => void this.changePdfZoom(1 / 1.15));
		toolbar.createSpan({
			cls: "agent-dashboard-mineru-zoom-value",
			text: `${Math.round(this.readerState.pdfZoom * 100)}%`,
		});
		const zoomIn = iconButton(toolbar, "plus", "放大 PDF");
		this.onReferenceEvent(zoomIn, "click", () => void this.changePdfZoom(1.15));
		const fit = toolbar.createEl("button", { cls: "agent-dashboard-mineru-toolbar-button", text: "适合宽度" });
		fit.type = "button";
		this.onReferenceEvent(fit, "click", () => {
			this.readerState.pdfZoom = 1;
			void this.renderReference();
			this.requestStateSave();
		});
		const layout = toolbar.createEl("button", {
			cls: this.readerState.showLayoutBoxes
				? "agent-dashboard-mineru-toolbar-button is-active"
				: "agent-dashboard-mineru-toolbar-button",
			attr: { "aria-pressed": this.readerState.showLayoutBoxes ? "true" : "false" },
		});
		layout.type = "button";
		setIcon(layout.createSpan(), "panels-top-left");
		layout.createSpan({ text: "版面框" });
		this.onReferenceEvent(layout, "click", () => {
			this.readerState.showLayoutBoxes = !this.readerState.showLayoutBoxes;
			void this.renderReference();
			this.requestStateSave();
		});
		const scroll = parent.createDiv({ cls: "agent-dashboard-mineru-pdf-scroll" });
		this.onReferenceEvent(scroll, "pointerenter", () => this.pausePdfFollowingForReferenceInteraction());
		this.onReferenceEvent(scroll, "pointerdown", () => this.pausePdfFollowingForReferenceInteraction());
		this.onReferenceEvent(scroll, "wheel", () => this.pausePdfFollowingForReferenceInteraction());
		this.onReferenceEvent(scroll, "touchstart", () => this.pausePdfFollowingForReferenceInteraction());
		this.onReferenceEvent(scroll, "focusin", () => this.pausePdfFollowingForReferenceInteraction());
		const availableWidth = Math.max(260, scroll.clientWidth - 34);
		const estimatedWidth = Math.floor(availableWidth * this.readerState.pdfZoom);
		const geometry = new PdfPageWindow(this.pdfRenderer.numPages, estimatedWidth / 0.7071);
		const leadingInset = Number.parseFloat(window.getComputedStyle(scroll).paddingTop) || 0;
		// We explicitly preserve the visible page when a measured height replaces
		// its estimate; browser scroll anchoring must not apply a second correction.
		scroll.style.overflowAnchor = "none";
		const beforeSpacer = scroll.createDiv({ attr: { "aria-hidden": "true" } });
		const afterSpacer = scroll.createDiv({ attr: { "aria-hidden": "true" } });
		const pageWrappers = new Map<number, HTMLElement>();
		let firstVisiblePage = this.readerState.pdfPage;
		let lastVisiblePage = firstVisiblePage;
		const updateSpacers = (): void => {
			const range = geometry.range(firstVisiblePage, lastVisiblePage);
			beforeSpacer.style.height = `${range.before}px`;
			afterSpacer.style.height = `${range.after}px`;
		};
		const createPageWrapper = (pageNumber: number): HTMLElement => {
			const pageWrapper = scroll.createDiv({
				cls: "agent-dashboard-mineru-pdf-page is-loading",
				attr: {
					"data-page-number": String(pageNumber),
					"aria-label": `PDF 第 ${pageNumber} 页`,
				},
			});
			pageWrapper.dataset.renderState = "idle";
			pageWrapper.style.width = `${estimatedWidth}px`;
			pageWrapper.style.height = `${geometry.height(pageNumber)}px`;
			pageWrapper.style.marginBottom = pageNumber < geometry.pageCount ? `${geometry.gap}px` : "0";
			pageWrapper.createDiv({
				cls: "agent-dashboard-mineru-pdf-page-placeholder",
				text: `正在载入第 ${pageNumber} 页…`,
			});
			const canvas = pageWrapper.createEl("canvas", { attr: { "aria-label": `PDF 第 ${pageNumber} 页内容` } });
			canvas.hidden = true;
			return pageWrapper;
		};

		let renderQueue = Promise.resolve();
		let scheduleVisiblePage = (): void => undefined;
		const queuePageRender = (pageWrapper: HTMLElement): void => {
			if (pageWrapper.dataset.renderState !== "idle") return;
			pageWrapper.dataset.renderState = "queued";
			renderQueue = renderQueue.then(async () => {
				if (generation !== this.referenceGeneration || !pageWrapper.isConnected) return;
				const pageNumber = Number(pageWrapper.dataset.pageNumber || 1);
				const canvas = pageWrapper.querySelector<HTMLCanvasElement>("canvas");
				if (!canvas) return;
				pageWrapper.dataset.renderState = "rendering";
				try {
					let size = await this.pdfRenderer.renderPage(
						pageNumber,
						canvas,
						availableWidth,
						this.readerState.pdfZoom,
					);
					if (generation !== this.referenceGeneration || !pageWrapper.isConnected) return;
					if (this.pageHasSuspiciousBlankVisual(pageNumber, canvas)) {
						pageWrapper.dataset.renderRetried = "true";
						await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));
						size = await this.pdfRenderer.renderPage(
							pageNumber,
							canvas,
							availableWidth,
							this.readerState.pdfZoom,
						);
					}
					if (generation !== this.referenceGeneration || !pageWrapper.isConnected) return;
					const anchorPage = geometry.pageAt(Math.max(0, scroll.scrollTop - leadingInset));
					const anchorOffset = geometry.offset(anchorPage);
					const previousScrollTop = scroll.scrollTop;
					geometry.setHeight(pageNumber, size.height);
					pageWrapper.style.width = `${Math.floor(size.width)}px`;
					pageWrapper.style.height = `${geometry.height(pageNumber)}px`;
					updateSpacers();
					const anchorDelta = geometry.offset(anchorPage) - anchorOffset;
					if (anchorDelta) scroll.scrollTop = previousScrollTop + anchorDelta;
					scheduleVisiblePage();
					const compatibilityImageCount = await this.paintPdfImageCompatibilityLayer(canvas, pageNumber);
					if (generation !== this.referenceGeneration || !pageWrapper.isConnected) return;
					if (compatibilityImageCount > 0) {
						pageWrapper.dataset.imageFallback = String(compatibilityImageCount);
					}
					pageWrapper.querySelector(".agent-dashboard-mineru-pdf-page-placeholder")?.remove();
					canvas.hidden = false;
					pageWrapper.removeClass("is-loading", "is-error");
					pageWrapper.addClass("is-rendered");
					pageWrapper.dataset.renderState = "rendered";
					if (this.readerState.showLayoutBoxes) this.renderPdfOverlays(pageWrapper, pageNumber);
				} catch (error) {
					if (generation !== this.referenceGeneration || !pageWrapper.isConnected) return;
					if (isAbortError(error)) {
						pageWrapper.dataset.renderState = "idle";
						return;
					}
					pageWrapper.dataset.renderState = "error";
					pageWrapper.removeClass("is-loading");
					pageWrapper.addClass("is-error");
					const placeholder = pageWrapper.querySelector<HTMLElement>(
						".agent-dashboard-mineru-pdf-page-placeholder",
					);
					if (placeholder) placeholder.setText(`第 ${pageNumber} 页加载失败`);
				} finally {
					// A queued getPage/render can finish after its wrapper left the
					// window. Release again so a late allocation cannot retain pixels.
					if (generation !== this.referenceGeneration || !pageWrapper.isConnected) this.pdfRenderer.releaseCanvas(canvas);
				}
			}).catch(() => undefined);
		};

		const mountWindow = (first: number, last = first): void => {
			const previousScrollTop = scroll.scrollTop;
			firstVisiblePage = first;
			lastVisiblePage = last;
			const range = geometry.range(first, last);
			for (const [pageNumber, pageWrapper] of pageWrappers) {
				if (pageNumber >= range.first && pageNumber <= range.last) continue;
				const canvas = pageWrapper.querySelector("canvas");
				if (canvas) this.pdfRenderer.releaseCanvas(canvas);
				pageWrapper.remove();
				pageWrappers.delete(pageNumber);
			}
			for (let pageNumber = range.first; pageNumber <= range.last; pageNumber += 1) {
				let pageWrapper = pageWrappers.get(pageNumber);
				if (!pageWrapper) {
					pageWrapper = createPageWrapper(pageNumber);
					const nextPage = [...pageWrappers.keys()].filter((number) => number > pageNumber).sort((left, right) => left - right)[0];
					scroll.insertBefore(pageWrapper, pageWrappers.get(nextPage) || afterSpacer);
					pageWrappers.set(pageNumber, pageWrapper);
				}
			}
			updateSpacers();
			// DOM removal can temporarily clamp scrollTop before replacement
			// spacers are sized. The full document geometry has not changed.
			if (scroll.scrollTop !== previousScrollTop) scroll.scrollTop = previousScrollTop;
			// Prioritize the visible page; overscan still uses the same serial
			// queue and the renderer retains its cumulative canvas-pixel limit.
			const focused = pageWrappers.get(this.readerState.pdfPage) || pageWrappers.get(first);
			if (focused) queuePageRender(focused);
			pageWrappers.forEach(queuePageRender);
		};
		this.mountPdfPageWindow = (pageNumber) => {
			mountWindow(pageNumber, geometry.pageAt(geometry.offset(pageNumber) + scroll.clientHeight));
		};

		let scrollFrame = 0;
		const updateVisiblePage = (): void => {
			scrollFrame = 0;
			if (generation !== this.referenceGeneration) return;
			const top = Math.max(0, scroll.scrollTop - leadingInset);
			const currentPage = geometry.pageAt(top + Math.min(scroll.clientHeight * 0.35, 260));
			mountWindow(geometry.pageAt(top), geometry.pageAt(top + scroll.clientHeight));
			pageInput.value = String(currentPage);
			previous.disabled = currentPage <= 1;
			next.disabled = currentPage >= this.pdfRenderer.numPages;
			if (currentPage === this.readerState.pdfPage) return;
			this.readerState.pdfPage = currentPage;
			this.requestStateSave();
		};
		scheduleVisiblePage = () => {
			if (scrollFrame) return;
			scrollFrame = window.requestAnimationFrame(updateVisiblePage);
		};
		this.onReferenceEvent(scroll, "scroll", scheduleVisiblePage);
		this.referenceAbortController?.signal.addEventListener("abort", () => {
			if (scrollFrame) window.cancelAnimationFrame(scrollFrame);
		}, { once: true });

		this.mountPdfPageWindow(this.readerState.pdfPage);
		scroll.scrollTop = geometry.offset(this.readerState.pdfPage);
		scheduleVisiblePage();
		this.renderReferenceStatus(parent);
	}

	private pageHasSuspiciousBlankVisual(pageNumber: number, canvas: HTMLCanvasElement): boolean {
		const page = this.readerPackage?.viewerIndex.pages.find((candidate) => candidate.page_idx === pageNumber - 1);
		const visualBounds = page?.blocks
			.filter((block) => block.role === "visual" && Boolean(block.bbox_norm))
			.map((block) => block.bbox_norm)
			.filter((bbox): bbox is NonNullable<typeof bbox> => Boolean(bbox)) || [];
		if (!visualBounds.length || canvas.width < 1 || canvas.height < 1) return false;
		const auditWidth = Math.max(1, Math.min(192, canvas.width));
		const auditHeight = Math.max(1, Math.min(192, canvas.height));
		const auditCanvas = document.createElement("canvas");
		auditCanvas.width = auditWidth;
		auditCanvas.height = auditHeight;
		const auditContext = auditCanvas.getContext("2d", { alpha: false, willReadFrequently: true });
		if (!auditContext) return false;
		let pixels: Uint8ClampedArray;
		try {
			auditContext.drawImage(canvas, 0, 0, auditWidth, auditHeight);
			pixels = auditContext.getImageData(0, 0, auditWidth, auditHeight).data;
		} catch {
			return false;
		}
		const suspicious = visualBounds.some((bbox) => {
			const x0 = Math.max(0, Math.min(auditWidth - 1, Math.floor(auditWidth * bbox[0] / 1000)));
			const y0 = Math.max(0, Math.min(auditHeight - 1, Math.floor(auditHeight * bbox[1] / 1000)));
			const x1 = Math.max(x0 + 1, Math.min(auditWidth, Math.ceil(auditWidth * bbox[2] / 1000)));
			const y1 = Math.max(y0 + 1, Math.min(auditHeight, Math.ceil(auditHeight * bbox[3] / 1000)));
			if ((x1 - x0) * (y1 - y0) < auditWidth * auditHeight * 0.015) return false;
			const stepX = Math.max(1, Math.floor((x1 - x0) / 48));
			const stepY = Math.max(1, Math.floor((y1 - y0) / 48));
			let sampled = 0;
			let ink = 0;
			for (let y = y0; y < y1; y += stepY) {
				for (let x = x0; x < x1; x += stepX) {
					const offset = (y * auditWidth + x) * 4;
					sampled += 1;
					if (pixels[offset] < 246 || pixels[offset + 1] < 246 || pixels[offset + 2] < 246) ink += 1;
				}
			}
			return sampled >= 64 && ink / sampled < 0.0025;
		});
		auditCanvas.width = 1;
		auditCanvas.height = 1;
		return suspicious;
	}

	private async paintPdfImageCompatibilityLayer(canvas: HTMLCanvasElement, pageNumber: number): Promise<number> {
		const page = this.readerPackage?.viewerIndex.pages.find((candidate) => candidate.page_idx === pageNumber - 1);
		if (!page) return 0;
		const compatibleBlocks = page.blocks.filter((block) => {
			if (
				block.role !== "visual"
				|| block.source_type !== "image"
				|| !block.bbox_norm
				|| !block.asset_path
			) return false;
			return (block.bbox_norm[2] - block.bbox_norm[0])
				* (block.bbox_norm[3] - block.bbox_norm[1]) >= 80_000;
		});
		if (!compatibleBlocks.length) return 0;
		const parent = canvas.parentElement;
		if (!parent) return 0;
		parent.querySelectorAll(".agent-dashboard-mineru-pdf-image-layer").forEach((element) => element.remove());
		const imageLayer = parent.createDiv({
			cls: "agent-dashboard-mineru-pdf-image-layer",
			attr: { "aria-label": `PDF 第 ${pageNumber} 页图片兼容补绘` },
		});
		imageLayer.style.width = canvas.style.width;
		imageLayer.style.height = canvas.style.height;
		// Some PDF.js image operators complete after renderTask.promise and can
		// overwrite the canvas with a blank XObject. Paint the verified MinerU
		// source image after that late pass has settled.
		await new Promise<void>((resolve) => window.setTimeout(resolve, 400));
		let count = 0;
		for (const block of compatibleBlocks) {
			const relativeAssetPath = String(block.asset_path || "").replace(/\\/g, "/");
			const blob = this.readerPackage?.verifiedAssetBlobs.get(relativeAssetPath);
			if (!blob) continue;
			let compatibilityImage: HTMLImageElement | null = null;
			try {
				const verifiedUrl = this.resourceUrl(relativeAssetPath);
				if (!verifiedUrl) continue;
				const [x1, y1, x2, y2] = block.bbox_norm as NonNullable<typeof block.bbox_norm>;
				compatibilityImage = imageLayer.createEl("img", {
					attr: {
						alt: "",
						"aria-hidden": "true",
						src: verifiedUrl,
					},
				});
				compatibilityImage.style.left = `${x1 / 10}%`;
				compatibilityImage.style.top = `${y1 / 10}%`;
				compatibilityImage.style.width = `${(x2 - x1) / 10}%`;
				compatibilityImage.style.height = `${(y2 - y1) / 10}%`;
				await compatibilityImage.decode();
				count += 1;
			} catch {
				compatibilityImage?.remove();
				// Keep the native PDF.js result when an extracted asset cannot decode.
			}
		}
		if (!count) imageLayer.remove();
		return count;
	}

	private renderPdfOverlays(parent: HTMLElement, pageNumber: number): void {
		const readerPackage = this.readerPackage;
		if (!readerPackage) return;
		const pageIdx = pageNumber - 1;
		const blocks = readerPackage.viewerIndex.pages.find((page) => page.page_idx === pageIdx)?.blocks || [];
		const overlay = parent.createDiv({ cls: "agent-dashboard-mineru-pdf-overlay" });
		for (const block of blocks) {
			if (!block.bbox_norm || block.role === "discarded") continue;
			const visual = this.visualForBlock(block.id);
			const boxOptions = {
				cls: [
					"agent-dashboard-mineru-layout-box",
					`is-${block.role}`,
					visual?.id === this.readerState.currentVisualId ? "is-current" : "",
				].filter(Boolean).join(" "),
				attr: {
					"aria-label": visual ? `定位 ${visual.label}` : `${block.source_type} 版面块`,
					title: visual ? `定位 ${visual.label}` : block.source_type,
				},
			};
			const box = visual
				? overlay.createEl("button", boxOptions)
				: overlay.createDiv(boxOptions);
			if (box instanceof HTMLButtonElement) box.type = "button";
			const percent = bboxToPercent(block.bbox_norm);
			box.style.left = `${percent.left}%`;
			box.style.top = `${percent.top}%`;
			box.style.width = `${percent.width}%`;
			box.style.height = `${percent.height}%`;
			if (visual) this.onReferenceEvent(box, "click", () => void this.selectVisual(visual.id, true));
		}
	}

	private async renderVisualReference(parent: HTMLElement, generation: number): Promise<void> {
		const readerPackage = this.readerPackage;
		if (!readerPackage) return;
		if (!readerPackage.visuals.length) {
			const state = parent.createDiv({ cls: "agent-dashboard-mineru-reference-empty" });
			setIcon(state.createDiv(), "image-off");
			state.createEl("strong", { text: "没有可显示的图片或表格" });
			state.createEl("p", {
				text: readerPackage.sourceKind === "markdown"
					? "正文仍可正常阅读；当前 Markdown 中没有识别到独立图片块。"
					: readerPackage.sourceKind==="jats"?"正文与结构表格仍可阅读；图片未请求、缺失或尚不能显示，详见原文缺口记录。":"正文仍可正常阅读；当前 MinerU JSON 没有可解析的视觉资源。",
			});
			return;
		}
		const visual = this.currentVisual() || readerPackage.visuals[0];
		const index = readerPackage.visuals.indexOf(visual);
		const toolbar = parent.createDiv({ cls: "agent-dashboard-mineru-visual-toolbar" });
		const title = toolbar.createDiv();
		title.createEl("strong", { text: visual.label });
		const pageLabel = readerPackage.sourceKind !== "mineru"
			? `文中第 ${index + 1} 幅`
			: visual.captionPageIdx !== undefined && visual.captionPageIdx !== visual.pageIdx
				? `图第 ${visual.pageIdx + 1} 页 · 图注第 ${visual.captionPageIdx + 1} 页`
				: `第 ${visual.pageIdx + 1} 页`;
		title.createSpan({ text: `${pageLabel} · ${index + 1} / ${readerPackage.visuals.length}` });
		const controls = toolbar.createDiv({ cls: "agent-dashboard-mineru-visual-nav" });
		const previous = iconButton(controls, "chevron-left", "上一幅图片");
		previous.disabled = index <= 0;
		this.onReferenceEvent(previous, "click", () => void this.selectVisualAt(index - 1));
		const next = iconButton(controls, "chevron-right", "下一幅图片");
		next.disabled = index >= readerPackage.visuals.length - 1;
		this.onReferenceEvent(next, "click", () => void this.selectVisualAt(index + 1));
		const scroll = parent.createDiv({ cls: "agent-dashboard-mineru-visual-scroll" });
		const stage = scroll.createDiv({ cls: "agent-dashboard-mineru-visual-stage" });
		await this.renderVisualAsset(stage, visual, generation);
		if (generation !== this.referenceGeneration) return;
		if (visual.caption) {
			const caption = scroll.createEl("p", { cls: "agent-dashboard-mineru-visual-caption" });
			caption.createEl("strong", { text: `${visual.label}. ` });
			caption.appendText(visual.caption.replace(/^\s*(?:Extended Data Fig(?:ure)?\.?|Supplementary Fig(?:ure)?\.?|Fig(?:ure)?\.?|Table|图|表)\s*[A-Za-z0-9.-]+\s*[|｜.:：-]?\s*/i, ""));
		}
		if (visual.captionStatus === "partial") {
			const note = scroll.createDiv({ cls: "agent-dashboard-mineru-caption-note is-partial" });
			setIcon(note.createSpan(), "info");
			note.createSpan({ text: "已匹配下一页图注；MinerU 未提取到全部续栏文字，当前仅显示可验证部分。" });
		}
		const actions = scroll.createDiv({ cls: "agent-dashboard-mineru-visual-actions" });
		const back = actions.createEl("button", { text: "回到正文位置" });
		back.type = "button";
		setIcon(back.createSpan({ cls: "agent-dashboard-mineru-button-icon" }), "locate-fixed");
		this.onReferenceEvent(back, "click", () => this.scrollToVisualAnchor(visual.id));
		if (visual.display.mode === "asset") {
			const open = actions.createEl("button", { text: "打开原图" });
			open.type = "button";
			setIcon(open.createSpan({ cls: "agent-dashboard-mineru-button-icon" }), "external-link");
			this.onReferenceEvent(open, "click", () => void this.openAsset(visual.display.mode === "asset" ? visual.display.assetPath : ""));
		}
		this.renderThumbnailRail(scroll, visual.id);
		this.renderReferenceStatus(parent);
	}

	private async renderVisualAsset(
		parent: HTMLElement,
		visual: MineruReaderVisual,
		generation: number,
	): Promise<void> {
		const readerPackage = this.readerPackage;
		if (!readerPackage) return;
		if (visual.display.mode === "asset") {
			const image = parent.createEl("img", {
				attr: { alt: visual.label, loading: "eager" },
			});
			if(readerPackage.sourceKind==="jats"){
				const fail=()=>{if(generation!==this.referenceGeneration||image.hidden)return;image.hidden=true;parent.createEl("p",{text:"此图片未能解码显示，已保留原始资源；文件校验通过不等于图像可读。",cls:"rar-fulltext-error"});};
				this.onReferenceEvent(image,"error",fail);
				this.onReferenceEvent(image,"load",()=>{if(!image.naturalWidth||!image.naturalHeight||image.naturalWidth>16000||image.naturalHeight>16000||image.naturalWidth*image.naturalHeight>40000000)fail();});
			}
			image.src = this.resourceUrl(visual.display.assetPath);
			return;
		}
		if (visual.display.mode === "pdf-crop" && readerPackage.pdfPath && this.pdfRenderer.numPages) {
			const canvas = parent.createEl("canvas", { attr: { "aria-label": `${visual.label} 完整图重建` } });
			await this.pdfRenderer.renderCrop(
				visual.pageIdx + 1,
				visual.display.bbox,
				visual.display.padding,
				canvas,
				Math.max(260, parent.clientWidth - 8),
			);
			if (generation !== this.referenceGeneration) return;
			return;
		}
		const warning = parent.createDiv({ cls: "agent-dashboard-mineru-fragment-warning" });
		warning.createSpan({ text: "缺少包内 PDF，暂以 MinerU 原始碎片回退显示。" });
		const grid = parent.createDiv({ cls: "agent-dashboard-mineru-fragment-grid" });
		visual.memberAssetPaths.slice(0, 16).forEach((assetPath) => {
			const image = grid.createEl("img", { attr: { alt: `${visual.label} 碎片`, loading: "lazy" } });
			image.src = this.resourceUrl(assetPath);
		});
	}

	private renderThumbnailRail(parent: HTMLElement, currentVisualId: string): void {
		const readerPackage = this.readerPackage;
		if (!readerPackage || readerPackage.visuals.length < 2) return;
		const rail = parent.createDiv({ cls: "agent-dashboard-mineru-thumbnail-rail", attr: { "aria-label": "图片导航" } });
		const currentIndex = Math.max(0, readerPackage.visuals.findIndex((visual) => visual.id === currentVisualId));
		readerPackage.visuals.forEach((visual, index) => {
			const button = rail.createEl("button", {
				cls: visual.id === currentVisualId
					? "agent-dashboard-mineru-thumbnail is-active"
					: "agent-dashboard-mineru-thumbnail",
				attr: {
					"aria-label": `查看 ${visual.label}`,
					"aria-pressed": visual.id === currentVisualId ? "true" : "false",
				},
			});
			button.type = "button";
			const previewPath = visual.display.mode === "asset"
				? visual.display.assetPath
				: visual.memberAssetPaths[0];
			const preview = button.createSpan({ cls: "agent-dashboard-mineru-thumbnail-preview" });
			if (previewPath && Math.abs(index - currentIndex) <= 2) {
				const image = preview.createEl("img", { attr: { alt: "", loading: "lazy" } });
				image.src = this.resourceUrl(previewPath);
			} else {
				setIcon(preview, "image");
			}
			button.createSpan({ cls: "agent-dashboard-mineru-thumbnail-label", text: visual.label });
			if (visual.repairDecision === "auto") button.createSpan({ cls: "agent-dashboard-mineru-rebuilt-mark", text: "重建" });
			this.onReferenceEvent(button, "click", () => void this.selectVisual(visual.id, false));
		});
	}

	private renderReferenceStatus(parent: HTMLElement): void {
		const readerPackage = this.readerPackage;
		if (!readerPackage) return;
		const status = parent.createDiv({ cls: "agent-dashboard-mineru-reference-status" });
		const visual = this.currentVisual();
		if(readerPackage.sourceKind==="jats"){setIcon(status.createSpan(),"file-code");status.createSpan({text:"正文与图像来自同一 PMC XML 版本；按图号导航，没有 PDF 页面坐标。"});}
		else if (readerPackage.sourceKind === "markdown") {
			setIcon(status.createSpan(), "link");
			status.createSpan({ text: "图片与紧邻图注来自原始 Markdown；Figure 编号仅补在阅读显示层。" });
		} else if (visual?.captionStatus === "partial" && visual.captionPageIdx !== undefined) {
			status.addClass("has-warning");
			setIcon(status.createSpan(), "triangle-alert");
			status.createSpan({
				text: `${visual.label}：已关联第 ${visual.captionPageIdx + 1} 页图注，但 MinerU 图注文本不完整`,
			});
		} else if (visual?.captionPageIdx !== undefined && visual.captionPageIdx !== visual.pageIdx) {
			setIcon(status.createSpan(), "link");
			status.createSpan({ text: `${visual.label}：跨页图注已匹配至第 ${visual.captionPageIdx + 1} 页` });
		} else if (
			visual?.repairDecision === "auto"
			&& visual.display.mode === "fragment-set"
		) {
			status.addClass("has-warning");
			setIcon(status.createSpan(), "triangle-alert");
			status.createSpan({
				text: `${visual.label}：已识别疑似碎图，但缺少包内 PDF，当前保留 MinerU 原始图块`,
			});
		} else if (visual?.repairDecision === "auto") {
			setIcon(status.createSpan(), "scan-line");
			status.createSpan({
				text: `${visual.label}：完整图已在显示层重建 · 置信度 ${Math.round(visual.confidence * 100)}%`,
			});
		} else {
			setIcon(status.createSpan(), "shield-check");
			status.createSpan({ text: "原始 MinerU 产物保持不变；当前仅调整阅读显示。" });
		}
	}

	private observeReadingAnchors(article: HTMLElement, scroller: HTMLElement): void {
		this.readingObserver?.disconnect();
		const visualAnchors = [...article.querySelectorAll<HTMLElement>("[data-visual-id]")];
		if (visualAnchors.length && typeof IntersectionObserver === "function") {
			this.readingObserver = new IntersectionObserver((entries) => {
				const visible = entries
					.filter((entry) => entry.isIntersecting)
					.sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
				const visualId = (visible?.target as HTMLElement | undefined)?.dataset.visualId;
				if (!visualId || visualId === this.readerState.markdownAnchor) return;
				this.readerState.markdownAnchor = visualId;
				if (this.readerState.followVisualReading && this.readerState.mode === "visuals") {
					void this.selectVisual(visualId, false);
				}
				this.requestStateSave();
			}, {
				root: null,
				rootMargin: "-18% 0px -52% 0px",
				threshold: [0, 0.1, 0.5, 1],
			});
			visualAnchors.forEach((anchor) => this.readingObserver?.observe(anchor));
		}

		const pageBlocks = [...article.querySelectorAll<HTMLElement>("[data-reader-page-owner]")];
		const totalPages = Math.max(
			this.pdfRenderer.numPages,
			...(this.readerPackage?.viewerIndex.pages.map((page) => page.page_idx + 1) || [1]),
		);
		const applyMarkdownPage = (pageNumber: number): void => {
			const boundedPage = Math.max(1, Math.min(totalPages, pageNumber));
			const markdownPageChanged = boundedPage !== this.readerState.markdownPage;
			if (markdownPageChanged) {
				this.readerState.markdownPage = boundedPage;
				this.updateMarkdownPageStatus();
			}
			const shouldSyncPdf = this.readerState.followPdfReading
				&& this.readerState.mode === "pdf"
				&& this.pdfFollowInteractionSource === "markdown"
				&& this.readerState.pdfPage !== boundedPage;
			if (shouldSyncPdf) {
				this.readerState.pdfPage = boundedPage;
				this.scrollPdfToPage(boundedPage, "auto");
			}
			if (markdownPageChanged || shouldSyncPdf) this.requestStateSave();
		};
		let scrollFrame = 0;
		const updatePageFromViewportTop = (): void => {
			scrollFrame = 0;
			const pane = article.closest<HTMLElement>(".agent-dashboard-mineru-markdown-pane");
			const paneRect = pane?.getBoundingClientRect() || scroller.getBoundingClientRect();
			const headingBottom = pane?.querySelector<HTMLElement>(":scope > .agent-dashboard-mineru-pane-heading")
				?.getBoundingClientRect().bottom || paneRect.top;
			// The pane is the stable clipping boundary. Some Obsidian themes move
			// scrolling into an internal renderer and leave our nominal scroller
			// with a zero-sized or stale rect.
			const viewportTop = Math.max(paneRect.top, headingBottom) + 1;
			const viewportBottom = Math.min(paneRect.bottom, window.innerHeight);
			const pageNumber = readerPageAtViewportTop(
				pageBlocks.map((block) => {
					const rect = block.getBoundingClientRect();
					return {
						pageNumber: Number(block.dataset.readerPageOwner || 1),
						top: rect.top,
						bottom: rect.bottom,
					};
				}),
				viewportTop,
				viewportBottom,
				this.readerState.markdownPage,
			);
			applyMarkdownPage(pageNumber);
		};
		const schedulePageUpdate = (): void => {
			if (scrollFrame) return;
			scrollFrame = window.requestAnimationFrame(updatePageFromViewportTop);
		};
		document.addEventListener("scroll", schedulePageUpdate, {
			capture: true,
			passive: true,
			signal: this.workspaceAbortController?.signal,
		});
		window.addEventListener("resize", schedulePageUpdate, {
			passive: true,
			signal: this.workspaceAbortController?.signal,
		});
		this.onWorkspaceEvent(article, "click", (event) => {
			if (this.readerState.mode !== "pdf" || this.readerState.followPdfReading) return;
			const selection = window.getSelection();
			if (selection && !selection.isCollapsed && selection.toString().trim()) return;
			const target = event.target instanceof Element ? event.target : null;
			if (!target || target.closest("a, button, input, textarea, select, [role=button]")) return;
			const block = target.closest<HTMLElement>("[data-reader-page-owner]");
			const pageNumber = Number(block?.dataset.readerPageOwner || 0);
			if (!pageNumber) return;
			this.readerState.markdownPage = Math.max(1, Math.min(totalPages, pageNumber));
			this.readerState.pdfPage = this.readerState.markdownPage;
			this.updateMarkdownPageStatus();
			this.scrollPdfToPage(this.readerState.pdfPage, "smooth");
			this.requestStateSave();
		});
		this.workspaceAbortController?.signal.addEventListener("abort", () => {
			if (scrollFrame) window.cancelAnimationFrame(scrollFrame);
		}, { once: true });
		schedulePageUpdate();
	}

	private restoreMarkdownPosition(
		article: HTMLElement,
		target = readerMarkdownRestoreTarget(
			this.readerState.mode,
			this.readerState.markdownAnchor,
			this.readerState.markdownPage,
		),
	): void {
		if (target.kind === "top") {
			this.markdownScroller?.scrollTo({ top: 0, behavior: "auto" });
			return;
		}
		if (target.kind === "page") {
			const pageAnchor = article.querySelector<HTMLElement>(
				`[data-reader-page="${target.pageNumber}"]`,
			);
			if (pageAnchor) {
				pageAnchor.scrollIntoView({ block: "start" });
			}
			return;
		}
		if (target.kind !== "visual") return;
		const anchor = article.querySelector<HTMLElement>(`[data-visual-id="${CSS.escape(target.visualId)}"]`);
		anchor?.scrollIntoView({ block: "center" });
	}

	private currentVisual(): MineruReaderVisual | null {
		return this.readerPackage?.visuals.find((visual) => visual.id === this.readerState.currentVisualId) || null;
	}

	private visualForBlock(blockId: string): MineruReaderVisual | null {
		return this.readerPackage?.visuals.find((visual) => visual.memberBlockIds.includes(blockId)) || null;
	}

	private async selectVisual(
		visualId: string,
		scrollMarkdown: boolean,
	): Promise<void> {
		const visual = this.readerPackage?.visuals.find((candidate) => candidate.id === visualId);
		if (!visual) return;
		this.readerState.currentVisualId = visual.id;
		if (scrollMarkdown) this.scrollToVisualAnchor(visual.id);
		await this.renderReference();
		this.requestStateSave();
	}

	private async selectVisualAt(index: number): Promise<void> {
		const visual = this.readerPackage?.visuals[index];
		if (visual) await this.selectVisual(visual.id, false);
	}

	private scrollToVisualAnchor(visualId: string): void {
		const anchor = this.markdownScroller?.querySelector<HTMLElement>(
			`[data-visual-id="${CSS.escape(visualId)}"]`,
		);
		anchor?.scrollIntoView({ behavior: "smooth", block: "center" });
		this.readerState.markdownAnchor = visualId;
		this.requestStateSave();
	}

	private syncStateForMode(): void {
		if (this.readerState.mode === "pdf" && this.readerState.followPdfReading) {
			this.readerState.pdfPage = this.readerState.markdownPage;
			return;
		}
		if (this.readerState.mode !== "visuals" || !this.readerState.followVisualReading) return;
		const visual = this.readerPackage?.visuals.find(
			(candidate) => candidate.id === this.readerState.markdownAnchor,
		);
		if (visual) this.readerState.currentVisualId = visual.id;
	}

	private async syncReferenceToReadingPosition(): Promise<void> {
		this.syncStateForMode();
		if (this.readerState.mode === "pdf") {
			this.scrollPdfToPage(this.readerState.pdfPage, "smooth");
			return;
		}
		await this.renderReference();
	}

	private async changePdfPage(delta: number): Promise<void> {
		this.readerState.pdfPage = Math.max(
			1,
			Math.min(this.pdfRenderer.numPages, this.readerState.pdfPage + delta),
		);
		this.scrollPdfToPage(this.readerState.pdfPage, "smooth");
		this.requestStateSave();
	}

	private scrollPdfToPage(pageNumber: number, behavior: ScrollBehavior): void {
		const scroll = this.referenceHost?.querySelector<HTMLElement>(".agent-dashboard-mineru-pdf-scroll");
		if (!scroll) return;
		this.mountPdfPageWindow?.(pageNumber);
		const page = scroll.querySelector<HTMLElement>(`[data-page-number="${pageNumber}"]`);
		if (!page) {
			this.readerState.pdfPage = Math.max(1, Math.min(this.pdfRenderer.numPages, pageNumber));
			void this.renderReference();
			return;
		}
		const pageInput = this.referenceHost?.querySelector<HTMLInputElement>(
			".agent-dashboard-mineru-page-input",
		);
		if (pageInput) pageInput.value = String(pageNumber);
		const leadingInset = Number.parseFloat(window.getComputedStyle(scroll).paddingTop) || 0;
		scroll.scrollTo({
			top: alignedReaderScrollTop(
				scroll.scrollTop,
				page.getBoundingClientRect().top,
				scroll.getBoundingClientRect().top,
				leadingInset,
			),
			behavior,
		});
	}

	private async changePdfZoom(factor: number): Promise<void> {
		this.readerState.pdfZoom = Math.max(0.4, Math.min(4, this.readerState.pdfZoom * factor));
		await this.renderReference();
		this.requestStateSave();
	}

	private async openArticleMarkdown(): Promise<void> {
		const readerPackage = this.readerPackage;
		if (!readerPackage) return;
		if (readerPackage.sourceMarkdownDisposition === "runtime-derived") {
			new Notice("该旧版原文含活动 Markdown，只能通过安全阅读副本查看");
			return;
		}
		if (this.plugin.openReaderSourceMarkdown) {
			await this.plugin.openReaderSourceMarkdown(readerPackage.articlePath);
			return;
		}
		const file = this.app.vault.getAbstractFileByPath(readerPackage.articlePath);
		if (!(file instanceof TFile)) return;
		await this.app.workspace.getLeaf("tab").openFile(file);
	}

	private async openAsset(assetPath: string): Promise<void> {
		const readerPackage = this.readerPackage;
		if (!readerPackage || !assetPath) return;
		if (readerPackage.sourceKind !== "markdown") {
			const verifiedUrl = this.resourceUrl(assetPath);
			if (!verifiedUrl) {
				new Notice("未找到已验证的原始图片字节");
				return;
			}
			window.open(verifiedUrl, "_blank", "noopener,noreferrer");
			return;
		}
		if (/^https?:\/\//i.test(assetPath)) {
			window.open(assetPath, "_blank", "noopener,noreferrer");
			return;
		}
		const file = this.app.metadataCache.getFirstLinkpathDest(assetPath, readerPackage.articlePath);
		if (!(file instanceof TFile)) {
			new Notice("未找到原始图片资源");
			return;
		}
		await this.app.workspace.getLeaf("tab").openFile(file);
	}

	private resourceUrl(assetPath: string): string {
		const readerPackage = this.readerPackage;
		if (!readerPackage) return "";
		if (/^https?:\/\//i.test(assetPath)) return readerPackage.sourceKind==="jats"?"":assetPath;
		if (readerPackage.sourceKind !== "markdown") {
			const normalized = assetPath.replace(/\\/g, "/").replace(/^\.\//, "");
			const blob = readerPackage.verifiedAssetBlobs.get(normalized);
			if (!blob) return "";
			const existing = this.verifiedResourceUrls.get(normalized);
			if (existing) return existing;
			const url = URL.createObjectURL(blob);
			this.verifiedResourceUrls.set(normalized, url);
			return url;
		}
		const file = this.app.metadataCache.getFirstLinkpathDest(assetPath, readerPackage.articlePath);
		return file instanceof TFile ? this.app.vault.getResourcePath(file) : "";
	}

	private revokeVerifiedResourceUrls(): void {
		for (const url of this.verifiedResourceUrls.values()) URL.revokeObjectURL(url);
		this.verifiedResourceUrls.clear();
	}

	private clearWorkspaceLifecycle(): void {
		this.bilingualReader?.unload(); this.bilingualReader = null;
		this.referenceGeneration += 1;
		this.pdfRenderer.cancelPageRender();
		this.pdfRenderer.cancelCropRender();
		this.referenceAbortController?.abort();
		this.referenceAbortController = null;
		this.mountPdfPageWindow = null;
		this.workspaceAbortController?.abort();
		this.workspaceAbortController = null;
		this.markdownComponent?.unload();
		this.markdownComponent = null;
		this.readingObserver?.disconnect();
		this.readingObserver = null;
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;
		this.markdownScroller = null;
		this.markdownPageStatus = null;
		this.markdownPageAnchorCount = 0;
		this.referenceHost = null;
		this.workspaceEl = null;
	}

	private onWorkspaceEvent<K extends keyof HTMLElementEventMap>(
		element: HTMLElement,
		type: K,
		listener: (event: HTMLElementEventMap[K]) => void,
	): void {
		const signal = this.workspaceAbortController?.signal;
		if (!signal) return;
		element.addEventListener(type, listener as EventListener, { signal });
	}

	private onReferenceEvent<K extends keyof HTMLElementEventMap>(
		element: HTMLElement,
		type: K,
		listener: (event: HTMLElementEventMap[K]) => void,
	): void {
		const signal = this.referenceAbortController?.signal;
		if (!signal) return;
		element.addEventListener(type, listener as EventListener, { signal });
	}

	private requestStateSave(): void {
		this.rememberLayout();
		void this.app.workspace.requestSaveLayout();
	}
	rememberLayout(): void {
		if (this.readerPackage && this.app.workspace.activeLeaf === this.leaf) this.plugin.rememberPaperReference?.({ ...this.readerState });
	}
}
