import { readAnnotationRecords } from "../annotations/annotation-service";
import { listedExcerpt } from "../annotations/excerpt";
import type { AnnotationRecord } from "../annotations/types";
import { isLearningRecord } from "../learning/record-source";
import { contentHash } from "../retrieval/chunks";
import { textPassages, type PdfText } from "./material-text";
import type { TopicCitation, TopicScan } from "./materials";

export interface PendingAnnotation {
	group: string;
	ref: Pick<TopicCitation, "source" | "title" | "digest" | "at" | "section">;
	manualText: string;
	excerpt?: Pick<AnnotationRecord, "selectedText" | "sourceAnchor" | "excerpt" | "pdfExcerpt">;
}
export interface AnnotationSource {
	digest?: string;
	markdown?: string;
	pdf?: PdfText;
	bytes?: number;
}

/** Group by original so a single read verifies all anchors, including Clipper's vault mirror. */
export function collectAnnotations(pending: Map<string, PendingAnnotation[]>, path: string, raw: string,
	owners: Map<string, string>, mirrors: Map<string, string>, selected: boolean) {
	const digest = contentHash(raw);
	for (const r of readAnnotationRecords(raw, path).records) {
		const source = mirrors.get(r.sourcePath) || r.sourcePath, owner = owners.get(source);
		if ((selected && !owner) || isLearningRecord(source)) continue;
		const at = raw.indexOf("<!-- agent-dashboard:annotation-start " + r.id + " -->");
		if (at < 0) continue;
		const ref = { source: path, title: (r.section || r.sourcePath).slice(0, 500), digest, at, ...(r.section ? { section: r.section.slice(-500) } : {}) };
		const listed = listedExcerpt(r) || (r.excerptListed !== false && (r.excerptListed || r.excerptMarkedAt || r.id.startsWith("ann-excerpt-")));
		if (!listed && !r.manualText) continue;
		const rows = pending.get(source) || [];
		const { selectedText, sourceAnchor, excerpt, pdfExcerpt } = r;
		rows.push({ group: owner || path, ref, manualText: r.manualText,
			...(listed ? { excerpt: { selectedText, sourceAnchor, excerpt, pdfExcerpt } } : {}) });
		pending.set(source, rows);
	}
}

function checkExcerpt(r: NonNullable<PendingAnnotation["excerpt"]>, current: AnnotationSource): "matched" | "changed" | "unverified" {
	const { sourceAnchor: anchor, selectedText, excerpt, pdfExcerpt: pdf } = r;
	// The annotation reader already validates the receipt's internal context and anchor bounds.
	const receipt = pdf ?? excerpt;
	if (!anchor || !current.digest || !receipt) return "unverified";
	if (receipt.digest !== current.digest) return "changed";
	let text = current.markdown;
	if (pdf) {
		const page = current.pdf?.anchors.get(pdf.page);
		if (!page) return "unverified";
		if (pdf.byteLength !== current.bytes || pdf.pageCount !== current.pdf?.pages.length ||
			pdf.pageTextHash !== page.hash || pdf.pageTextLength !== page.text.length) return "unverified";
		text = page.text;
	}
	if (text === undefined) return "unverified";
	if (excerpt && excerpt.length !== text.length) return "unverified";
	return text.slice(anchor.start, anchor.end) === selectedText ? "matched" : "unverified";
}

export function offerAnnotations(rows: PendingAnnotation[], current: AnnotationSource, stats: TopicScan,
	offer: (group: string, row: TopicCitation) => void) {
	for (const { ref, group, excerpt, manualText } of rows) {
		if (excerpt) {
			const state = checkExcerpt(excerpt, current);
			if (state === "matched") offer(group, { ...ref, kind: "原句摘录", text: excerpt.selectedText.slice(0, 1200) });
			else (stats.excludedExcerpts ??= { changed: 0, unverified: 0 })[state]++;
		}
		for (const { text } of textPassages(manualText, false)) offer(group, { ...ref, kind: "个人批注", text });
	}
}
