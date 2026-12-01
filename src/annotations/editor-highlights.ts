import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet } from "@codemirror/view";
import { editorInfoField } from "obsidian";
import { findSourceAnchorOffset } from "./annotation-service";
import { excerptRevision } from "./excerpt";
import { coloredSpans } from "./color-ranges";
import type { AnnotationColor } from "./colors";
import type { AnnotationRecord } from "./types";

type Mark = { color: AnnotationColor | "personal"; time: string; record: AnnotationRecord };
type Edge = { position: number; mark: Mark; start: boolean };
const setMarks = StateEffect.define<DecorationSet>();
const marks = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update(previous, tr) {
		for (const effect of tr.effects) if (effect.is(setMarks)) return effect.value;
		return tr.docChanged ? Decoration.none : previous;
	},
	provide: field => EditorView.decorations.from(field),
});

/** Saved offsets count UTF-16 units in the original file. CodeMirror counts every line break as one. */
export function editorDecorations(content: string, editorText: string, records: AnnotationRecord[],
	layers: (record: AnnotationRecord) => Mark[]): DecorationSet {
	if (content.replace(/\r\n/g, "\n") !== editorText) return Decoration.none;
	const digest = excerptRevision(content).digest;
	const offset = content.includes("\r\n") ? (pos: number) => pos - (content.slice(0, pos).match(/\r\n/g)?.length || 0) : (pos: number) => pos;
	const edges: Edge[] = [];
	for (const record of records) {
		if (!record.sourceAnchor || record.pdfExcerpt || (record.excerpt && record.excerpt.digest !== digest)) continue;
		const from = findSourceAnchorOffset(content, record.selectedText, record.sourceAnchor);
		if (from === null || !record.selectedText.length) continue;
		for (const mark of layers(record)) {
			const spans = mark.color === "personal" ? [{ start: 0, end: record.selectedText.length }] : coloredSpans(record);
			for (const span of spans) {
				edges.push({ position: offset(from + span.start), mark, start: true },
					{ position: offset(from + span.end), mark, start: false });
			}
		}
	}
	edges.sort((a, b) => a.position - b.position);
	const ranges = [], active = new Set<Mark>();
	let from = 0;
	for (const edge of edges) {
		if (from < edge.position && active.size) {
			const ordered = [...active].sort((a, b) => a.time.localeCompare(b.time));
			const latest = ordered[ordered.length - 1];
			const personal = ordered.filter(mark => mark.color === "personal").pop()?.record;
			ranges.push(Decoration.mark({ class: "rar-editor-mark" + (personal ? " rar-editor-personal" : ""),
				attributes: { ...(personal && { "data-rar-mark-id": personal.id, "data-rar-mark-note": personal.annotationPath }),
					style: "--rar-editor-fill:var(--rar-mark-" + latest.color + ")" } }).range(from, edge.position));
		}
		if (edge.start) active.add(edge.mark); else active.delete(edge.mark);
		from = edge.position;
	}
	return Decoration.set(ranges);
}

/** Compare every saved mark, including the last non-point range in the editor. */
export function sameEditorMarks(previous: DecorationSet, next: DecorationSet): boolean {
	if (previous === next) return true;
	if (previous.size !== next.size) return false;
	const left = previous.iter(), right = next.iter();
	while (left.value && right.value) {
		if (left.from !== right.from || left.to !== right.to || !left.value.eq(right.value)) return false;
		left.next();
		right.next();
	}
	return true;
}

export class EditorAnnotationHighlights {
	private readonly editors = new Set<EditorView>();
	private bySource = new Map<string, AnnotationRecord[]>();
	constructor(private readonly changed: () => void, private readonly open: (record: AnnotationRecord, rect: DOMRect, target: HTMLElement) => void) {}

	readonly extension = [marks, ViewPlugin.define(view => {
		this.editors.add(view);
		this.changed();
		return {
			update: update => {
				const path = update.state.field(editorInfoField, false)?.file?.path;
				if ((update.docChanged && path && this.bySource.has(path)) || path !== update.startState.field(editorInfoField, false)?.file?.path) this.changed();
			},
			destroy: () => { this.editors.delete(view); },
		};
	}), EditorView.domEventHandlers({
		click: (event, view) => {
			const target = (event.target as HTMLElement | null)?.closest<HTMLElement>(".rar-editor-personal");
			if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || !target || !view.state.selection.main.empty) return false;
			const path = view.state.field(editorInfoField, false)?.file?.path;
			const record = path && this.bySource.get(path)?.find(r => r.id === target.dataset.rarMarkId && r.annotationPath === target.dataset.rarMarkNote);
			if (!record) return false;
			this.open(record, target.getBoundingClientRect(), target);
			return true;
		},
	})];

	async refresh(bySource: Map<string, AnnotationRecord[]>, read: (path: string) => Promise<string>,
		layers: (record: AnnotationRecord) => Mark[], current: () => boolean): Promise<void> {
		this.bySource = bySource;
		for (const view of this.editors) {
			const { doc } = view.state, path = view.state.field(editorInfoField, false)?.file?.path;
			const records = path ? bySource.get(path) : undefined;
			let next = Decoration.none;
			if (path && records?.length) {
				try { next = editorDecorations(await read(path), doc.toString(), records, layers); }
				catch { /* An unavailable source cannot confirm a saved mark. */ }
			}
			if (!current()) return;
			if (!this.editors.has(view) || view.state.doc !== doc || view.state.field(editorInfoField, false)?.file?.path !== path) continue;
			const previous = view.state.field(marks, false);
			if (previous && !sameEditorMarks(previous, next)) view.dispatch({ effects: setMarks.of(next) });
		}
	}
}
