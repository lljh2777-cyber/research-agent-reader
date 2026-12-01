import type { AnnotationRecord } from "./types";

/** UTF-16 offsets relative to the saved original quotation. */
export interface ColorSpan { start: number; end: number }

type ColoredQuote = Pick<AnnotationRecord, "selectedText" | "color" | "colorRanges">;

export function coloredSpans(record: ColoredQuote): ColorSpan[] {
	if (!record.color) return [];
	return record.colorRanges ?? [{ start: 0, end: record.selectedText.length }];
}

export function validColorRanges(value: unknown, length: number): value is ColorSpan[] {
	if (!Array.isArray(value) || !value.length || value.length > length) return false;
	let end = 0;
	for (const span of value) {
		if (!span || !Number.isSafeInteger(span.start) || !Number.isSafeInteger(span.end)
			|| span.start < end || span.end <= span.start || span.end > length) return false;
		end = span.end;
	}
	return true;
}

/** An empty result clears the last colored part. Undefined means nothing intersected. */
export function subtractExcerptColor(record: ColoredQuote, start: number, end: number): ColorSpan[] | undefined {
	if (start >= end) return;
	const remaining: ColorSpan[] = [];
	let changed = false;
	for (const span of coloredSpans(record)) {
		if (end <= span.start || start >= span.end) {
			remaining.push(span);
			continue;
		}
		changed = true;
		if (span.start < start) remaining.push({ start: span.start, end: start });
		if (end < span.end) remaining.push({ start: end, end: span.end });
	}
	return changed ? remaining : undefined;
}
