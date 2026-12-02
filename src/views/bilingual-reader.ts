import { Component, MarkdownRenderer, Modal, type App, type WorkspaceLeaf } from "obsidian";
import { bindBilingualSelection } from "../annotations/bilingual";
import type { AnnotationRecord } from "../annotations/types";
import { annotationDisplayText, revealMarkdownRange } from "../annotations/markdown-selection";
import type { BilingualBlock, BilingualDocument, BilingualFile, BilingualLanguage } from "../reader/bilingual-document";
import { bilingualPositionAt, bilingualScrollTarget, correspondingBilingualPosition, normalizeBilingualState, type BilingualGeometry, type BilingualReadingState } from "../reader/bilingual-position";
import { applySplitLayout, sourceSplitRatio } from "./split-layout";
import { BilingualParagraphHover } from "./bilingual-paragraph-hover";
import { renderReadingNoteProperties } from "./reading-note-properties";
import { bindSplitOutline, createSplitOutlineButton, refreshSplitOutline, scrollWithinReadingPane, splitOutlineHeadings, type OutlineHeading } from "./split-outline";

/** Markers affect rendering only. Source offsets remain those of the unmodified files. */
export function bilingualRenderMarkdown(file: Pick<BilingualFile, "bodyStart" | "text" | "blocks">): string {
	let cursor = file.bodyStart, result = "";
	for (const block of file.blocks) {
		if (block.kind === "footnote" || block.kind === "reference") continue;
		result += file.text.slice(cursor, block.start) + `\n\n<span data-bilingual-anchor="${block.id}"></span>\n\n`;
		cursor = block.start;
	}
	return result + file.text.slice(cursor);
}
export interface BilingualPane { language: BilingualLanguage; scroller: HTMLElement; article: HTMLElement; anchors: Map<string, HTMLElement>; }
export interface PaperDiscussionHost { mountPaperDiscussions?(reader: BilingualReader, toolbar: HTMLElement): void; }
export interface BilingualReaderOptions { discussions?: PaperDiscussionHost; app: App; host: HTMLElement; document: BilingualDocument; signal: AbortSignal; ordinary(): void; hideOrdinary?: boolean; annotate?(): Promise<void>; ratio?: number; reversed?: boolean; onRatio?(ratio: number): void; defaultLinked?: boolean; defaultPropertiesLanguage?: BilingualLanguage; state?: unknown; renderMarkdown?(app: App, markdown: string, article: HTMLElement, source: string, owner: Component, signal: AbortSignal): Promise<void>; onState?(state: BilingualReadingState): void; outlineLeaf?: WorkspaceLeaf; }
const STATUS: Record<string, string> = { "not-started": "尚未翻译", "in-progress": "翻译中", "needs-review": "译文待复核", reviewed: "记录标为已审阅", failed: "翻译记录失败", unknown: "译文状态未确认" };

export class BilingualReader extends Component {
	readonly panes = new Map<BilingualLanguage, BilingualPane>();
	state: BilingualReadingState;
	private readonly programmatic = new Set<BilingualLanguage>();
	private frame = 0;
	private resizeFrame = 0;
	private checkLayout?: () => void;
	private restoring = true;
	private onLayoutReady?: () => void;
	private navigated = false;
	restoreDiscussion(callback: () => void): void {
		if (this.navigated) return;
		if (this.restoring) {
			this.onLayoutReady = callback;
			this.checkLayout?.();
		} else callback();
	}
	private linkedInput?: HTMLInputElement;
	private paragraphHover?: BilingualParagraphHover;
	private message?: HTMLElement;
	private invalidated = false;
	private reversed: boolean;
	private applyLayout?: () => void;
	constructor(readonly options: BilingualReaderOptions) { super(); this.state = normalizeBilingualState(options.state, options.document, options.defaultLinked); this.reversed = options.reversed === true; }
	setReversed(reversed: boolean): void { if (this.options.signal.aborted) return; this.paragraphHover?.clear(); this.snapshot(); this.reversed = reversed; this.applyLayout?.(); }
	async render(): Promise<void> {
		const { app, host, document: doc, signal } = this.options;
		const outlineLeaf = this.options.outlineLeaf;
		host.classList.add("agent-bilingual-shell");
		renderReadingNoteProperties(host, {
			sources: doc.files, defaultLanguage: this.options.defaultPropertiesLanguage ?? "zh-CN", signal, state: this.state.noteProperties,
			beforeChange: () => { this.paragraphHover?.clear(); for (const language of ["en", "zh-CN"] as const) this.capture(language); },
			onChange: state => { if (state) this.state.noteProperties = state; else delete this.state.noteProperties; this.publish(); },
		});
		const toolbar = host.createDiv({ cls: "agent-bilingual-toolbar" });
		const outlineButton = outlineLeaf && createSplitOutlineButton(toolbar, outlineLeaf, signal);
		const headings: Record<BilingualLanguage, OutlineHeading[]> = { en: [], "zh-CN": [] };
		let detachOutline: (() => void) | undefined;
		const canSync = doc.syncAvailable;
		const statusLabel = toolbar.createEl("span", { cls: "agent-bilingual-mode-label", text: canSync ? "段落联动" : "独立滚动", attr: { title: canSync ? "双语对照 · 按段落联动" : "双语阅读 · 段落对应未确认，两栏独立滚动" } });
		statusLabel.dataset.syncAvailable = String(canSync);
		const linkedLabel = toolbar.createEl("label", { cls: "agent-bilingual-linked" });
		this.linkedInput = linkedLabel.createEl("input", { attr: { type: "checkbox", "aria-label": "双栏联动" } });
		linkedLabel.createSpan({ text: "双栏联动" }); this.linkedInput.checked = this.state.linked; this.linkedInput.disabled = !canSync;
		this.linkedInput.addEventListener("change", () => { this.state.linked = this.linkedInput!.checked && canSync && !this.invalidated; if (this.state.linked) this.synchronize(this.state.active); this.publish(); }, { signal });
		const hoverLabel = toolbar.createEl("label", { cls: "agent-bilingual-linked", attr: { title: "高亮已有结构配对的正文段落，不滚动另一栏" } });
		const hoverInput = hoverLabel.createEl("input", { attr: { type: "checkbox", "aria-label": "悬停段落对照" } });
		hoverInput.disabled = true;
		hoverLabel.createSpan({ text: "悬停对照" });
		const hoverHint = toolbar.createSpan({ cls: "agent-bilingual-status", attr: { role: "status", hidden: "" } });
		this.message = toolbar.createSpan({ cls: "agent-bilingual-sync-message", attr: { role: "status" } });
		const status = toolbar.createEl("span", { text: STATUS[doc.status] + (doc.humanReview === "reviewed" ? " · 已审阅" : " · 未审阅"), cls: "agent-bilingual-status agent-bilingual-review-badge" });
		status.setAttribute("title", doc.stale ? "译文英语来源已过期" : "结构对应不代表译文含义已经核验");
		if (!this.options.hideOrdinary) { const ordinary = toolbar.createEl("button", { text: "单语图文", attr: { type: "button", title: "返回单语图文" } }); ordinary.addEventListener("click", this.options.ordinary, { signal }); }
		if (doc.issues.length) host.createEl("p", { text: doc.issues.join("；"), cls: "agent-bilingual-issues", attr: { role: "status" } });
		const workspace = host.createDiv({ cls: "agent-bilingual-workspace" });
		let ratio = Math.max(0.3, Math.min(0.7, this.options.ratio ?? 0.5));
		const applyRatio = this.applyLayout = (): void => applySplitLayout(workspace, ratio, this.reversed);
		applyRatio();
		for (const language of ["en", "zh-CN"] as const) {
			if (signal.aborted) return;
			const file = doc.files[language], pane = workspace.createEl("section", { cls: "agent-bilingual-pane", attr: { "aria-label": language === "en" ? "英文原文" : "中文译文", "data-bilingual-language": language, "data-split-side": language === "en" ? "left" : "right" } });
			const heading = pane.createDiv({ cls: "agent-bilingual-pane-heading" }); heading.createEl("strong", { text: language === "en" ? "英文原文" : "中文译文", attr: { title: file.path } });
			heading.createSpan({ text: file.path.split("/").pop(), cls: "agent-split-file-name", attr: { title: file.path } });
			const sync = heading.createEl("button", { text: "同步另一栏", attr: { type: "button", "data-bilingual-sync": language, title: "以本栏同步另一栏" } }); sync.disabled = !canSync;
			sync.addEventListener("click", () => { this.activate(language); this.synchronize(language); }, { signal });
			const annotate = heading.createEl("button", { text: "批注", attr: { type: "button", "data-bilingual-annotate": language } });
			annotate.disabled = !this.options.annotate;
			annotate.addEventListener("mousedown", event => event.preventDefault(), { signal });
			annotate.addEventListener("click", () => { this.activate(language); const selection = window.getSelection(); if (!selection?.anchorNode || !article.contains(selection.anchorNode) || !selection.focusNode || !article.contains(selection.focusNode)) { this.message?.setText("请先在本栏选择文字"); return; } void this.options.annotate?.(); }, { signal });
			const scroller = pane.createDiv({ cls: "agent-bilingual-scroll markdown-reading-view", attr: { tabindex: "0" } });
			const article = scroller.createEl("article", { cls: "markdown-rendered agent-bilingual-article", attr: { "data-bilingual-document": doc.root } });
			if (this.options.renderMarkdown) await this.options.renderMarkdown(app, bilingualRenderMarkdown(file), article, file.path, this, signal);
			else await MarkdownRenderer.render(app, bilingualRenderMarkdown(file), article, file.path, this);
			if (signal.aborted || !article.isConnected) return;
			// Discard offsets supplied by rendering transformed Markdown; bind the raw source below.
			article.querySelectorAll("[data-agent-annotation-source]").forEach(el => el.removeAttribute("data-agent-annotation-source"));
			article.dataset.agentAnnotationSource = file.path;
			bindBilingualSelection(article, element => { if (element.closest(".rar-inline-thread")) throw new Error("请选择论文原句"); if (this.invalidated || signal.aborted) throw new Error("双语资料已变化或关闭，请重新打开划选"); const block = this.blockForElement(language, element); if (!block) throw new Error("无法确定本栏选区段落"); return { document: doc, language, block }; });
			const anchors = this.bindAnchors(article, file); this.scopeLinks(article, language);
			if (outlineLeaf) {
				const headingAnchors = new Map<HTMLElement, string>();
				for (const block of file.blocks) {
					const anchor = anchors.get(block.id);
					if (block.kind === "heading" && anchor) headingAnchors.set(anchor, block.id);
				}
				headings[language] = splitOutlineHeadings(article, headingAnchors);
			}
			article.addEventListener("click", event => {
				const target = event.target instanceof Element ? event.target.closest("img") as HTMLImageElement | null : null;
				if (!target || !target.src) return;
				event.preventDefault(); const modal = new Modal(app); modal.titleEl.setText(language === "en" ? "英文原文图片" : "中文译文图片");
				const image = modal.contentEl.createEl("img", { attr: { src: target.src, alt: target.alt } }); image.style.maxWidth = "100%"; modal.open();
				signal.addEventListener("abort", () => modal.close(), { once: true });
			}, { signal });
			this.panes.set(language, { language, scroller, article, anchors });
			for (const type of ["wheel", "pointerdown", "touchstart", "keydown", "focusin"] as const) pane.addEventListener(type, () => this.activate(language), { signal, passive: type === "wheel" || type === "touchstart" });
			scroller.addEventListener("scroll", () => {
				if (this.restoring || this.programmatic.has(language) || this.options.signal.aborted) return;
				this.capture(language);
				if (this.frame) cancelAnimationFrame(this.frame);
				this.frame = requestAnimationFrame(() => { this.frame = 0; this.capture(language); if (this.state.linked && this.state.active === language) this.synchronize(language); else this.publish(); });
			}, { signal, passive: true });
			if (language === "en") {
				const splitter = workspace.createDiv({ cls: "agent-bilingual-splitter", attr: { role: "separator", tabindex: "0", "aria-label": "调整英文与中文栏宽", "aria-orientation": "vertical", "aria-valuemin": "30", "aria-valuemax": "70", "aria-valuenow": String(Math.round(ratio * 100)) } });
				const change = (next: number): void => { for (const l of ["en", "zh-CN"] as const) this.capture(l); ratio = Math.max(0.3, Math.min(0.7, next)); applyRatio(); this.options.onRatio?.(ratio); };
				let dragging = false;
				splitter.addEventListener("pointerdown", event => { event.preventDefault(); dragging = true; splitter.setPointerCapture(event.pointerId); }, { signal });
				splitter.addEventListener("pointermove", event => { if (!dragging) return; const rect = workspace.getBoundingClientRect(); if (rect.width) change(sourceSplitRatio((event.clientX - rect.left) / rect.width, this.reversed)); }, { signal });
				for (const event of ["pointerup", "pointercancel", "lostpointercapture"] as const) splitter.addEventListener(event, () => { dragging = false; }, { signal });
				splitter.addEventListener("keydown", event => { if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return; event.preventDefault(); change(ratio + (event.key === "ArrowLeft" ? -0.02 : 0.02) * (this.reversed ? -1 : 1)); }, { signal });
			}
		}
		if (doc.syncAvailable && !doc.stale) {
			const hover = this.paragraphHover = new BilingualParagraphHover(doc, this.panes.get("en")!, this.panes.get("zh-CN")!, signal);
			hoverInput.disabled = false;
			hoverInput.checked = this.state.paragraphHover === true;
			const applyHover = (): void => {
				const count = hover.setEnabled(hoverInput.checked);
				hoverHint.hidden = !hoverInput.checked;
				hoverHint.setText(count ? `${count} 对段落可对照` : "本篇暂无可对应的正文段落");
			};
			applyHover();
			hoverInput.addEventListener("change", () => {
				if (this.invalidated) return;
				if (hoverInput.checked) this.state.paragraphHover = true; else delete this.state.paragraphHover;
				applyHover(); this.publish();
			}, { signal });
			this.registerEvent(app.workspace.on("active-leaf-change", hover.clear));
		} else hoverLabel.title = "需要有效的双语段落配对";
		applyRatio();
		for (const language of ["en", "zh-CN"] as const) this.restore(language);
		this.options.discussions?.mountPaperDiscussions?.(this, toolbar);
		// Electron can suspend animation frames while reopening a vault. Restore as soon as the panes have measurable layout.
		const ready = () => {
			if (!this.restoring || signal.aborted || [...this.panes.values()].some(p =>
				!p.article.isConnected || p.scroller.clientHeight <= 0 || p.article.getBoundingClientRect().height <= 0)) return;
			for (const language of ["en", "zh-CN"] as const) this.restore(language);
			this.restoring = false;
			if (outlineLeaf && outlineButton && !this.invalidated) {
				const reader = this;
				detachOutline = bindSplitOutline(outlineLeaf, {
					get active() { return reader.state.active; },
					headings,
					jump: (language, id) => { if (language !== "markdown") this.jumpToHeading(language, id, headings); },
				}, signal);
				outlineButton.disabled = false;
			}
			this.publish();
			if (!this.navigated) this.onLayoutReady?.();
			this.onLayoutReady = undefined;
		};
		this.checkLayout = ready;
		const resize = new ResizeObserver(() => {
			this.paragraphHover?.clear();
			if (this.restoring) { ready(); return; }
			if (this.resizeFrame) cancelAnimationFrame(this.resizeFrame);
			this.resizeFrame = requestAnimationFrame(() => { this.resizeFrame = 0; if (signal.aborted) return; for (const language of ["en", "zh-CN"] as const) this.restore(language); });
		});
		for (const pane of this.panes.values()) { resize.observe(pane.article); resize.observe(pane.scroller); }
		ready();
		signal.addEventListener("abort", () => { resize.disconnect(); cancelAnimationFrame(this.frame); cancelAnimationFrame(this.resizeFrame); this.onLayoutReady = undefined; this.checkLayout = undefined; }, { once: true });
		const changed = (path: string): void => {
			if (signal.aborted) return;
			if (![doc.files.en.path, doc.files["zh-CN"].path, doc.metadataPath].includes(path)) return;
			this.invalidated = true; this.state.linked = false; this.linkedInput!.checked = false; this.linkedInput!.disabled = true;
			detachOutline?.();
			if (outlineButton) outlineButton.disabled = true;
			this.paragraphHover?.setEnabled(false); hoverInput.checked = false; hoverInput.disabled = true; hoverHint.hidden = true;
			delete this.state.paragraphHover;
			for (const button of host.querySelectorAll<HTMLButtonElement>("[data-bilingual-sync]")) button.disabled = true;
			this.message!.setText("双语资料已变化，请重新打开核对；历史内容仍保留"); this.publish();
		};
		this.registerEvent(app.vault.on("modify", file => changed(file.path)));
		this.registerEvent(app.vault.on("delete", file => changed(file.path)));
		this.registerEvent(app.vault.on("rename", (file, old) => { changed(file.path); changed(old); }));
	}
	focusDiscussion(language: BilingualLanguage, element: HTMLElement, range?: Range): void {
		const pane = this.panes.get(language);
		if (!pane || !pane.article.contains(element)) return;
		this.activate(language);
		this.programmatic.add(language);
		scrollWithinReadingPane(pane.scroller, range || element, "center");
		this.capture(language);
		if (this.state.linked) this.synchronize(language);
		else this.publish();
	}
	get stale(): boolean { return this.invalidated || this.options.signal.aborted; }
	private activate(language: BilingualLanguage): void {
		this.navigated = true;
		const changed = this.state.active !== language;
		this.state.active = language;
		this.programmatic.delete(language);
		if (changed && this.options.outlineLeaf) refreshSplitOutline(this.options.outlineLeaf);
	}
	private jumpToHeading(language: BilingualLanguage, id: string, headings: Record<BilingualLanguage, OutlineHeading[]>): void {
		if (this.invalidated || this.restoring || this.options.signal.aborted) return;
		const heading = headings[language].find(item => item.id === id);
		const pane = this.panes.get(language);
		if (!heading || !pane?.article.contains(heading.element)) return;
		cancelAnimationFrame(this.frame);
		this.frame = 0;
		this.activate(language);
		this.programmatic.add(language);
		this.scrollToElement(language, heading.element);
		this.capture(language);
		if (this.state.linked && heading.blockId) {
			const other = language === "en" ? "zh-CN" : "en";
			const position = correspondingBilingualPosition(this.options.document, language, { blockId: heading.blockId, progress: 0 });
			const target = position && headings[other].find(item => item.blockId === position.blockId);
			if (target && this.panes.get(other)?.article.contains(target.element)) {
				this.programmatic.add(other);
				this.scrollToElement(other, target.element);
				this.capture(other);
			}
		}
		this.publish();
	}
	private geometry(language: BilingualLanguage): BilingualGeometry[] {
		const pane = this.panes.get(language); if (!pane) return [];
		const top = pane.scroller.getBoundingClientRect().top;
		return [...pane.anchors].map(([blockId, element]) => ({ blockId, top: pane.scroller.scrollTop + element.getBoundingClientRect().top - top }));
	}
	private capture(language: BilingualLanguage): void {
		const pane = this.panes.get(language); if (!pane || this.restoring || this.options.signal.aborted || !pane.article.isConnected || pane.scroller.clientHeight <= 0 || pane.scroller.scrollHeight <= pane.scroller.clientHeight || pane.article.getBoundingClientRect().height <= 0) return;
		const position = bilingualPositionAt(this.geometry(language), pane.scroller.scrollTop, pane.scroller.scrollHeight); if (position) this.state.positions[language] = position;
	}
	private restore(language: BilingualLanguage): void {
		const pane = this.panes.get(language); if (!pane) return;
		const top = bilingualScrollTarget(this.geometry(language), this.state.positions[language], pane.scroller.scrollHeight, Math.max(0, pane.scroller.scrollHeight - pane.scroller.clientHeight));
		if (top === null || Math.abs(pane.scroller.scrollTop - top) < 0.5) return;
		this.programmatic.add(language); pane.scroller.scrollTop = top;
	}
	synchronize(from: BilingualLanguage): void {
		if (this.invalidated || this.options.signal.aborted) return;
		if (!this.options.document.syncAvailable) return;
		if (this.options.host.querySelector(".rar-annotation-covered")) { this.capture(from); this.publish(); return; }
		this.capture(from); const target = from === "en" ? "zh-CN" : "en", position = correspondingBilingualPosition(this.options.document, from, this.state.positions[from]);
		if (!position || !this.panes.get(target)?.anchors.has(position.blockId)) { this.message?.setText("此处没有可定位的对应段落"); return; }
		this.state.positions[target] = position; this.restore(target); this.capture(target); this.message?.setText(""); this.publish();
	}
	private publish(): void { this.options.onState?.(structuredClone(this.state)); }
	snapshot(): BilingualReadingState { for (const language of ["en", "zh-CN"] as const) this.capture(language); return structuredClone(this.state); }
	reveal(record: AnnotationRecord): void {
		const proof = record.bilingual; if (!proof || this.invalidated || this.options.signal.aborted) throw new Error("双语定位已失效");
		const pane = this.panes.get(proof.language), block = this.options.document.files[proof.language].blocks.find(b => b.id === proof.block.id);
		if (!pane || !block) throw new Error("双语段落不存在");
		this.activate(proof.language); this.state.positions[proof.language] = { blockId: block.id, progress: 0 }; this.restore(proof.language);
		// Search only inside this raw block's rendered paragraph, never elsewhere in the article.
		const elements = [...pane.article.querySelectorAll<HTMLElement>("p, li, blockquote, td, th, h1, h2, h3, h4, h5, h6")].filter(el => this.blockForElement(proof.language, el)?.id === block.id);
		const file = this.options.document.files[proof.language], anchor = record.sourceAnchor;
		if (!anchor) throw new Error("保存的原文位置缺失");
		const matches = elements.map(el => ({ el, range: revealMarkdownRange(el, file.text, block.start, block.end, anchor.start, anchor.end) })).filter(item => item.range && !elements.some(other => other !== item.el && item.el.contains(other) && revealMarkdownRange(other, file.text, block.start, block.end, anchor.start, anchor.end)));
		if (matches.length !== 1) throw new Error("对应段落已打开，渲染选区无法唯一确认；请核对保存的文字");
		const { el, range } = matches[0];
		window.getSelection()?.removeAllRanges(); window.getSelection()?.addRange(range!);
		el.classList.add("agent-bilingual-excerpt-target"); this.scrollToElement(proof.language, el, "center");
		const position = bilingualPositionAt(this.geometry(proof.language), pane.scroller.scrollTop, pane.scroller.scrollHeight); if (position) this.state.positions[proof.language] = position;
		this.capture(proof.language);
		if (this.state.linked) this.synchronize(proof.language); else this.publish();
		this.message?.setText(quoteLanguage(proof.language) + "已定位保存时的选句所在段落：" + annotationDisplayText(record.selectedText).slice(0, 80));
	}
	private bindAnchors(article: HTMLElement, file: BilingualFile): Map<string, HTMLElement> {
		const anchors = new Map<string, HTMLElement>();
		for (const marker of article.querySelectorAll<HTMLElement>("[data-bilingual-anchor]")) {
			const block = file.blocks.find(b => b.id === marker.dataset.bilingualAnchor); if (!block) continue;
			marker.closest("p")?.classList.add("agent-bilingual-marker"); anchors.set(block.id, marker);
		}
		for (const block of file.blocks.filter(b => b.kind === "footnote")) {
			const id = /^\s{0,3}\[\^([^\]]+)\]:/.exec(file.text.slice(block.start, block.end))?.[1];
			const reference = id ? article.querySelector<HTMLAnchorElement>(`a[data-footref="${CSS.escape(id)}"]`) : null;
			const target = reference?.getAttribute("href")?.replace(/^#/, "");
			const footnote = target ? article.querySelector<HTMLElement>(`[id="${CSS.escape(target)}"]`) : id ? article.querySelector<HTMLElement>(`[id="fn-${CSS.escape(id)}"], [id^="fn-${CSS.escape(id)}-"], [data-footnote-id="${CSS.escape(id)}"]`) : null;
			if (footnote) { footnote.dataset.bilingualAnchor = block.id; anchors.set(block.id, footnote); }
		}
		return anchors;
	}
	private scrollToElement(language: BilingualLanguage, element: HTMLElement, align: "start" | "center" = "start"): void {
		const pane = this.panes.get(language); if (!pane || !pane.article.contains(element)) return;
		scrollWithinReadingPane(pane.scroller, element, align);
	}
	private scopeLinks(article: HTMLElement, language: BilingualLanguage): void {
		const ids = new Map<string, string>(), targets = new Map<string, HTMLElement>();
		for (const element of article.querySelectorAll<HTMLElement>("[id]")) { const old = element.id, id = "bilingual-" + language + "-" + old; ids.set(old, id); targets.set(id, element); element.id = id; }
		for (const link of article.querySelectorAll<HTMLAnchorElement>("a")) {
			const href = link.getAttribute("href") || ""; if (!href.startsWith("#")) continue;
			let target = href.slice(1); try { target = decodeURIComponent(target); } catch { /* Keep literal identifier. */ }
			const id = ids.get(target); if (id) link.setAttribute("href", "#" + id);
		}
		// Capture before MarkdownRenderer's footnote handlers, which may scroll/focus outer containers.
		article.addEventListener("click", event => {
			const link = (event.target as Element | null)?.closest?.("a[href]"); if (!link || !article.contains(link)) return;
			const href = link.getAttribute("href") || ""; if (!href.startsWith("#")) return;
			event.preventDefault(); event.stopImmediatePropagation();
			if (this.invalidated || this.options.signal.aborted) return;
			let id = href.slice(1); try { id = decodeURIComponent(id); } catch { /* Match literal malformed escapes only inside this article. */ }
			const target = targets.get(id);
			if (!target) { this.message?.setText("当前文档未找到该引用位置"); return; }
			this.activate(language); this.scrollToElement(language, target); this.capture(language);
			if (this.state.linked) this.synchronize(language); else this.publish();
		}, { capture: true, signal: this.options.signal });
	}
	blockForElement(language: BilingualLanguage, element: Element): BilingualBlock | undefined {
		const pane = this.panes.get(language); if (!pane || !pane.article.contains(element)) return undefined;
		const footnote = element.closest<HTMLElement>("[data-bilingual-anchor]");
		if (footnote?.dataset.bilingualAnchor) return this.options.document.files[language].blocks.find(b => b.id === footnote.dataset.bilingualAnchor);
		let result: BilingualBlock | undefined;
		for (const block of this.options.document.files[language].blocks) {
			const anchor = pane.anchors.get(block.id); if (!anchor) continue;
			if (anchor === element || anchor.contains(element) || anchor.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) result = block;
		}
		return result;
	}
}
const quoteLanguage = (language: BilingualLanguage): string => language === "en" ? "英文来源" : "中文译文";
