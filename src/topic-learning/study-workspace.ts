import type { ReadingBackend } from "../reading/types";
import { learningAncestors } from "../learning/graph";
import { TOPIC_HASH, TOPIC_ID } from "./contracts";
import { TOPIC_ASSESSMENT_PROMPT, UNDERSTANDING_LABELS, type TopicNodeSpec, type TopicStudy, type TopicStudyNode, type TopicUnderstanding } from "./study";
import type { TopicGenerateAction, TopicGenerateOptions, TopicGenerationPhase, TopicLiveNodeState, TopicStudyService, TopicRecovery } from "./study-service";
import type { TopicStudyHistory } from "./study-store";

export interface TopicStudyUI { selectedId: string; mainFocusId: string; collapsed: string[]; drafts: Record<string, string>; zoom: number; mapX: number; mapY: number; }
const blankUI = (): TopicStudyUI => ({ selectedId: "", mainFocusId: "", collapsed: [], drafts: {}, zoom: 0.8, mapX: 0, mapY: 0 });
export class TopicStudyController {
	topicId = ""; route = ""; study?: TopicStudy; ui = blankUI();
	routes: { digest: string; title: string; goal: string }[] = [];
	busy = false; generating = false; message = "";
	live?: TopicLiveNodeState;
	recoveries: TopicRecovery[] = [];
	lastActivity = "";
	private abort?: AbortController; private closed = false;
	constructor(readonly service: TopicStudyService, private readonly changed: () => void,
		private readonly liveChanged?: (live: TopicLiveNodeState, phaseChanged: boolean) => void,
		private readonly extras?: { hasDraft(id: string): boolean; keys(): string[]; clear(): void }) {}
	get locked(): boolean { return this.busy && !this.generating; }
	private get activeLive(): TopicLiveNodeState | undefined {
		return this.live && this.live.topicId === this.topicId && this.live.route === this.route ? this.live : undefined;
	}
	private effectiveNodes(): TopicNodeSpec[] {
		const nodes: TopicNodeSpec[] = this.study?.nodes ?? [];
		const live = this.activeLive;
		return live && !nodes.some(n => n.id === live.node.id) ? [...nodes, live.node] : nodes;
	}
	get selected() { return this.study?.nodes.find(n => n.id === this.ui.selectedId); }
	hasDraft(id: string): boolean { return !!this.ui.drafts[id]?.trim() || !!this.extras?.hasDraft(id); }
	get firstDraft(): string | undefined {
		return Object.keys(this.ui.drafts).find(id => this.hasDraft(id)) ?? this.extras?.keys().find(id => this.hasDraft(id));
	}
	get hasDrafts(): boolean { return this.firstDraft !== undefined; }
	state(): Record<string, unknown> { return { topicId: this.topicId, route: this.route, ui: structuredClone(this.ui) }; }
	restore(raw: unknown): void {
		if (this.busy || this.closed) return;
		const value = raw as { topicId?: string; route?: string; ui?: TopicStudyUI } | undefined;
		this.study = undefined; this.routes = []; this.recoveries = []; this.message = ""; this.lastActivity = "";
		this.topicId = value?.topicId && TOPIC_ID.test(value.topicId) ? value.topicId : ""; this.route = value?.route && TOPIC_HASH.test(value.route) ? value.route : "";
		const ui = value?.ui; this.ui = blankUI();
		if (ui && typeof ui === "object") {
			this.ui.selectedId = typeof ui.selectedId === "string" ? ui.selectedId.slice(0, 80) : ""; this.ui.mainFocusId = typeof ui.mainFocusId === "string" ? ui.mainFocusId.slice(0, 80) : "";
			this.ui.collapsed = Array.isArray(ui.collapsed) ? ui.collapsed.filter(id => typeof id === "string").slice(0, 192) : [];
			if (ui.drafts && typeof ui.drafts === "object") for (const [id, text] of Object.entries(ui.drafts).slice(0, 192)) if (/^(main-unit-|n-)[a-z0-9-]+$/.test(id) && typeof text === "string") this.ui.drafts[id] = text.slice(0, 2000);
			for (const key of ["zoom", "mapX", "mapY"] as const) if (typeof ui[key] === "number" && Number.isFinite(ui[key])) this.ui[key] = Math.max(key === "zoom" ? 0.001 : 0, Math.min(key === "zoom" ? 1.5 : 100000, ui[key]));
		}
	}
	private notify(): void { if (!this.closed) this.changed(); }
	async refresh(): Promise<void> {
		if (this.busy || this.closed || !this.topicId) return;
		this.busy = true; this.message = ""; this.notify();
		try {
			if (this.route) await this.reload();
			const routes = [];
			for (const digest of (await this.service.store.list(this.topicId)).slice(0, 128)) {
				if (this.closed) return;
				const h = await this.service.store.read(this.topicId, digest);
				routes.push({ digest, title: h.study?.session.intent.topic || "无法核验的学习记录", goal: h.study?.session.intent.goal || h.errors.join("；") });
			}
			if (!this.closed) this.routes = routes;
		} catch (e) { this.message = String(e); }
		finally { this.busy = false; this.notify(); }
	}
	private async reload(verified?: TopicStudyHistory): Promise<void> {
		const h = verified ?? await this.service.store.read(this.topicId, this.route); if (this.closed) return;
		this.study = h.study;
		this.recoveries = this.service.recoveries?.(this.topicId, this.route, h) ?? [];
		this.lastActivity = h.commits?.slice(-1)[0]?.date ?? "";
		if (h.errors.length) throw new Error(h.errors.join("；")); if (!h.study) throw new Error("学习记录尚未提交，请从已确认路线打开");
		if (h.pending.length) this.message = `${h.pending.length} 次未完成保存已保留，未作为当前结果。`;
		if (!h.study.nodes.some(n => n.id === this.ui.selectedId)) this.ui.selectedId = h.study.graph.mainIds.slice(-1)[0] || "";
		if (!h.study.graph.mainIds.includes(this.ui.mainFocusId)) this.ui.mainFocusId = h.study.graph.mainIds.slice(-1)[0] || "";
		if (this.ui.selectedId) this.reveal(this.ui.selectedId);
	}
	async open(topicId: string, route: string): Promise<void> {
		if (this.busy || this.closed) return;
		if ((this.topicId !== topicId || this.route !== route) && this.hasDrafts) { this.message = "当前记录有未发送的问题，请先发送或清空草稿再切换。"; this.notify(); return; }
		if (this.topicId !== topicId || this.route !== route) this.restore({ topicId, route });
		await this.refresh();
	}
	select(id: string): void {
		if (this.locked) return;
		const node = this.effectiveNodes().find(n => n.id === id);
		if (!node) return;
		this.reveal(id);
		this.ui.selectedId = id;
		if (!node.branchId) this.ui.mainFocusId = id;
		this.notify();
	}
	private mapAncestors(id: string): TopicNodeSpec[] {
		const nodes = this.effectiveNodes();
		if (!id || !nodes.some(n => n.id === id)) return [];
		const path = learningAncestors(nodes, id);
		let start = path.length - 1;
		while (start > 0 && path[start].branchId) start--;
		return path.slice(start, -1);
	}
	private reveal(id: string): void {
		const ancestors = new Set(this.mapAncestors(id).flatMap(n => [n.id, n.branchId]));
		this.ui.collapsed = this.ui.collapsed.filter(key => !ancestors.has(key));
	}
	returnToMain(): void { this.select(this.ui.mainFocusId || this.study?.graph.mainIds.slice(-1)[0] || ""); }
	get collapsibleIds(): string[] {
		const nodes = this.effectiveNodes();
		if (!nodes.length) return [];
		const parents = new Set<string>();
		for (const n of nodes) if (n.parentId && n.branchId) parents.add(n.parentId);
		return nodes.filter(n => parents.has(n.id)).map(n => n.id);
	}
	setAllCollapsed(collapse: boolean): void {
		if (this.locked || !this.study) return;
		if (!collapse) {
			if (!this.ui.collapsed.length) return;
			this.ui.collapsed = [];
			this.notify();
			return;
		}
		const nodes = this.effectiveNodes(), { graph } = this.study;
		const mainCollapsible = this.collapsibleIds.filter(id => !nodes.find(n => n.id === id)?.branchId);
		const targets = mainCollapsible.length ? mainCollapsible : this.collapsibleIds;
		if (!targets.length) return;
		const current = nodes.find(n => n.id === this.ui.selectedId);
		if (current?.branchId) {
			const root = this.mapAncestors(this.ui.selectedId)[0]?.id;
			if (root) {
				this.ui.selectedId = root;
				if (graph.mainIds.includes(root)) this.ui.mainFocusId = root;
			}
		}
		this.ui.collapsed = [...new Set([...this.ui.collapsed, ...targets])];
		this.notify();
	}
	toggle(id: string): void {
		if (this.locked || !this.study) return;
		const nodes = this.effectiveNodes(), { graph } = this.study;
		const branch = graph.branches.find(b => b.id === id || b.nodeIds[0] === id);
		const root = branch?.nodeIds[0] ?? id;
		const remaining = this.ui.collapsed.filter(key => key !== root && key !== branch?.id);
		if (remaining.length !== this.ui.collapsed.length) {
			this.ui.collapsed = remaining;
		} else {
			if (!nodes.some(n => n.parentId === root && n.branchId)) return;
			this.ui.collapsed.push(id);
			if (this.ui.selectedId && this.mapAncestors(this.ui.selectedId).some(n => n.id === root)) {
				this.ui.selectedId = root;
				if (graph.mainIds.includes(root)) this.ui.mainFocusId = root;
			}
		}
		this.notify();
	}
	clearDrafts(): void { if (!this.busy) { this.ui.drafts = {}; this.extras?.clear(); this.notify(); } }
	async mark(state: TopicUnderstanding): Promise<void> {
		if (this.busy || this.closed || !this.study || !this.selected) return;
		const { head } = this.study, id = this.selected.id; this.busy = true; this.message = "正在保存理解标记…"; this.notify();
		try {
			const saved = await this.service.mark(this.topicId, this.route, head, id, state);
			await this.reload(saved);
			this.message = "已保存用户标记「" + UNDERSTANDING_LABELS[state] + "」。请另外核对事实依据。";
		}
		catch (e) { this.message = String(e); try { await this.reload(); } catch { /* Preserve the marking error. */ } }
		finally { this.busy = false; this.notify(); }
	}
	async generate(action: TopicGenerateAction, makeBackend: () => ReadingBackend, scopeOrOptions?: import('./materials').TopicMaterials | TopicGenerateOptions): Promise<TopicStudyNode | undefined> {
		if (this.busy || this.closed || !this.study) return;
		const head = this.study.head, parentDraft = action.kind === "ask" ? this.ui.drafts[action.parentId] : undefined;
		const opts: TopicGenerateOptions = scopeOrOptions && "mode" in scopeOrOptions ? { scope: scopeOrOptions } : (scopeOrOptions || {});
		const controller = new AbortController(); this.abort = controller; this.busy = this.generating = true; this.live = undefined; this.message = "正在生成当前讲解，可取消…"; this.notify();
		let liveNodeId = "", lastPhase: TopicGenerationPhase | "" = "";
		try {
			const saved = await this.service.generate(this.topicId, this.route, head, action, makeBackend, controller.signal, {
				...opts,
				onProgress: live => {
					if (this.closed) return;
					const phaseChanged = live.phase !== lastPhase;
					lastPhase = live.phase;
					this.live = live;
					if (!liveNodeId) {
						liveNodeId = live.node.id;
						this.reveal(liveNodeId);
						this.ui.selectedId = live.node.id;
						if (!live.node.branchId) this.ui.mainFocusId = live.node.id;
					}
					if (this.liveChanged) this.liveChanged(live, phaseChanged);
					else if (phaseChanged) this.notify();
				},
			});
			this.live = undefined;
			await this.reload(saved);
			if (this.closed) return;
			const node = this.study?.nodes.find(n => n.id === liveNodeId);
			if (node) {
				if (action.kind === "ask" && node.status === "done" && parentDraft?.trim() === node.question && this.ui.drafts[action.parentId] === parentDraft) delete this.ui.drafts[action.parentId];
				if (action.kind === "retry" && node.status === "done" && node.parentId && !node.question.startsWith(TOPIC_ASSESSMENT_PROMPT + "\n") && this.ui.drafts[node.parentId]?.trim() === node.question) delete this.ui.drafts[node.parentId];
				this.message = node.status === "done" ? "讲解已保存，生成不表示已经掌握。" : node.attempts.slice(-1)[0]?.result?.error || "讲解未完成，可显式重试。";
			}
			return node;
		} catch (e) { this.live = undefined; this.message = String(e); try { await this.reload(); } catch { /* Keep the original actionable failure. */ } }
		finally { this.live = undefined; this.abort = undefined; this.busy = this.generating = false; this.notify(); }
	}
	async saveUnpublished(requestId: string): Promise<void> {
		if (this.busy || this.closed || !this.study) return;
		const item = this.recoveries.find(r => r.requestId === requestId && r.canSave);
		if (!item) return;
		const head = this.study.head;
		this.busy = true; this.message = "正在核对原请求并保存回答…"; this.notify();
		try {
			await this.reload(await this.service.saveUnpublished(this.topicId, this.route, head, requestId));
			this.message = "回答已补交，未再次请求模型。";
			this.ui.selectedId = item.nodeId; this.reveal(item.nodeId);
		} catch (error) {
			try { await this.reload(); } catch { /* Retain the recovery and its error. */ }
			this.message = String(error);
		} finally { this.busy = false; this.notify(); }
	}
	cancel(): void { this.abort?.abort(); }
	dispose(): void { this.closed = true; this.abort?.abort(); }
}
