import { loadPdfJs, type App } from "obsidian";
import { readPdfBytes } from "../annotations/native-pdf-excerpt";
import { PDF_EXCERPT_MAX_PAGES, pdfPageText, type PdfPageText } from "../annotations/pdf-excerpt";
import { child, childNodes, localName, parseXml, xmlText, type XmlNode } from "../jats/xml";
import { bytesDigest } from "../papers/identity";
import { markdownSections } from "../retrieval/chunks";

export interface PdfText {
	digest: string;
	pages: string[];
	length: number;
	anchors: Map<number, Pick<PdfPageText, "text" | "hash">>;
}
const caches = new WeakMap<App, Map<string, PdfText>>();
const CACHE_CHARACTERS = 8_000_000;

export async function topicPdfText(app: App, path: string, signal: AbortSignal, onRead?: (size: number, digest: string) => void,
	range: "all" | "first" = "all", anchorPages?: ReadonlySet<number>): Promise<PdfText> {
	const cache = caches.get(app) || new Map<string, PdfText>();
	caches.set(app, cache);
	const bytes = await readPdfBytes(app, path, signal), digest = bytesDigest(bytes);
	onRead?.(bytes.byteLength, digest);
	const cached = cache.get(path);
	if (cached?.digest === digest && (!anchorPages || [...anchorPages].every(n => cached.anchors.has(n)))) {
		cache.delete(path);
		cache.set(path, cached);
		return cached;
	}
	const js = await loadPdfJs();
	signal.throwIfAborted();
	const task = js.getDocument({ data: bytes, isEvalSupported: false });
	const pages: string[] = [];
	const anchors: PdfText["anchors"] = new Map();
	let length = 0;
	try {
		const pdf = await task.promise;
		if (pdf.numPages > PDF_EXCERPT_MAX_PAGES) throw new Error("PDF 页数超过上限");
		const last = range === "first" ? 1 : pdf.numPages;
		for (let page = 1; page <= last; page++) {
			signal.throwIfAborted();
			const pdfPage = await pdf.getPage(page);
			const content = await pdfPage.getTextContent();
			const text = content.items.map((item: { str?: string; hasEOL?: boolean }) => (item.str || "") + (item.hasEOL ? "\n" : " ")).join("");
			pages.push(text);
			length += text.length;
			// Search inserts spaces between items. Native excerpt offsets use the unnormalized text layer.
			if (anchorPages?.has(page)) {
				try {
					const { text, hash } = pdfPageText((await pdfPage.getTextContent({ disableNormalization: true })).items);
					anchors.set(page, { text, hash });
					length += text.length;
				} catch { signal.throwIfAborted(); }
			}
		}
	} finally { await task.destroy(); }
	signal.throwIfAborted();
	const result = { digest, pages, length, anchors };
	// A preview must never seed the full-text cache with just page one.
	if (range === "all" && length <= CACHE_CHARACTERS) {
		cache.set(path, result);
		let total = [...cache.values()].reduce((sum, item) => sum + item.length, 0);
		for (const [key, item] of cache) {
			if (cache.size <= 24 && total <= CACHE_CHARACTERS) break;
			cache.delete(key);
			total -= item.length;
		}
	}
	return result;
}

interface Passage { text: string; at: number; section?: string }
function* split(text: string, at: number, heading: string, xml = false): Generator<Passage> {
	for (let pos = 0; pos < text.length; pos += 1000) {
		const part = text.slice(pos, pos + 1100);
		if (part.trim()) yield { text: part, at: xml ? at : at + pos, ...(heading ? { section: heading.slice(-500) } : {}) };
		if (pos + 1100 >= text.length) break;
	}
}

export function* textPassages(raw: string, markdown: boolean): Generator<Passage> {
	const sections = markdown ? markdownSections(raw) : [{ start: 0, end: raw.length, heading: "" }];
	for (const { start, end, heading } of sections) {
		for (const paragraph of raw.slice(start, end).matchAll(/[^\r\n]+(?:\r?\n(?![ \t]*\r?\n)[^\r\n]+)*/g)) {
			yield* split(paragraph[0], start + paragraph.index!, heading);
		}
	}
}

// XML offsets anchor the original element, even when entities and inline markup change text length.
export function* jatsPassages(raw: string): Generator<Passage> {
	const root = parseXml(new TextEncoder().encode(raw));
	const body = localName(root) === "article" && child(root, "body");
	if (!body) return;
	const bom = Number(raw.startsWith("\uFEFF"));
	function* visit(node: XmlNode, heading: string): Generator<Passage> {
		const section = [heading, xmlText(child(node, "title"))].filter(Boolean).join(" / ");
		for (const part of childNodes(node)) {
			const name = localName(part);
			if (name === "p") yield* split(xmlText(part), part.start + bom, section, true);
			else if (name !== "title") yield* visit(part, section);
		}
	}
	yield* visit(body, "");
}
