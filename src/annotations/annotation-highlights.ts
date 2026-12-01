import { Component, type App } from "obsidian";
import { hasPersonalAnnotation, type AnnotationColor } from "./colors";
import { coloredSpans, type ColorSpan } from "./color-ranges";
import { isAnnotationFile } from "../runtime/library-directories";
import { articleAnnotationPath, onExternalAnnotationChange, readAnnotationDocument } from "./document-store";
import { isClipperPath } from "../library/clipper";
import { excerptRevision } from "./excerpt";
import { pdfHighlightRanges } from "./native-pdf-excerpt";
import { readAnnotationRecords } from "./annotation-service";
import { renderedAnnotationRanges } from "./rendered-source-range";
import { EditorAnnotationHighlights } from "./editor-highlights";
import type { AnnotationRecord } from "./types";

const SOURCE = "[data-agent-annotation-source]";
const SURFACE = SOURCE + ", .textLayer";
type Layer = { color: AnnotationColor | "personal"; time: string; record: AnnotationRecord; ranges: Range[] };
export function markLayers(record: AnnotationRecord, ranges: Range[], excerptRanges = ranges): Layer[] {
	const layers: Layer[] = [];
	if (record.color) layers.push({ color: record.color, time: record.excerptMarkedAt || record.createdAt, record, ranges: excerptRanges });
	if (hasPersonalAnnotation(record)) {
		layers.push({ color: "personal", time: record.annotationMarkedAt || record.updatedAt, record, ranges });
	}
	return layers;
}
type PaintWindow = Window & { CSS?: { highlights?: Map<string, unknown> }; Highlight?: new (...ranges: Range[]) => { priority: number }; MutationObserver: typeof MutationObserver };

/** Paint order is chronological; only a personal note can handle a click on the text. */
export function personalMarkAt(layers: Layer[], surface: Element, x: number, y: number): { record: AnnotationRecord; rect: DOMRect } | undefined {
	for (let i = layers.length - 1; i >= 0; i--) {
		const layer = layers[i];
		if (layer.color !== "personal") continue;
		for (const range of layer.ranges) {
			if (!surface.contains(range.startContainer)) continue;
			for (const rect of range.getClientRects()) {
				if (rect.left <= x && rect.right >= x && rect.top <= y && rect.bottom >= y) return { record: layer.record, rect };
			}
		}
	}
}

/** Return a proven range only. Duplicate rendered targets and stale sources stay unpainted. */
export function annotationHighlightRanges(roots: HTMLElement[], content: string, record: AnnotationRecord, spans?: readonly ColorSpan[]): Range[] {
	const ranges: Range[] = [];
	if (!markLayers(record, []).length || record.pdfExcerpt) return ranges;
	if (!record.sourceAnchor) {
		if (spans) return ranges;
		// Existing inline annotations keep their original source link; color is only a view decoration.
		for (const root of roots) for (const link of root.querySelectorAll<HTMLAnchorElement>("a.internal-link[data-href]")) {
			if (link.closest(SOURCE) !== root) continue;
			if (link.dataset.href !== record.annotationPath.replace(/\.md$/i, "") + "#^" + record.id) continue;
			const range = root.ownerDocument.createRange(); range.selectNodeContents(link); ranges.push(range);
		}
		return ranges;
	}
	return renderedAnnotationRanges(roots, content, record, spans);
}

/** CSS ranges leave Markdown, links, text nodes, selection and scroll geometry unchanged. */
export class AnnotationHighlights extends Component {
	private readonly documents = new Map<Document, MutationObserver>();
	private readonly paints = new Map<Document, { names: string[]; style: HTMLStyleElement; bands: HTMLElement; layers: Layer[] }>();
	private readonly cache = new Map<string, AnnotationRecord[]>();
	private timer?: ReturnType<typeof setTimeout>;
	private version = 0;
	private stopped = false;
	readonly editor = new EditorAnnotationHighlights(() => this.schedule(), (record, rect, origin) => this.open(record, rect, origin));
	constructor(private readonly app: App, private readonly sourceText: (path: string) => Promise<string>,
		private readonly open: (record: AnnotationRecord, rect: DOMRect, origin: HTMLElement) => void) { super(); }
	onload(): void {
		this.observe(document);
		const changed = (file: { path: string }) => {
			if (!/\.(md|pdf)$/i.test(file.path)) return;
			this.cache.delete(file.path);
			this.schedule(true);
		};
		this.registerEvent(this.app.vault.on("modify", changed));
		this.register(onExternalAnnotationChange(this.app, path => changed({ path })));
		this.registerEvent(this.app.vault.on("create", changed));
		this.registerEvent(this.app.vault.on("delete", changed));
		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => { this.cache.delete(oldPath); changed(file); this.schedule(); }));
		this.registerEvent(this.app.workspace.on("layout-change", () => this.schedule()));
		this.registerEvent(this.app.workspace.on("file-open", () => this.schedule()));
	}
	observe(doc: Document): void {
		if (this.stopped || this.documents.has(doc) || !doc.body) return;
		const win = doc.defaultView as PaintWindow | null;
		if (!win?.CSS?.highlights || !win.Highlight) return;
		const style = doc.createElement("style");
		doc.head.appendChild(style);
		const bands = doc.body.createDiv({ cls: "rar-annotation-bands", attr: { "aria-hidden": "true" } });
		this.paints.set(doc, { names: [], style, bands, layers: [] });
		let frame = 0;
		const redraw = () => {
			if (!frame) frame = win.requestAnimationFrame(() => { frame = 0; this.drawBands(doc); });
		};
		this.registerDomEvent(doc, "scroll", redraw, { capture: true, passive: true });
		this.registerDomEvent(win, "resize", redraw);
		const size = new ResizeObserver(redraw);
		size.observe(doc.body);
		this.register(() => { size.disconnect(); win.cancelAnimationFrame(frame); });
		this.registerDomEvent(doc, "click", event => {
			const target = event.target as HTMLElement | null;
			const surface = target?.closest?.(SURFACE);
			if (!target || !surface || event.button || event.ctrlKey || event.metaKey || event.shiftKey || target.closest("a, button") || !doc.getSelection()?.isCollapsed) return;
			const match = personalMarkAt(this.paints.get(doc)?.layers || [], surface, event.clientX, event.clientY);
			if (match) {
				event.preventDefault();
				this.open(match.record, match.rect, target);
			}
		});
		const observer = new win.MutationObserver(mutations => {
			if (mutations.some(m => m.type === "attributes" || [...m.addedNodes, ...m.removedNodes].some(n => n.nodeType === 1 && ((n as Element).matches(SURFACE) || (n as Element).querySelector(SURFACE))) || (m.target.nodeType === 1 && (m.target as Element).closest(SURFACE)))) this.schedule(mutations.some(m => m.type === "attributes" || m.type === "characterData"));
		});
		observer.observe(doc.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-agent-annotation-source"] });
		this.documents.set(doc, observer); this.schedule();
	}
	/** CSS Highlights paint the text. Two external strips add height without changing line layout. */
	private drawBands(doc: Document): void {
		const paints = this.paints.get(doc);
		if (!paints) return;
		const fragment = doc.createDocumentFragment();
		for (const layer of paints.layers) if (layer.color === "personal") for (const range of layer.ranges) {
			const origin = range.startContainer.parentElement;
			const pane = origin?.closest(".view-content");
			if (!pane?.getClientRects().length || origin!.closest(".rar-annotation-covered")) continue;
			const bounds = (origin!.closest(".agent-bilingual-scroll, .agent-dashboard-mineru-markdown-scroll, .pdfViewer, .markdown-preview-view") || pane).getBoundingClientRect();
			for (const r of range.getClientRects()) {
				const left = Math.max(r.left, bounds.left), right = Math.min(r.right, bounds.right);
				if (right <= left || r.bottom < bounds.top || r.top > bounds.bottom) continue;
				const hit = doc.elementFromPoint((left + right) / 2, (r.top + r.bottom) / 2);
				if (!hit || !pane.contains(hit)) continue;
				for (const top of [r.top - 2, r.bottom]) {
					if (top < bounds.top || top + 2 > bounds.bottom) continue;
					const strip = doc.createElement("i");
					strip.style.cssText = "left:" + left + "px;top:" + top + "px;width:" + (right-left) + "px";
					fragment.appendChild(strip);
				}
			}
		}
		paints.bands.replaceChildren(fragment);
	}
	private clear(doc: Document): void {
		const api = (doc.defaultView as PaintWindow | null)?.CSS?.highlights;
		const paints = this.paints.get(doc);
		if (!paints) return;
		for (const name of paints.names) api?.delete(name);
		paints.names = []; paints.layers = []; paints.style.textContent = ""; paints.bands.empty();
	}
	private schedule(clear = false): void {
		if (this.stopped) return;
		this.version++;
		if (clear) for (const doc of this.documents.keys()) this.clear(doc);
		if (this.timer) clearTimeout(this.timer);
		this.timer = setTimeout(() => { this.timer = undefined; void this.refresh().catch(error => console.warn("Annotation colors could not be refreshed", error)); }, 120);
	}
	async refresh(): Promise<void> {
		if (this.stopped) return;
		const version = this.version;
		const existing = new Set(this.app.vault.getMarkdownFiles().filter(file => isAnnotationFile(this.app, file.path)).map(file => file.path));
		// Only open external papers need paint. Avoid scanning the Clipper library on a DOM refresh.
		const visible = new Set<string>();
		for (const doc of this.documents.keys()) for (const root of doc.querySelectorAll<HTMLElement>(SOURCE)) {
			const source = root.dataset.agentAnnotationSource;
			if (source && isClipperPath(source)) visible.add(source);
		}
		for (const source of visible) {
			try { existing.add(await articleAnnotationPath(this.app, source)); } catch { /* Original moved. */ }
		}
		if (this.stopped || version !== this.version) return;
		for (const key of this.cache.keys()) if (!existing.has(key)) this.cache.delete(key);
		for (const path of existing) if (!this.cache.has(path)) {
			let records: AnnotationRecord[] = [];
			try { records = readAnnotationRecords(await readAnnotationDocument(this.app, path) ?? "", path).records.filter(r => markLayers(r, []).length); }
			catch { /* A damaged/unreadable annotation file must not suppress other marks. */ }
			if (this.stopped || version !== this.version) return;
			this.cache.set(path, records);
		}
		const bySource = new Map<string, AnnotationRecord[]>();
		for (const records of this.cache.values()) for (const record of records) bySource.set(record.sourcePath, [...(bySource.get(record.sourcePath) || []), record]);
		const texts = new Map<string, string>(), digests = new Map<string,string>();
		await this.editor.refresh(bySource, this.sourceText, record => markLayers(record, []), () => !this.stopped && version === this.version);
		if (this.stopped || version !== this.version) return;
		for (const [doc, observer] of this.documents) {
			const win = doc.defaultView as PaintWindow | null;
			if (!win || win.closed) { observer.disconnect(); this.paints.get(doc)?.style.remove(); this.paints.get(doc)?.bands.remove(); this.paints.delete(doc); this.documents.delete(doc); continue; }
			const roots = [...doc.querySelectorAll<HTMLElement>(SOURCE)].filter(el => el.isConnected && !el.closest(".markdown-embed"));
			const pdfLayers = [...doc.querySelectorAll<HTMLElement>(".textLayer")];
			const layers: Layer[] = [];
			for (const [path, records] of bySource) {
				const targets = roots.filter(el => el.dataset.agentAnnotationSource === path);
				if (!targets.length && !(pdfLayers.length && path.toLowerCase().endsWith(".pdf"))) continue;
				if (targets.length && !texts.has(path)) {
					try { const text = await this.sourceText(path); texts.set(path, text); digests.set(path, excerptRevision(text).digest); } catch { continue; }
				}
				for (const record of records) {
					if (record.excerpt && record.excerpt.digest !== digests.get(path)) continue;
					const resolve = (spans?: readonly ColorSpan[]) => record.pdfExcerpt
						? pdfHighlightRanges(this.app, pdfLayers, record, spans)
						: annotationHighlightRanges(targets, texts.get(path)!, record, spans);
					try {
						const partialColor = record.color && record.colorRanges;
						const whole = !partialColor || hasPersonalAnnotation(record) ? await resolve() : [];
						const colored = partialColor ? await resolve(coloredSpans(record)) : whole;
						layers.push(...markLayers(record, whole, colored).filter(layer => layer.ranges.length));
					} catch { continue; }
				}
			}
			if (this.stopped || version !== this.version) return;
			this.clear(doc);
			const paints = this.paints.get(doc)!;
			paints.layers = layers.sort((a,b) => a.time.localeCompare(b.time));
			const rules: string[] = [];
			for (const [i, layer] of paints.layers.entries()) {
				const key = "rar-reading-mark-" + i;
				paints.names.push(key);
				const ink = "var(--rar-mark-" + layer.color + ")";
				const fill = layer.record.pdfExcerpt
					? "color-mix(in srgb," + ink + " var(--rar-pdf-mark-strength,100%),white)"
					: "color-mix(in srgb," + ink + " 45%,var(--background-primary))";
				// Highlight decorations scale with the font and paint behind its glyphs. A personal
				// layer also paints this stripe so its priority can cover an older excerpt stripe.
				const background = layer.color === "personal" ? "background-color:" + fill + ";" : "";
				rules.push(`::highlight(${key}){${background}text-decoration:underline solid ${fill} calc(var(--rar-excerpt-band-height) * 1.1);text-underline-offset:calc(var(--rar-excerpt-band-height) * -1.15);text-decoration-skip-ink:none;}`);
				const highlight = new win.Highlight!(...layer.ranges);
				highlight.priority = i;
				win.CSS!.highlights!.set(key, highlight);
			}
			paints.style.textContent = rules.join("\n");
			this.drawBands(doc);
		}
	}
	onunload(): void {
		this.stopped = true; this.version++;
		if (this.timer) clearTimeout(this.timer);
		for (const [doc, observer] of this.documents) { observer.disconnect(); this.clear(doc); }
		for (const paints of this.paints.values()) { paints.style.remove(); paints.bands.remove(); }
		this.paints.clear(); this.documents.clear(); this.cache.clear();
	}
}
