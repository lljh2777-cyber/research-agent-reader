import { randomUUID } from "node:crypto";
import type { ReadingBackend } from "../reading/types";
import { TOPIC_HASH, TOPIC_ID, topicDigest, validatePlanPapers } from "./contracts";
import type { TopicLearningService } from "./service";
import type { TopicHistory, TopicRevision } from "./store";
import type { TopicIntent, TopicModule, TopicPlan, TopicPlanPaper, TopicPlanPreview } from "./types";
import type { TopicMaterials } from "./materials";
import { TopicStudyStore } from "./study-store";
import { assessmentQuestion, isAssessment, isFeedback, type TopicStudy } from "./study";

export interface TopicDraft { id: string; base: string; intent: TopicIntent; plan?: TopicPlan; }
export interface PlanPreview { base: string; rows: TopicPlanPreview[]; included: Set<number>; titlesOnly: boolean }
export type TopicFilter = "all" | "draft" | "question" | "revisit";
export interface TopicReviewItem {
	topicId: string; route: string; nodeId: string; markId: string;
	topic: string; question: string; parentQuestion?: string; state: "question" | "revisit"; date: string;
	interaction?: "assessment" | "feedback";
}
interface Activity { route: string; date: string; stamp?: string; search: string; draft: boolean; question: boolean; revisit: boolean; reviews: TopicReviewItem[] }
export interface TopicListItem {
	id: string; title: string; goal: string; updatedAt: string; status: string; scope?: TopicMaterials["mode"];
	search: string; draft: boolean; activity: Activity[];
}
function summarize(study: TopicStudy, date: string): Activity {
	const terms = new Set<string>();
	const reviews: TopicReviewItem[] = [];
	const questions = new Map<string, string>();
	const nodes = new Map(study.nodes.map(node => [node.id, node]));
	for (const node of study.nodes) {
		terms.add(node.question); terms.add(node.title);
		const parent = node.parentId ? nodes.get(node.parentId) : undefined;
		const quiz = isAssessment(node) ? node : isFeedback(node, parent) ? parent : undefined;
		const question = quiz ? assessmentQuestion(quiz) : node.question.split("\n\n参考选段", 1)[0].trim();
		questions.set(node.id, question);
		if (quiz) terms.add(question);
		const mark = node.understanding;
		if (node.status === "done" && mark && (mark.state === "question" || mark.state === "revisit")) {
			reviews.push({ topicId: study.session.id, topic: study.session.intent.topic, route: study.routeDigest,
				nodeId: node.id, markId: mark.commitId, question,
				interaction: quiz ? node === quiz ? "assessment" : "feedback" : undefined,
				parentQuestion: !quiz && node.branchId && node.parentId ? questions.get(node.parentId) : undefined, date: mark.date, state: mark.state });
		}
		for (const { evidence } of node.attempts) {
			if (evidence?.materials.mode === "selected") for (const id of evidence.materials.papers) terms.add(id);
			for (const row of evidence?.coverage || []) terms.add(row.title);
			for (const citation of evidence?.citations || []) { terms.add(citation.title); terms.add(citation.source); }
		}
	}
	return { route: study.routeDigest, date, search: [...terms].join("\n").toLowerCase(),
		draft: study.nodes.some(n => n.status !== "done" && !!n.attempts.slice(-1)[0]?.result?.response),
		question: reviews.some(r => r.state === "question"), revisit: reviews.some(r => r.state === "revisit"), reviews };
}
const recentFirst = (a: TopicListItem, b: TopicListItem) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
export interface TopicUsage { state: "running" | "returned" | "failed" | "cancelled"; provider: string; model: string; input?: number; output?: number; cachedInput?: number; }
const blank = (): TopicDraft => ({ id: "", base: "", intent: { topic: "", goal: "", background: "" } });
const fromRevision = (r: TopicRevision): TopicDraft => ({ id: r.session.id, base: r.digest, intent: structuredClone(r.session.intent), ...(r.session.plan ? { plan: structuredClone(r.session.plan) } : {}) });
const safeText = (v: unknown, size: number): string => typeof v === "string" ? v.slice(0, size) : "";
export function restoreTopicDraft(raw: unknown): TopicDraft {
	if (!raw || typeof raw !== "object") return blank();
	const value = raw as TopicDraft, id = TOPIC_ID.test(value.id) ? value.id : "", base = TOPIC_HASH.test(value.base) ? value.base : "";
	const intent = { topic: safeText(value.intent?.topic, 160), goal: safeText(value.intent?.goal, 2000), background: safeText(value.intent?.background, 2000) };
	const modules = Array.isArray(value.plan?.modules) ? value.plan.modules.slice(0, 12).map(m => ({ id: safeText(m?.id, 40), title: safeText(m?.title, 160), question: safeText(m?.question, 500), objective: safeText(m?.objective, 1000), prerequisites: Array.isArray(m?.prerequisites) ? m.prerequisites.slice(0, 11).map(p => safeText(p, 40)) : [] })) : undefined;
	return { id, base, intent, ...(modules ? { plan: { version: 1, modules } } : {}) };
}
export const topicStatus = (history: TopicHistory): string => history.errors.length ? "历史需处理" : history.current?.session.confirmation ? "路线已确认" : history.current?.session.plan ? "路线待确认" : history.current ? "仅有目标" : "尚无已提交版本";

/** Owns editable drafts and exact revision receipts; view changes never invoke a model. */
export class TopicWorkspaceController {
	draft = blank();
	history?: TopicHistory;
	current?: TopicRevision;
	private catalog: TopicListItem[] = [];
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
		private readonly studies = new TopicStudyStore(service.store.storage)) {}
	page(query: string, filter: TopicFilter = "all", draftTopic = "") {
		const term = query.trim().toLowerCase();
		const editing = filter === "draft" && this.dirty ? this.draft.id : "";
		const matches = this.catalog.filter(item => {
			const text = !term || item.search.includes(term) || item.activity.some(a => a.search.includes(term));
			if (!text || filter === "all") return text;
			if (filter === "draft" && (item.draft || draftTopic === item.id || editing === item.id)) return true;
			return item.activity.some(a => a[filter]);
		});
		return { items: matches.slice(0, this.limit), count: matches.length };
	}
	recordActivity(study: TopicStudy, date: string): void {
		const item = this.catalog.find(row => row.id === study.session.id);
		if (!item || !date) return;
		const previous = item.activity.find(a => a.route === study.routeDigest);
		if (previous && previous.date > date) return;
		item.activity = [summarize(study, date), ...item.activity.filter(a => a.route !== study.routeDigest)];
		if (item.updatedAt < date) item.updatedAt = date;
		this.catalog.sort(recentFirst);
	}
	get busy(): boolean { return this.phase !== "idle"; }
	get dirty(): boolean { return topicDigest(this.draft) !== topicDigest(this.current ? fromRevision(this.current) : { ...blank(), id: this.draft.id }); }
	get intentDirty(): boolean { return !this.current || topicDigest(this.draft.intent) !== topicDigest(this.current.session.intent); }
	get stale(): boolean { return Boolean(this.draft.id && (!this.current || this.history?.errors.length || this.current.digest !== this.draft.base)); }
	get editable(): boolean { return !this.busy && !this.stale; }
	private notify(): void { if (!this.closed) this.changed(); }
	setDraft(raw: unknown): void { if (!this.busy && !this.closed) { this.preview = undefined; this.draft = restoreTopicDraft(raw); this.notify(); } }
	private async operation(phase: typeof this.phase, run: () => Promise<void>): Promise<void> {
		if (this.busy || this.closed) return;
		this.phase = phase; this.message = ""; this.notify();
		try { await run(); } catch (error) { this.message = error instanceof Error ? error.message : String(error); }
		finally { this.phase = "idle"; this.notify(); }
	}
	private async readSelected(): Promise<void> {
		const history = this.draft.id ? await this.service.store.read(this.draft.id) : undefined;
		if (this.closed) return;
		this.history = history; this.current = history?.current;
		this.preview = undefined;
	}
	async refresh(): Promise<void> { await this.operation("loading", async () => { await this.readSelected(); await this.readList(); }); }
	private async readList(): Promise<void> {
		const ids = await this.service.store.list(), items: TopicListItem[] = [];
		const cached = new Map(this.catalog.map(item => [item.id, item.activity]));
		const read = async (id: string) => {
			if (this.closed) return;
			const h = id === this.draft.id && this.history ? this.history : await this.service.store.read(id);
			const session = h.current?.session;
			const title = session?.intent.topic || (h.errors.length ? "需处理的主题历史" : id), goal = session?.intent.goal || "请查看保留的历史版本";
			const activity: Activity[] = [];
			let updatedAt = session?.updatedAt || "", status = topicStatus(h);
			try {
				for (const route of await this.studies.list(id)) {
					if (this.closed) return;
					const prior = cached.get(id)?.find(a => a.route === route);
					try {
						const next = await this.studies.readForList(id, route, prior?.stamp);
						const entry = !next ? prior : next.study ? { ...summarize(next.study, next.date), stamp: next.stamp } : undefined;
						if (!entry) continue;
						if (entry.date > updatedAt) updatedAt = entry.date;
						activity.push(entry);
					} catch { status = "问答历史需处理"; }
				}
			} catch { status = "问答历史需处理"; }
			activity.sort((a,b) => b.date.localeCompare(a.date));
			const planTitles = session?.planOrigin?.kind === "selected-papers" ? session.planOrigin.papers.map(p => p.title) : [];
			const search = [title, goal, id, ...planTitles, ...(session?.materials?.papers || []), ...(session?.plan?.modules.map(m => m.question) || [])].join("\n").toLowerCase();
			items.push({ id, title, goal, updatedAt, status, search, activity, draft: !!session && !session.confirmation,
				scope: !h.errors.length && session?.confirmation ? session.materials?.mode : undefined });
		};
		// Bound concurrent vault work. Pagination is applied only after sorting and filtering.
		for (let i = 0; i < ids.length && !this.closed; i += 4) {
			await Promise.all(ids.slice(i, i + 4).map(read));
		}
		if (!this.closed) this.catalog = items.sort(recentFirst);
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
		await this.readSelected();
		try { await this.readList(); } catch { this.message += "；内容已保存，历史列表刷新失败，可稍后重新读取。"; }
	}
	async saveIntent(materials?: TopicMaterials): Promise<void> {
		await this.operation("saving", async () => {
			const r = this.draft.id ? await this.service.editIntent(this.draft.id, this.requireCurrent().digest, this.draft.intent) : await this.service.create(this.draft.intent, materials);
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
