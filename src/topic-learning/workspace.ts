import { randomUUID } from "node:crypto";
import type { ReadingBackend } from "../reading/types";
import { TOPIC_HASH, TOPIC_ID, topicDigest, validatePlanPapers } from "./contracts";
import type { TopicLearningService } from "./service";
import type { TopicHistory, TopicRevision } from "./store";
import type { TopicIntent, TopicModule, TopicPlan, TopicPlanPaper, TopicPlanPreview } from "./types";
import type { TopicMaterials } from "./materials";
import { TopicStudyStore } from "./study-store";
import type { TopicStudy } from "./study";
import { recentFirst, summarizeActivity, summarizeTopic, TopicHomeIndex, type Activity, type HomeIndexStorage, type SearchText, type TopicListItem, type TopicReviewItem } from "./home-index";
export { topicStatus, type TopicListItem, type TopicReviewItem } from "./home-index";

export interface TopicDraft { id: string; base: string; intent: TopicIntent; plan?: TopicPlan; }
export interface PlanPreview { base: string; rows: TopicPlanPreview[]; included: Set<number>; titlesOnly: boolean }
export type TopicFilter = "all" | "draft" | "question" | "revisit";
interface HistoryTarget { route?: string; nodeId?: string; editor?: true }
type LiveDraft = { topicId: string; route: string; nodeId?: string };
export interface TopicUsage { state: "running" | "returned" | "failed" | "cancelled"; provider: string; model: string; input?: number; output?: number; cachedInput?: number; }
const blank = (): TopicDraft => ({ id: "", base: "", intent: { topic: "", goal: "", background: "" } });
const revisionFields = (r: TopicRevision): TopicDraft => ({ id: r.session.id, base: r.digest, intent: r.session.intent, ...(r.session.plan ? { plan: r.session.plan } : {}) });
const fromRevision = (r: TopicRevision): TopicDraft => structuredClone(revisionFields(r));
const safeText = (v: unknown, size: number): string => typeof v === "string" ? v.slice(0, size) : "";
export function restoreTopicDraft(raw: unknown): TopicDraft {
	if (!raw || typeof raw !== "object") return blank();
	const value = raw as TopicDraft, id = TOPIC_ID.test(value.id) ? value.id : "", base = TOPIC_HASH.test(value.base) ? value.base : "";
	const intent = { topic: safeText(value.intent?.topic, 160), goal: safeText(value.intent?.goal, 2000), background: safeText(value.intent?.background, 2000) };
	const modules = Array.isArray(value.plan?.modules) ? value.plan.modules.slice(0, 12).map(m => ({ id: safeText(m?.id, 40), title: safeText(m?.title, 160), question: safeText(m?.question, 500), objective: safeText(m?.objective, 1000), prerequisites: Array.isArray(m?.prerequisites) ? m.prerequisites.slice(0, 11).map(p => safeText(p, 40)) : [] })) : undefined;
	return { id, base, intent, ...(modules ? { plan: { version: 1, modules } } : {}) };
}

/** Owns editable drafts and exact revision receipts; view changes never invoke a model. */
export class TopicWorkspaceController {
	draft = blank();
	history?: TopicHistory;
	current?: TopicRevision;
	private readonly index: TopicHomeIndex;
	private repairingSearch = false;
	private catalog: TopicListItem[] = [];
	private catalogReady = false;
	private refreshing?: Promise<void>;
	loadingTotal = 0;
	get items(): TopicListItem[] { return this.catalog.slice(0, this.limit); }
	get total(): number { return this.catalog.length; }
	get reviewCount(): number {
		return this.catalog.reduce((sum, item) => item.activity.reduce((count, a) => count + a.reviews.length, sum), 0);
	}
	reviewQueue(): TopicReviewItem[] {
		return this.catalog.flatMap(item => item.activity.flatMap(a => a.reviews))
			.sort((a,b) => a.date.localeCompare(b.date) || a.markId.localeCompare(b.markId));
	}
	limit = 40;
	phase: "idle" | "loading" | "saving" | "previewing" | "generating" = "idle";
	preview?: PlanPreview;
	message = "";
	usage?: TopicUsage;
	private closed = false;
	private abort?: AbortController;
	constructor(readonly service: TopicLearningService, private readonly changed: () => void,
		private readonly studies = new TopicStudyStore(service.store.storage), storage?: HomeIndexStorage) {
		this.index = new TopicHomeIndex(storage);
	}
	page(query: string, filter: TopicFilter = "all", draft?: LiveDraft | string) {
		const term = query.trim().toLowerCase();
		const editing = filter === "draft" && this.dirty ? this.draft.id : "";
		const items: (TopicListItem & { match?: HistoryTarget })[] = [];
		const missing = new Set<TopicListItem | Activity>();
		const contains = (value: SearchText, owner: TopicListItem | Activity) => {
			const text = this.index.searchText(value);
			if (text === undefined) missing.add(owner);
			return text?.includes(term);
		};
		let count = 0;
		for (const item of this.catalog) {
			const global = !term || contains(item.search, item);
			const plan = global || contains(item.planSearch, item);
			const local = typeof draft === "object" && draft.topicId === item.id ? draft : undefined;
			let match: HistoryTarget | undefined;
			if (filter === "all" && global) match = {};
			else if (filter === "draft" && local && global) match = { route: local.route, nodeId: local.nodeId };
			else if (filter === "draft" && plan && (item.draft || editing === item.id || draft === item.id)) match = { editor: true };
			else {
				// Paper metadata is shared within its route. A question and a state must belong to one node.
				for (const activity of item.activity) {
					const routeMatch = global || contains(activity.search, activity);
					const node = activity.nodes.find(n => (routeMatch || contains(n.search, activity)) && (filter === "all" || n.state === filter ||
						(filter === "draft" && activity.route === local?.route && n.id === local.nodeId)));
					if (node || (routeMatch && filter === "all")) {
						match = { route: activity.route, nodeId: node?.id };
						break;
					}
				}
				if (!match && filter === "all" && plan) match = { editor: true };
			}
			if (!match) continue;
			count++;
			if (items.length < this.limit) items.push({ ...item, match });
		}
		// The optional search store can be evicted or replaced by another window.
		// Schedule after rendering and only replay the affected revisions or routes.
		if (missing.size && !this.busy && !this.closed && !this.repairingSearch) {
			this.repairingSearch = true;
			queueMicrotask(async () => {
				try { await this.operation("loading", () => this.readList({ missing })); }
				finally { this.repairingSearch = false; }
			});
		}
		return { items, count, pending: missing.size > 0 };
	}
	recordActivity(study: TopicStudy, date: string): void {
		const item = this.catalog.find(row => row.id === study.session.id);
		if (!item || !date) return;
		const previous = item.activity.find(a => a.route === study.routeDigest);
		if (previous && previous.date > date) return;
		item.activity = [summarizeActivity(study, date), ...item.activity.filter(a => a.route !== study.routeDigest)];
		if (item.updatedAt < date) item.updatedAt = date;
		this.catalog.sort(recentFirst);
	}
	get busy(): boolean { return this.phase !== "idle"; }
	get dirty(): boolean { return topicDigest(this.draft) !== topicDigest(this.current ? revisionFields(this.current) : { ...blank(), id: this.draft.id }); }
	get intentDirty(): boolean { return !this.current || topicDigest(this.draft.intent) !== topicDigest(this.current.session.intent); }
	get stale(): boolean { return Boolean(this.draft.id && (!this.current || this.history?.errors.length || this.current.digest !== this.draft.base)); }
	get editable(): boolean { return !this.busy && !this.stale; }
	private notify(): void { if (!this.closed) this.changed(); }
	setDraft(raw: unknown, notify = true): void { if (!this.busy && !this.closed) { this.preview = undefined; this.draft = restoreTopicDraft(raw); if (notify) this.notify(); } }
	private async operation(phase: typeof this.phase, run: () => Promise<void>): Promise<void> {
		if (this.busy || this.closed) return;
		this.phase = phase; this.message = ""; this.notify();
		try { await run(); } catch (error) { this.message = error instanceof Error ? error.message : String(error); }
		finally { this.phase = "idle"; this.loadingTotal = 0; this.notify(); }
	}
	private async readSelected(): Promise<string | undefined> {
		// The editor always needs a full current revision, even with a matching list stamp.
		const selected = this.draft.id ? await this.service.store.readForList(this.draft.id) : undefined;
		if (this.closed) return;
		this.history = selected?.history; this.current = this.history?.current;
		this.preview = undefined;
		return selected?.stamp;
	}
	async ensureCatalog(): Promise<void> {
		if (!this.catalogReady) await this.refresh();
	}
	async refresh(): Promise<void> {
		if (this.refreshing) return this.refreshing;
		const scan = this.operation("loading", async () => {
			const stamp = await this.readSelected();
			await this.readList({ selectedStamp: stamp });
		});
		this.refreshing = scan;
		try { await scan; } finally { this.refreshing = undefined; }
	}
	private async readList({ selectedStamp, savedId, missing }: {
		selectedStamp?: string; savedId?: string; missing?: Set<TopicListItem | Activity>;
	}): Promise<void> {
		if (this.closed) return;
		// After a local edit only this topic needs to be merged into a complete catalog.
		// Explicit refresh, reopening and search repair still discover external edits.
		const local = this.catalogReady && savedId;
		const ids = local ? [local] : await this.service.store.list();
		const items: TopicListItem[] = local ? this.catalog.filter(item => item.id !== local) : [];
		if (this.closed) return;
		const first = !this.catalogReady && !this.catalog.length;
		const cached = new Map((first ? this.index.load() : this.catalog).map(item => [item.id, item]));
		let changed = cached.size !== ids.length;
		// Check recent topics first, but never publish an unchecked row or drop older search hits.
		if (first && cached.size) ids.sort((a,b) => (cached.get(b)?.updatedAt || "").localeCompare(cached.get(a)?.updatedAt || ""));
		const read = async (id: string) => {
			const prior = cached.get(id);
			const next = !missing && id === this.draft.id && this.history ? { history: this.history, stamp: selectedStamp }
				: await this.service.store.readForList(id, prior && missing?.has(prior) ? undefined : prior?.stamp);
			if (this.closed) return;
			const topic = next ? summarizeTopic(id, next.history, next.stamp) : prior!;
			if (next) changed = true;
			const activity: Activity[] = [];
			let updatedAt = topic.savedAt, failed = false;
			try {
				for (const route of await this.studies.list(id)) {
					if (this.closed) return;
					const previous = prior?.activity.find(a => a.route === route);
					try {
						const result = await this.studies.readForList(id, route, previous && missing?.has(previous) ? undefined : previous?.stamp);
						if (result) changed = true;
						const entry = !result ? previous : result.study ? { ...summarizeActivity(result.study, result.date), stamp: result.stamp } : undefined;
						if (!entry) continue;
						if (entry.date > updatedAt) updatedAt = entry.date;
						activity.push(entry);
					} catch { failed = true; }
				}
			} catch { failed = true; }
			if (failed || activity.length !== prior?.activity.length) changed = true;
			activity.sort((a,b) => b.date.localeCompare(a.date));
			items.push({ ...topic, updatedAt, activity,
				...(failed ? { stamp: undefined, status: "问答历史需处理", scope: undefined } : {}) });
		};
		// Four workers let short histories finish while a long route is being verified.
		let cursor = 0, nextPaint = 0;
		const worker = async () => {
			while (!this.closed && cursor < ids.length) {
				await read(ids[cursor++]);
				if (first && !this.closed && items.length >= 4 && items.length < ids.length && Date.now() >= nextPaint) {
					this.catalog = items.slice().sort(recentFirst);
					this.loadingTotal = ids.length;
					this.notify();
					nextPaint = Date.now() + 500;
				}
			}
		};
		await Promise.all(Array.from({ length: Math.min(4, ids.length) }, worker));
		if (this.closed) return;
		this.catalog = items.sort(recentFirst);
		this.catalogReady = true;
		if (changed) this.index.save(this.catalog);
	}
	async select(id: string, discard = false): Promise<void> {
		if (this.busy || this.closed) return;
		if (this.dirty && !discard) { this.message = "请先保存当前修改，或点击“恢复已保存内容”后切换。"; this.notify(); return; }
		await this.operation("loading", async () => {
			const h = id ? await this.service.store.read(id) : undefined;
			if (this.closed) return;
			this.history = h; this.current = h?.current; this.draft = this.current ? fromRevision(this.current) : { ...blank(), id }; this.usage = undefined; this.preview = undefined;
			if (id && !this.current) this.message = "没有可直接编辑的当前版本，请查看历史提示。";
		});
	}
	private requireCurrent(): TopicRevision {
		if (!this.current || this.stale) throw new Error("主题已变化或历史需处理，请重新读取；本地草稿仍保留。");
		return this.current;
	}
	private async accept(revision: TopicRevision): Promise<void> {
		if (this.closed) return;
		this.current = revision; this.draft = fromRevision(revision);
		const stamp = await this.readSelected();
		try { await this.readList({ selectedStamp: stamp, savedId: revision.session.id }); }
		catch { this.message += "；内容已保存，历史列表刷新失败，可稍后重新读取。"; }
	}
	async saveIntent(materials?: TopicMaterials, passage?: import("../learning/entry").TopicPassage): Promise<void> {
		await this.operation("saving", async () => {
			const r = this.draft.id ? await this.service.editIntent(this.draft.id, this.requireCurrent().digest, this.draft.intent) : await this.service.create(this.draft.intent, materials, passage);
			this.message = "目标已保存。"; await this.accept(r);
		});
	}
	async savePlan(): Promise<void> {
		await this.operation("saving", async () => {
			const r = this.requireCurrent();
			if (this.intentDirty) throw new Error("请先保存目标；修改目标后需重新安排路线。");
			if (!this.draft.plan) throw new Error("请先填写路线。");
			const saved = await this.service.editPlan(r.session.id, r.digest, this.draft.plan);
			this.message = "路线已保存，确认前可继续修改。"; await this.accept(saved);
		});
	}
	async confirm(): Promise<void> {
		await this.operation("saving", async () => {
			const r = this.requireCurrent(); if (this.dirty) throw new Error("请先保存修改，再确认路线。");
			const saved = await this.service.confirmPlan(r.session.id, r.digest);
			this.message = "路线已确认，可打开学习开发预览；确认表示接受学习安排，不表示已掌握。"; await this.accept(saved);
		});
	}
	async previewPapers(read: (scope: TopicMaterials, signal: AbortSignal) => Promise<TopicPlanPreview[]>): Promise<void> {
		await this.operation("previewing", async () => {
			const r = this.requireCurrent(), scope = r.session.materials;
			if (this.dirty || r.session.confirmation || scope?.mode !== "selected" || !scope.papers.length) throw new Error("请保存选定文献的目标后再预览。");
			const controller = this.abort = new AbortController();
			this.preview = undefined;
			try {
				const rows = await read(structuredClone(scope), controller.signal);
				controller.signal.throwIfAborted();
				if (rows.length !== scope.papers.length || rows.some((r,i) => r.paper && r.paper.index !== i)) throw new Error("文献预览与已选范围不符");
				const included = new Set(rows.flatMap(row => row.paper ? [row.paper.index] : []));
				this.preview = { base: r.digest, rows, included, titlesOnly: false };
			} finally { this.abort = undefined; }
		});
	}
	approvedPapers(preview: PlanPreview): TopicPlanPaper[] {
		if (preview !== this.preview || preview.base !== this.current?.digest) throw new Error("请重新预览当前路线的文献。");
		return validatePlanPapers(preview.rows.flatMap(({ paper }) => {
			if (!paper || !preview.included.has(paper.index)) return [];
			return [preview.titlesOnly ? { index: paper.index, title: paper.title } : paper];
		}), this.current.session.materials);
	}
	async generate(makeBackend: () => ReadingBackend, preview?: PlanPreview): Promise<void> {
		await this.operation("generating", async () => {
			this.usage = undefined;
			const r = this.requireCurrent();
			if (this.dirty) throw new Error("请先保存或恢复当前修改，再生成路线。");
			if (r.session.confirmation) throw new Error("路线已确认，请先修改并保存路线后再生成。");
			const papers = preview && this.approvedPapers(preview);
			const backend = makeBackend(), controller = new AbortController(); this.abort = controller;
			const usage: TopicUsage = { state: "running", provider: backend.name, model: backend.model }; this.usage = usage; this.notify();
			try {
				const saved = await this.service.plan(r.session.id, r.digest, backend, controller.signal, report => {
					if (controller.signal.aborted || this.closed) return;
					for (const key of ["input", "output", "cachedInput"] as const) if (Number.isFinite(report[key]) && report[key]! >= 0) usage[key] = report[key];
					this.notify();
				}, papers);
				usage.state = "returned"; this.message = controller.signal.aborted ? "取消到达前路线已提交，请查看已保存结果。" : "路线草稿已保存，请检查并调整。"; await this.accept(saved);
			} catch (error) { usage.state = controller.signal.aborted ? "cancelled" : "failed"; throw error; }
			finally { this.abort = undefined; }
		});
	}
	cancel(): void {
		this.message = this.phase === "previewing" ? "已取消文献预览。" : "已请求取消，正在确认保存状态…";
		this.abort?.abort(new Error(this.message)); this.notify();
	}
	async copyRevision(digest: string): Promise<void> {
		if (this.dirty) { this.message = "请先保存或恢复当前修改，再复制历史版本。"; this.notify(); return; }
		await this.operation("saving", async () => { const r = await this.service.copyRevision(this.draft.id, digest); this.message = "已创建独立副本，原历史完整保留；路线需重新确认。"; await this.accept(r); });
	}
	async copyDraft(): Promise<void> {
		await this.operation("saving", async () => {
			const plan = this.draft.plan && structuredClone(this.draft.plan);
			const r = await this.service.create(this.draft.intent);
			await this.accept(r);
			if (plan && !this.closed) this.draft.plan = plan;
			this.message = "已将目标另存为新主题；草稿路线已带入，请检查后保存。";
		});
	}
	addModule(): void {
		if (!this.editable || !this.current || this.intentDirty) return;
		const plan = this.draft.plan ||= { version: 1, modules: [] };
		if (plan.modules.length >= 12) return;
		plan.modules.push({ id: "unit-" + randomUUID().slice(0, 8), title: "", question: "", objective: "", prerequisites: [] }); this.notify();
	}
	removeModule(id: string): void {
		if (!this.editable || !this.draft.plan) return;
		this.draft.plan.modules = this.draft.plan.modules.filter(m => m.id !== id);
		for (const m of this.draft.plan.modules) m.prerequisites = m.prerequisites.filter(p => p !== id);
		this.notify();
	}
	moveModule(id: string, delta: -1 | 1): void {
		if (!this.editable || !this.draft.plan) return;
		const modules: TopicModule[] = [...this.draft.plan.modules], index = modules.findIndex(m => m.id === id), target = index + delta;
		if (index < 0 || target < 0 || target >= modules.length) return;
		[modules[index], modules[target]] = [modules[target], modules[index]];
		const before = new Set<string>();
		for (const m of modules) { if (m.prerequisites.some(p => !before.has(p))) { this.message = "此移动会使先修单元排在后面，请先调整先修关系。"; this.notify(); return; } before.add(m.id); }
		this.draft.plan.modules = modules; this.message = ""; this.notify();
	}
	dispose(): void { this.closed = true; this.abort?.abort(); }
}
