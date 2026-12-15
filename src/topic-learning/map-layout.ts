import type { LearningGraph } from "../learning/graph";
import type { TopicNodeSpec } from "./study";

export const TOPIC_MAP = { width: 252, height: 126, gapX: 64, gapY: 24, inset: 32 };
type MapNode = Pick<TopicNodeSpec, "id" | "parentId">;
interface MapOptions {
	collapsed?: readonly string[];
	expanded?: { nodeId: string; width: number; height: number };
}
export interface TopicMapNodeLayout {
	id: string;
	x: number; y: number; width: number; height: number; depth: number;
	childCount: number; hasChildren: boolean; hiddenCount: number;
}
export interface TopicMapEdge {
	from: string; to: string; vertical: boolean;
	fromX: number; fromY: number; toX: number; toY: number;
}
export interface TopicMapLayout {
	nodes: TopicMapNodeLayout[]; edges: TopicMapEdge[]; width: number; height: number;
}

/** Main units share a history chain, but each owns a separate tree on the map. */
export function layoutTopicMap(nodes: readonly MapNode[], graph: LearningGraph, options: MapOptions = {}): TopicMapLayout {
	const { gapX, gapY, inset } = TOPIC_MAP;
	const roots = graph.mainIds.length ? graph.mainIds : nodes.filter(n => !n.parentId).map(n => n.id);
	const main = new Set(roots), children = new Map<string, string[]>();
	for (const { id, parentId } of nodes) {
		if (!parentId || main.has(id)) continue;
		if (!children.has(parentId)) children.set(parentId, []);
		children.get(parentId)!.push(id);
	}
	const collapsed = new Set(options.collapsed ?? graph.collapsed);
	for (const branch of graph.branches) {
		if (collapsed.has(branch.id) && branch.nodeIds.length) collapsed.add(branch.nodeIds[0]);
	}

	// Measure even hidden branches so nested folds never undercount descendants.
	const sizes = new Map<string, { point: TopicMapNodeLayout; count: number; band: number; stack: number }>();
	function measure(id: string, depth: number) {
		const ids = children.get(id) ?? [];
		let count = 1, stack = 0;
		for (const child of ids) {
			measure(child, depth + 1);
			const size = sizes.get(child)!;
			count += size.count;
			stack += (stack ? gapY : 0) + size.band;
		}
		const { width, height } = options.expanded?.nodeId === id ? options.expanded : TOPIC_MAP;
		const hiddenCount = collapsed.has(id) ? count - 1 : 0;
		const point = { id, depth, x: 0, y: 0, width, height, childCount: ids.length, hasChildren: !!ids.length, hiddenCount };
		sizes.set(id, { point, count, stack, band: hiddenCount ? height : Math.max(height, stack) });
	}
	const result: TopicMapLayout = { nodes: [], edges: [], width: 0, height: 0 };
	function place(id: string, x: number, top: number, parent?: TopicMapNodeLayout) {
		const { point, band, stack } = sizes.get(id)!;
		point.x = x;
		point.y = top + (band - point.height) / 2;
		result.nodes.push(point);
		result.width = Math.max(result.width, x + point.width + inset);
		if (parent) {
			const vertical = point.depth === 0;
			const spine = x + Math.min(parent.width, point.width) / 2;
			result.edges.push({
				from: parent.id, to: id, vertical,
				fromX: vertical ? spine : parent.x + parent.width,
				fromY: parent.y + parent.height * (vertical ? 1 : 0.5),
				toX: vertical ? spine : x,
				toY: vertical ? point.y : point.y + point.height / 2,
			});
		}
		if (point.hiddenCount) return;
		let cursor = top + (band - stack) / 2;
		for (const child of children.get(id) ?? []) {
			place(child, x + point.width + gapX, cursor, point);
			cursor += sizes.get(child)!.band + gapY;
		}
	}
	let top = inset, previous: TopicMapNodeLayout | undefined;
	for (const id of roots) {
		measure(id, 0);
		place(id, inset, top, previous);
		const { point, band } = sizes.get(id)!;
		previous = point;
		result.height = top + band + inset;
		top += band + gapY;
	}
	return result;
}

export function topicMapNeighbor(layout: TopicMapLayout, nodes: readonly MapNode[], currentId: string,
	direction: "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown"): string | null {
	const current = layout.nodes.find(n => n.id === currentId);
	if (!current) return null;
	if (direction === "ArrowLeft") {
		const parent = nodes.find(n => n.id === currentId)?.parentId;
		return layout.nodes.find(n => n.id === parent && n.depth === current.depth - 1)?.id ?? null;
	}
	if (direction === "ArrowRight") return layout.edges.find(e => !e.vertical && e.from === currentId)?.to ?? null;
	// Placement traverses siblings and unit bands from top to bottom at every depth.
	const column = layout.nodes.filter(n => n.depth === current.depth);
	return column[column.indexOf(current) + (direction === "ArrowUp" ? -1 : 1)]?.id ?? null;
}
