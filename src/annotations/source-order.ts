import type { AnnotationRecord } from "./types";

export function countOccurrences(content: string, value: string): number[] {
	const offsets: number[] = [];
	let cursor = 0;
	while (cursor <= content.length - value.length) {
		const index = content.indexOf(value, cursor);
		if (index === -1) break;
		offsets.push(index);
		cursor = index + Math.max(1, value.length);
	}
	return offsets;
}

export function findSourceAnchorOffset(content: string, text: string, anchor: NonNullable<AnnotationRecord["sourceAnchor"]>): number | null {
	const matches = (offset: number): boolean => content.slice(offset, offset + text.length) === text
		&& content.slice(Math.max(0, offset - anchor.prefix.length), offset) === anchor.prefix
		&& content.slice(offset + text.length, offset + text.length + anchor.suffix.length) === anchor.suffix;
	if (anchor.end === anchor.start + text.length && matches(anchor.start)) return anchor.start;
	const offsets = countOccurrences(content, text).filter(matches);
	return offsets.length === 1 ? offsets[0] : null;
}

type LocatedAnnotation = Pick<AnnotationRecord, "id" | "sourceAnchor" | "pdfExcerpt" | "selectedText">;

function sourceOffset(record: LocatedAnnotation, sourceText?: string): number {
	const anchor = record.sourceAnchor;
	if (record.pdfExcerpt || sourceText === undefined) return anchor?.start ?? Infinity;
	if (anchor) return findSourceAnchorOffset(sourceText, record.selectedText, anchor) ?? anchor.start;

	// Older inline notes used a block link in the source and stored no offset.
	const target = "#^" + record.id;
	for (const suffix of ["|", "\\|"]) {
		const end = sourceText.indexOf(target + suffix);
		if (end < 0) continue;
		const start = sourceText.lastIndexOf("[[", end);
		if (start >= 0 && !/[\]\r\n]/.test(sourceText.slice(start + 2, end))) return start;
	}
	const first = sourceText.indexOf(record.selectedText);
	return record.selectedText && first >= 0 && sourceText.indexOf(record.selectedText, first + 1) < 0 ? first : Infinity;
}

/** Sort records from one source; a PDF offset is local to its page. */
export function sourceAnnotationOrder<T extends LocatedAnnotation>(records: readonly T[], sourceText?: string): T[] {
	return records.map(record => ({ record, page: record.pdfExcerpt?.page ?? 0, start: sourceOffset(record, sourceText) }))
		.sort((a, b) => a.page - b.page || a.start - b.start
			|| a.record.selectedText.length - b.record.selectedText.length || a.record.id.localeCompare(b.record.id))
		.map(entry => entry.record);
}
