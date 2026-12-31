import { questionStatus, readingRecipient } from "../reading/question-status";
import { ItemView, MarkdownRenderer, Notice, type Component, type App, type ViewStateResult, type WorkspaceLeaf } from "obsidian";
import { CLIPPER_PREFIX, requireClipper } from "../library/clipper";
import { loadBilingualDocument, parseBilingualMarkdown, imagePath } from "../reader/bilingual-document";
import { markdownImagePattern } from "../reader/markdown-images";
import { type PaperDiscussionHost, BilingualReader, bilingualRenderMarkdown } from "./bilingual-reader";
import type { BilingualReadingState } from "../reader/bilingual-position";
import type { AnnotationRecord } from "../annotations/types";
import { verifyBilingual } from "../annotations/bilingual";
import { excerptMatches } from "../annotations/excerpt";
import { bytesDigest } from "../papers/identity";
import type { BilingualLanguage } from "../reader/bilingual-document";
import { clipperVaultFile } from "../reader/paper-files";

export const CLIPPER_READER = "paper-clipper-local-reader";
export type ClipLayout = BilingualLanguage | "bilingual";
interface SinglePosition { digest: string; top: number; block?: string; inset?: number; }
export interface ClipProgress { title: string; date: string; layout?: ClipLayout; single?: Partial<Record<BilingualLanguage, SinglePosition>>; position?: BilingualReadingState; top?: number; digest: string; section: string; days: string[]; visited?: {lang: "en" | "zh-CN"; digest: string; block: string}[]; }
export function clipLayout(value: unknown): ClipLayout | undefined { return value === "en" || value === "zh-CN" || value === "bilingual" ? value : undefined; }
interface Host extends PaperDiscussionHost {
	settings: { clipperProgress: Record<string, ClipProgress>; mineruReaderBilingualLinked: boolean; mineruReaderBilingualSplitRatio: number };
	saveSettings(): Promise<void>;
	openSelectionAnnotation(): Promise<void>;
	startClippedReading(path: string, expectedKey?: string): Promise<void>;
	paperProfileId(): string;
	getVerifiedProviderProfiles(): import("../providers/profile").ProviderProfile[];
	openModelSettings(context: "reading", onReturn: () => void): void;
	startTopicFromSource(path: string): Promise<void>;
	chooseSplitReading(path: string, leaf?: WorkspaceLeaf): void;
}
export async function renderClip(app: App, markdown: string, article: HTMLElement, source: string, owner: Component, signal: AbortSignal): Promise<void> {
	const directory = requireClipper(app), assets: Array<{ relative: string; alt: string }> = [];
	const display = markdown.replace(markdownImagePattern(), (_match: string, alt: string, angle: string, raw: string, html: string) => {
		assets.push({ relative: angle || raw || html, alt: alt || "论文配图" });
		return '<span data-clip-figure="' + (assets.length - 1) + '"></span>';
	});
	await MarkdownRenderer.render(app, display, article, source, owner);
	for (const marker of article.querySelectorAll<HTMLElement>("[data-clip-figure]")) {
		signal.throwIfAborted();
		const asset = assets[Number(marker.dataset.clipFigure)];
		if (!asset) continue;
		try {
			const name = imagePath(source.slice(0, source.lastIndexOf("/")), asset.relative);
			const bytes = await directory.read(name, 12 * 1024 * 1024);
			if (!bytes) throw new Error("图片缺失");
			signal.throwIfAborted();
			const ext = name.split(".").pop()!.toLowerCase(), type = "image/" + (ext === "jpg" ? "jpeg" : ext);
			const url = URL.createObjectURL(new Blob([Uint8Array.from(bytes).buffer], { type }));
			signal.addEventListener("abort", () => URL.revokeObjectURL(url), { once: true });
			marker.createEl("img", { attr: { src: url, alt: asset.alt } });
		} catch (error) { signal.throwIfAborted(); marker.setText(asset.alt + " · " + String(error)); }
	}
}

export class ClipperReaderView extends ItemView {
	key = "";
	private opened = false;
	private active?: AbortController;
	private bilingual?: BilingualReader;
	private timer?: number;
	private heading = "剪藏文献";
	private mono?: HTMLElement;
	private layout?: ClipLayout;
	constructor(leaf: WorkspaceLeaf, private readonly plugin: Host) { super(leaf); }
	getViewType(): string { return CLIPPER_READER; }
	hasReadingContent(): boolean { return !!(this.mono?.dataset.agentAnnotationSource || this.bilingual?.panes.size); }
	getDisplayText(): string { return this.heading; }
	getIcon(): string { return "book-open"; }
	getState(): Record<string, unknown> { return { key: this.key, layout: this.layout }; }
	async setState(raw: unknown, _result: ViewStateResult): Promise<void> {
		const key = (raw as { key?: string })?.key;
		if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) return;
		this.key = key; this.layout = clipLayout((raw as { layout?: unknown }).layout); if (this.opened) await this.renderPaper();
	}
	async showLayout(layout: ClipLayout): Promise<void> {
		if (layout === this.layout && (this.mono || this.bilingual)) return;
		this.layout = layout; await this.renderPaper(); this.app.workspace.requestSaveLayout();
	}
	async onOpen(): Promise<void> { this.opened = true; if (this.key) await this.renderPaper(); }
	async onClose(): Promise<void> { this.opened = false; this.stop(); if (this.timer) { window.clearTimeout(this.timer); await this.plugin.saveSettings(); } }
	private stop(): void { this.active?.abort(); if (this.bilingual) this.removeChild(this.bilingual); this.bilingual = undefined; this.mono = undefined; }
	private track(title: string, digest: string, state?: BilingualReadingState, single?: SinglePosition, section = "正文"): void {
		const date = new Date(), day = [date.getFullYear(), String(date.getMonth()+1).padStart(2,"0"), String(date.getDate()).padStart(2,"0")].join("-");
		const history = this.plugin.settings.clipperProgress, old = history[this.key];
		const language = this.layout === "zh-CN" ? "zh-CN" : "en";
		const visit = state ? {lang:state.active,digest:state.digests[state.active],block:state.positions[state.active].blockId} : single?.block ? {lang:language as BilingualLanguage,digest:single.digest,block:single.block} : undefined;
		const seen = old?.visited || [], visited = visit ? [...seen.filter(v=>v.lang!==visit.lang || v.digest!==visit.digest || v.block!==visit.block),visit].slice(-500) : seen;
		history[this.key] = { ...(old?.digest === digest ? old : {}), title, digest, visited, layout: this.layout, date: date.toISOString(), section, days: [...new Set([...(old?.days || []), day])].slice(-45), ...(state ? { position: state } : {}), ...(single ? { single: {...old?.single, [language]: single} } : {}) };
		window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => { this.timer = undefined; void this.plugin.saveSettings().catch(e => new Notice(String(e))); }, 400);
	}
	private async renderPaper(): Promise<void> {
		this.stop(); const ctl = this.active = new AbortController(), signal = ctl.signal;
		const host = this.contentEl; host.empty(); host.removeClass("rar-clip-paired");
		try {
			const dir = requireClipper(this.app), paper = await dir.paper(this.key); signal.throwIfAborted(); this.heading = paper.title;
			const original = CLIPPER_PREFIX + paper.key + "/paper.md", saved = this.plugin.settings.clipperProgress[this.key];
			this.layout = paper.bilingual ? this.layout ?? clipLayout(saved?.layout) ?? (saved?.position ? "bilingual" : "zh-CN") : "en";
			const header = host.createDiv("rar-clip-header");
			header.createEl("h2", { text: paper.title, attr: { title: paper.title } });
			const controls = header.createDiv("rar-clip-controls");
			let layoutButtons: Array<{ layout: ClipLayout; button: HTMLButtonElement }> = [];
			if (paper.bilingual) {
				const segmented = controls.createDiv({ cls: "rar-segmented", attr: { role: "group", "aria-label": "阅读方式" } });
				for (const [value, text] of [["zh-CN", "中文"], ["en", "英文"], ["bilingual", "双语"]] as const) {
					const btn = segmented.createEl("button", { text, attr: { type: "button", "data-clip-layout": value, "aria-pressed": String(value === this.layout) } });
					btn.addEventListener("click", () => { void this.showLayout(value); }, { signal });
					layoutButtons.push({ layout: value, button: btn });
				}
			}
			const actions = controls.createDiv("rar-clip-actions");
			const guideBtn = actions.createEl("button", { text: "带读本文", attr: { type: "button" } });
			const status = actions.createSpan({ cls: "rar-question-status" });
			const connect = actions.createEl("button", { text: "连接并测试模型", attr: { type: "button" } });
			const refreshGuide = () => {
				if (signal.aborted) return;
				const id = this.plugin.paperProfileId();
				const model = readingRecipient(this.plugin.getVerifiedProviderProfiles().find(p => p.id === id));
				status.setText(questionStatus(model?.label, "本文", false));
				connect.hidden = !!model;
				guideBtn.title = model ? "继续或开始本文带读" : "查看已有带读，生成讲解需先连接模型";
				guideBtn.onclick = () => {
					void this.plugin.startClippedReading(original, model?.key ?? "").catch(e => { refreshGuide(); new Notice(String(e)); });
				};
			};
			connect.onclick = () => this.plugin.openModelSettings("reading", refreshGuide);
			refreshGuide();
			const topicBtn = actions.createEl("button", { text: "主题学习", attr: { type: "button", title: "带上本文，可加入其他文献做跨篇比较" } });
			topicBtn.onclick = () => void this.plugin.startTopicFromSource(original).catch(e => new Notice(String(e)));
			const vault = (this.app.vault.adapter as {getBasePath?: () => string}).getBasePath?.();
			const localPath = vault && clipperVaultFile(vault, dir.root, paper.folder, this.layout === "zh-CN" ? "paper.zh-CN.md" : "paper.md");
			if (localPath && this.app.vault.getAbstractFileByPath(localPath)) {
				const splitBtn = actions.createEl("button", { text: "双栏对照…", attr: { type: "button", title: "选择对照文件…" } });
				splitBtn.onclick = () => this.plugin.chooseSplitReading(localPath, this.leaf);
			}
			if (this.layout === "bilingual") {
				const pairedHost = host.createDiv();
				try {
					const doc = await loadBilingualDocument(dir, original, signal); signal.throwIfAborted();
					host.addClass("rar-clip-paired");
					const b = new BilingualReader({ discussions: this.plugin, app: this.app, host: pairedHost, document: doc, signal, ordinary: () => {}, hideOrdinary: true,
						annotate: () => this.plugin.openSelectionAnnotation(), outlineLeaf: this.leaf, state: saved?.position, defaultLinked: this.plugin.settings.mineruReaderBilingualLinked,
						ratio: this.plugin.settings.mineruReaderBilingualSplitRatio, renderMarkdown: renderClip, onState: state => {
							const file = doc.files[state.active], block = file.blocks.find(x => x.id === state.positions[state.active].blockId);
							const h = block && file.blocks.find(x => x.chapter === block.chapter && x.kind === "heading");
							this.track(paper.title, paper.englishDigest, state, undefined, h ? file.text.slice(h.start,h.end).replace(/^#+\s*/, "").trim() : "正文");
						} });
					this.bilingual = b; this.addChild(b); await b.render(); signal.throwIfAborted(); this.track(paper.title, paper.englishDigest, b.snapshot()); return;
				} catch (error) {
					signal.throwIfAborted();
					if (this.bilingual) this.removeChild(this.bilingual);
					this.bilingual = undefined;
					pairedHost.remove();
					host.removeClass("rar-clip-paired");
					this.layout = "en";
					for (const item of layoutButtons) item.button.setAttribute("aria-pressed", String(item.layout === "en"));
					host.createEl("p", { cls: "rar-clip-fallback-notice", text: "对照资料暂不可用，已打开英文原文。 " + String(error) });
				}
			}
			const language = this.layout === "zh-CN" ? "zh-CN" : "en";
			const source = language === "en" ? original : original.replace(/paper\.md$/, "paper.zh-CN.md");
			const text = await dir.text(source); signal.throwIfAborted();
			const wrapper = host.createDiv("markdown-reading-view"), article = wrapper.createEl("article", { cls: "markdown-rendered" });
			this.mono = article;
			const parsed = parseBilingualMarkdown(text);
			await renderClip(this.app, bilingualRenderMarkdown({text, ...parsed}), article, source, this, signal); signal.throwIfAborted();
			// The renderer counted the inserted navigation markers. Use the original file's line numbers for selections.
			article.querySelectorAll("[data-agent-annotation-source]").forEach(el => el.removeAttribute("data-agent-annotation-source"));
			const byId = new Map(parsed.blocks.map(block => [block.id, block]));
			let current: (typeof parsed.blocks)[number] | undefined;
			for (const el of article.querySelectorAll<HTMLElement>("[data-bilingual-anchor],p,li,blockquote,td,th,h1,h2,h3,h4,h5,h6")) {
				if (el.dataset.bilingualAnchor) { current = byId.get(el.dataset.bilingualAnchor); continue; }
				if (!current || el.querySelector("[data-bilingual-anchor]")) continue;
				el.dataset.agentAnnotationSource = source;
				el.dataset.agentAnnotationLineStart = String(current.lineStart);
				el.dataset.agentAnnotationLineEnd = String(current.lineEnd);
			}
			article.dataset.agentAnnotationSource = source;
			const digest = bytesDigest(new TextEncoder().encode(text)), place = saved?.single?.[language];
			const anchors = Array.from(article.querySelectorAll<HTMLElement>("[data-bilingual-anchor]")).reverse();
			const headings = Array.from(article.querySelectorAll("h1,h2,h3,h4")).reverse();
			const edge = () => host.getBoundingClientRect().top + 60;
			const anchor = place?.digest === digest && anchors.find(el => el.dataset.bilingualAnchor === place.block);
			host.scrollTop = anchor && place ? host.scrollTop + anchor.getBoundingClientRect().top - edge() + (place.inset || 0) :
				place?.digest === digest ? place.top : language === "en" && saved?.digest === paper.englishDigest ? saved.top || 0 : 0;
			const remember = () => {
				if (!host.isShown()) return;
				const top = edge(), current = anchors.find(el => el.getBoundingClientRect().top <= top);
				const heading = headings.find(el => el.getBoundingClientRect().top <= top);
				this.track(paper.title, paper.englishDigest, undefined, { digest, top: host.scrollTop, block: current?.dataset.bilingualAnchor, inset: current ? top - current.getBoundingClientRect().top : 0 }, heading?.textContent || "正文");
			};
			host.addEventListener("scroll", remember, { signal, passive: true }); remember();
		} catch (error) { if (!signal.aborted) host.createEl("p", { text: String(error) }); }
	}
	async revealOffset(offset: number, lang: "en" | "zh-CN" = "en"): Promise<void> {
		if (!this.bilingual && this.layout !== lang) await this.showLayout(lang);
		const source = CLIPPER_PREFIX + this.key + (lang === "en" ? "/paper.md" : "/paper.zh-CN.md");
		const text = await requireClipper(this.app).text(source);
		const blocks = parseBilingualMarkdown(text).blocks;
		const block = blocks.find(b => offset >= b.start && offset < b.end);
		const article = this.bilingual?.panes.get(lang)?.article ?? (lang === this.layout ? this.mono : undefined);
		const el = block && article?.querySelector('[data-bilingual-anchor="' + block.id + '"]');
		if (!el) throw new Error("不能确认这个证据段落的位置，请刷新后核对");
		el.scrollIntoView({ block: "center" });
	}
	async reveal(record: AnnotationRecord): Promise<void> {
		const language = record.sourcePath.endsWith("/paper.zh-CN.md") ? "zh-CN" : "en";
		if (record.bilingual && !this.bilingual) await this.showLayout("bilingual");
		if (!record.bilingual && !this.bilingual && this.layout !== language) await this.showLayout(language);
		if (this.bilingual && record.bilingual) { await verifyBilingual(this.app, record); this.bilingual.reveal(record); return; }
		const text = await requireClipper(this.app).text(record.sourcePath);
		if (!record.excerpt || !excerptMatches(record,text) || !record.sourceAnchor) throw new Error("历史选段的来源版本已变化，请核对");
		const article = this.mono || this.bilingual?.panes.get(language)?.article;
		if (!article) throw new Error("原文未就绪");
		const block = parseBilingualMarkdown(text).blocks.find(b => b.start <= record.sourceAnchor!.start && record.sourceAnchor!.end <= b.end);
		if (!block) throw new Error("无法定位原文段落");
		const elements = article.querySelectorAll("p,li,blockquote,td,th,h1,h2,h3,h4,h5,h6");
		const hits = Array.from(elements).filter(el => (el.textContent || "").includes(record.selectedText));
		if (hits.length !== 1) { await this.revealOffset(record.sourceAnchor.start, language); return; }
		hits[0].scrollIntoView({block:"center"});
	}
}
