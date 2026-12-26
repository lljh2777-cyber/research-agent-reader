import type { ReadingBackend, ReadingImage } from "../reading/types";
import { bytesDigest } from "../papers/identity";
import { prepareReadingWeb } from "../reading/web";
import { topicPlanDigest } from "./contracts";
import type { TopicLearningService } from "./service";
import { isAssessment, nextTopicNode, originalRequest, STUDY_PROMPT_VERSION, studyContext, TOPIC_ASSESSMENT_PROMPT, topicQuestion, topicWebInput, type TopicNodeSpec, type TopicStudy, type TopicStudyEvent, type TopicStudyUsage, type TopicUnderstanding } from "./study";
import { TopicStudyStore, type TopicStudyHistory } from "./study-store";
import { checkedTopicWeb, parseStreamingTopicTeaching, parseTopicTeaching, topicPartialDraft, prepareTopicTeachingRequest } from "./teaching";
import { topicRetrievalQuery } from "./retrieval-query";
import { continuationIssue, type TopicCoverage, type TopicEvidence, type TopicMaterials, type TopicScan } from "./materials";
import type { TopicSearchHit } from "./vault-materials";

type Lookup = (scope: TopicMaterials, question: string, signal: AbortSignal, query: string, report: (coverage: TopicCoverage[], scan: TopicScan) => void) => Promise<TopicSearchHit[]>;
export type TopicGenerationPhase = "retrieving" | "web" | "thinking" | "streaming";
export interface TopicLiveNodeState extends TopicEvidence {
	topicId: string;
	route: string;
	node: TopicNodeSpec;
	phase: TopicGenerationPhase;
	title: string;
	content: string;
	raw: string;
}
export interface TopicGenerateOptions {
	scope?: TopicMaterials;
	images?: ReadingImage[];
	imageLabels?: string[];
	requestWeb?: boolean;
	/** A one-time opt-in on the new-topic composer. Never inferred from the saved prompt. */
	webQuote?: string;
	onProgress?: (live: TopicLiveNodeState) => void;
}
export type TopicGenerateAction =
	| { kind: "next" }
	| { kind: "ask"; parentId: string; question: string; newBranch: boolean; followup?: boolean }
	| { kind: "assessment"; parentId: string; quote: string }
	| { kind: "retry"; nodeId: string; continueFrom?: string; draftRequestId?: string };

type StudyResult = Extract<TopicStudyEvent, { type: "result" }>;
interface Unpublished {
	topicId: string; route: string; requestDigest: string; node: TopicNodeSpec;
	evidence: TopicEvidence; result: StudyResult;
}
export interface TopicRecovery {
	requestId: string; nodeId: string; question: string; text: string; evidence: TopicEvidence; canSave: boolean;
}

/** Only user marks can intervene. The original immutable request binds the prompt and evidence. */
function canRecover(entry: Unpublished, history: TopicStudyHistory): boolean {
	if (history.errors.length || history.pending.length || !history.study) return false;
	const index = history.commits.findIndex(c => c.id === entry.result.requestId && c.digest === entry.requestDigest);
	return index >= 0 && history.commits.slice(index + 1).every(c => c.event.type === "understanding")
		&& history.study.nodes.some(n => n.id === entry.node.id && n.status === "interrupted" && n.attempts.slice(-1)[0]?.requestId === entry.result.requestId);
}

export class TopicStudyService {
	private active = new Map<string, { controller: AbortController; promise: Promise<unknown> }>();
	// Keep unpublished responses out of the verified journal, exports, and Obsidian layout state.
	private unpublished = new Map<string, Unpublished>();
	private closed = false;
	constructor(readonly store: TopicStudyStore, private readonly topics: TopicLearningService, private readonly lookup?: Lookup) {}
	async start(topicId: string, revision: string): Promise<string> {
		if (this.closed) throw new Error("主题学习服务已关闭");
		const r = await this.topics.get(topicId, revision); if (!r.session.confirmation) throw new Error("请先确认主题路线");
		const route = topicPlanDigest(r.session);
		if (!await this.store.hasStudy(topicId, route)) await this.store.append(topicId, route, null, { type: "start", session: r.session, revision });
		return route;
	}
	async get(topicId: string, route: string, expected?: string): Promise<TopicStudy> {
		return this.checkedStudy(await this.store.read(topicId, route), expected);
	}
	private checkedStudy(h: TopicStudyHistory, expected?: string): TopicStudy {
		if (h.errors.length) throw new Error(h.errors.join("；")); if (!h.study) throw new Error("学习记录不存在或尚未提交");
		if (expected !== undefined && h.study.head !== expected) throw new Error("学习记录已变化，请重新读取"); return h.study;
	}
	async mark(topicId: string, route: string, expected: string, nodeId: string, state: TopicUnderstanding): Promise<TopicStudyHistory> {
		const key = topicId + "/" + route;
		if (this.closed || this.active.has(key)) throw new Error("正在处理当前学习记录，请稍后标记");
		const controller = new AbortController(), promise = Promise.resolve().then(async () => {
			controller.signal.throwIfAborted();
			const history = await this.store.read(topicId, route);
			const study = this.checkedStudy(history, expected), node = study.nodes.find(n => n.id === nodeId);
			if (!node || node.status !== "done") throw new Error("请先选择已返回的讲解再标记理解");
			if ((node.understanding?.state || "unmarked") === state) return history;
			return this.store.appendVerified(topicId, route, expected, { type: "understanding", nodeId, answerRequestId: node.attempts.slice(-1)[0]!.requestId, actor: "user", state }, controller.signal);
		});
		this.active.set(key, { controller, promise }); try { return await promise; } finally { this.active.delete(key); }
	}
	recoveries(topicId: string, route: string, history: TopicStudyHistory): TopicRecovery[] {
		const items: TopicRecovery[] = [];
		for (const [requestId, entry] of this.unpublished) {
			if (entry.topicId !== topicId || entry.route !== route) continue;
			const { node, result, evidence } = entry;
			items.push({ requestId, nodeId: node.id, question: node.question, text: "# " + result.title + "\n\n" + result.content,
				evidence: structuredClone({ ...evidence, ...(result.web ? { web: result.web } : {}) }), canSave: canRecover(entry, history) });
		}
		return items;
	}
	async saveUnpublished(topicId: string, route: string, expected: string, requestId: string): Promise<TopicStudyHistory> {
		const key = topicId + "/" + route, entry = this.unpublished.get(requestId);
		if (this.closed || this.active.has(key)) throw new Error("正在处理当前学习记录，请稍后再试");
		if (!entry || entry.topicId !== topicId || entry.route !== route) throw new Error("找不到本路线的待保存回答");
		const controller = new AbortController(), promise = Promise.resolve().then(async () => {
			const history = await this.store.read(topicId, route);
			this.checkedStudy(history, expected);
			if (!canRecover(entry, history)) throw new Error("原请求或后续问答已变化，不能补交，请复制保留回答。");
			const saved = await this.store.appendVerified(topicId, route, expected, entry.result, controller.signal);
			this.unpublished.delete(requestId);
			return saved;
		});
		this.active.set(key, { controller, promise });
		try { return await promise; } finally { this.active.delete(key); }
	}
	async generate(topicId: string, route: string, expected: string, action: TopicGenerateAction, makeBackend: () => ReadingBackend, signal?: AbortSignal, scopeOrOptions?: TopicMaterials | TopicGenerateOptions): Promise<TopicStudyHistory> {
		const key = topicId + "/" + route;
		if (this.closed || this.active.has(key)) throw new Error("主题学习已关闭或正在生成，请等待或取消");
		const opts: TopicGenerateOptions = scopeOrOptions && "mode" in scopeOrOptions ? { scope: scopeOrOptions } : (scopeOrOptions || {});
		const controller = new AbortController(), abort = () => controller.abort(new Error("主题讲解已取消"));
		signal?.addEventListener("abort", abort, { once: true }); if (signal?.aborted) abort();
		const timer = setTimeout(() => controller.abort(new Error("主题讲解超过 3 分钟，可显式重试")), 180000);
		const promise = Promise.resolve().then(async () => {
			controller.signal.throwIfAborted();
			const capacity = await this.store.read(topicId, route);
			const study = this.checkedStudy(capacity, expected);
			controller.signal.throwIfAborted();
			if (capacity.commits.length + capacity.pending.length > 509) throw new Error("学习记录剩余空间不足以保存请求与返回，请保留历史并开启新的路线记录");
			let spec: TopicNodeSpec;
			let saved: TopicEvidence | undefined;
			if (action.kind === "next") spec = nextTopicNode(study);
			else if (action.kind === "ask") {
				spec = topicQuestion(study, action.parentId, action.question, action.newBranch);
				if (isAssessment(study.nodes.find(n => n.id === action.parentId))) spec.interaction = action.followup ? "followup" : "feedback";
				else if (isAssessment(spec)) spec.interaction = "followup";
			}
			else if (action.kind === "assessment") {
				spec = topicQuestion(study, action.parentId, TOPIC_ASSESSMENT_PROMPT + "\n" + action.quote, true);
				spec.interaction = "assessment";
			} else {
				const n = study.nodes.find(n => n.id === action.nodeId); if (!n || n.status === "done") throw new Error("此节点没有可重试的失败请求");
				spec = originalRequest(n);
				if (action.continueFrom !== undefined) {
					// A draft's [n] and Wn are meaningful only within the same committed attempt.
					const previous = topicPartialDraft(n);
					if (!previous || action.continueFrom !== previous.text ||
						(action.draftRequestId !== undefined && action.draftRequestId !== previous.requestId)) {
						throw new Error("续写草稿与原请求不一致，请重新打开该节点。");
					}
					const issue = continuationIssue(previous.evidence, opts.scope, opts.images?.length || 0, opts.requestWeb);
					if (issue) throw new Error(issue);
					saved = previous.evidence;
				}
			}
			if (isAssessment(spec) && (opts.images?.length || opts.requestWeb || saved?.web || saved?.images?.length)) {
				throw new Error("自测仅使用选段与当前资料范围，不发送追问附件或联网。");
			}
			const defaultTitle = (spec.moduleId ? study.session.plan!.modules.find(m => m.id === spec.moduleId)?.title : "") || spec.question.split("\n\n参考选段", 1)[0].trim().slice(0, 160);
			const materials = saved?.materials || opts.scope || study.session.materials || { mode: "free" as const, papers: [] };
			const imageReceipts = opts.images?.length ? opts.images.map((image, index) => {
				const label = opts.imageLabels?.[index]?.trim().slice(0, 200) || "附图 " + (index + 1);
				const digest = bytesDigest(Buffer.from(image.dataUrl.slice(image.dataUrl.indexOf(",") + 1), "base64"));
				if (saved && digest !== saved.images?.[index]?.digest) throw new Error("附图内容或顺序已变化，请按原顺序重新附图，或重新生成。");
				return { label, digest };
			}) : undefined;
			const evidence: TopicEvidence = saved ? { ...saved } : { materials, citations: [], ...(imageReceipts ? { images: imageReceipts } : {}) };
			const emit = (phase: TopicGenerationPhase, raw = "") => {
				if (!opts.onProgress || controller.signal.aborted) return;
				// The view consumes the newest snapshot per frame. Keep every delta available
				// immediately, but parse only snapshots actually read by a consumer.
				let parsed: ReturnType<typeof parseStreamingTopicTeaching> | undefined;
				const preview = () => parsed ??= parseStreamingTopicTeaching(raw, defaultTitle);
				opts.onProgress({ topicId, route, node: spec, phase, raw, ...evidence,
					get title() { return preview().title || defaultTitle; },
					get content() { return preview().content; },
				});
			};
			if (!saved && materials.mode !== "free" && this.lookup) {
				emit("retrieving");
				const hits = await this.lookup(materials, spec.question, controller.signal, topicRetrievalQuery(study, spec), (rows, scan) => {
					if (materials.mode === "selected") evidence.coverage = rows;
					if (scan) evidence.scan = scan;
				});
				evidence.citations = hits.filter(hit => !hit.previewOnly);
			}
			controller.signal.throwIfAborted();
			const backend = makeBackend();
			let webProtocol: import("../types/contracts").NativeWebSearchProtocol | undefined;
			if (!saved && opts.requestWeb) {
				const resolution = backend.webSearch?.() || { kind: "unavailable" as const, reason: "当前模型未启用联网搜索" };
				if (resolution.kind === "native") webProtocol = resolution.protocol;
				emit("web");
				const input = topicWebInput(study.session, spec.question, spec.moduleId);
				const quote = action.kind === "next" && resolution.kind === "tavily" && opts.webQuote;
				evidence.web = await prepareReadingWeb(resolution, quote ? input.question + " " + quote : input.question, input.title, controller.signal);
				controller.signal.throwIfAborted();
			}
			const { web } = evidence;
			const continueFrom = action.kind === "retry" ? action.continueFrom : undefined;
			const useOptions = Boolean(backend.topicStreaming || opts.images?.length || web || continueFrom);
			const { request, sent } = prepareTopicTeachingRequest(study, spec, controller.signal, STUDY_PROMPT_VERSION, evidence, useOptions ? {
				streamingMarkdown: Boolean(backend.topicStreaming),
				images: opts.images,
				web,
				webProtocol,
				continueFrom,
			} : undefined);
			if (sent) evidence.sent = sent;
			const context = studyContext(study, spec.parentId);
			const committed = await this.store.append(topicId, route, expected, { type: "request", node: spec, evidence, provider: backend.name, model: backend.model, promptVersion: STUDY_PROMPT_VERSION, contextIds: context.ids, omitted: context.omitted }, controller.signal);
			const usage: TopicStudyUsage = {}; let response = "", streamed = "", detach: (() => void) | undefined, reporting = true;
			let result: StudyResult;
			try {
				controller.signal.throwIfAborted();
				emit("thinking");
				const cancelled = new Promise<never>((_, reject) => { const rejectAbort = () => reject(controller.signal.reason); controller.signal.addEventListener("abort", rejectAbort, { once: true }); detach = () => controller.signal.removeEventListener("abort", rejectAbort); });
				response = await Promise.race([backend.complete({
					...request,
					onDelta: delta => {
						if (!reporting || controller.signal.aborted || !delta) return;
						streamed += delta;
						emit("streaming", streamed);
					},
					onUsage: report => { if (reporting && !controller.signal.aborted) for (const key of ["input", "output", "cachedInput"] as const) if (Number.isFinite(report[key]) && report[key]! >= 0) usage[key] = report[key]; },
				}), cancelled]);
				controller.signal.throwIfAborted(); if (typeof response !== "string") { response = ""; throw new Error("主题讲解响应无效"); }
				const answer = parseTopicTeaching(response, evidence, defaultTitle);
				const checked = web && checkedTopicWeb(study, spec, evidence, answer.content);
				const unit = study.session.plan?.modules[0];
				if (unit?.id === "unit-topic" && study.session.plan?.modules.length === 1 && spec.moduleId === unit.id) answer.title = unit.title;
				result = { type: "result", requestId: committed.id, status: "done", ...answer, error: "", response, usage, ...(checked ? { web: checked } : {}) };
			} catch (e) {
				const rawSaved = typeof response === "string" && response ? response : streamed;
				result = { type: "result", requestId: committed.id, status: controller.signal.aborted ? "cancelled" : "failed", title: "", content: "", error: String(e).slice(0, 2000), response: rawSaved.slice(0, 100000), usage };
			}
			finally { reporting = false; detach?.(); }
			// Publish a cancelled/failed receipt as well; do not erase an already published request.
			if (result.status === "done" && controller.signal.aborted) { result.status = "cancelled"; result.title = ""; result.content = ""; result.error = "主题讲解已取消"; }
			try { return await this.store.appendVerified(topicId, route, committed.digest, result, result.status === "done" ? controller.signal : undefined); }
			catch (error) {
				// Preserve the answer even if the subsequent read fails. Never silently rebase or regenerate.
				if (result.status === "done" && !controller.signal.aborted) {
					const receipt = committed.event.type === "request" ? committed.event.evidence : undefined;
					this.unpublished.set(committed.id, structuredClone({ topicId, route, requestDigest: committed.digest, node: spec, evidence: receipt ?? evidence, result }));
					const latest = await this.store.read(topicId, route);
					if (!latest.errors.length && latest.commits.some(c => c.event.type === "result" && c.event.requestId === committed.id && c.event.status === "done" && c.event.response === result.response)) {
						this.unpublished.delete(committed.id);
						return latest;
					}
					throw new Error("回答已返回但尚未保存，请复制或核对后补交。" + String(error));
				}
				const h = await this.store.read(topicId, route);
				if (result.status !== "done" || !controller.signal.aborted || h.errors.length || h.study?.head !== committed.digest) throw error;
				return this.store.appendVerified(topicId, route, committed.digest, { ...result, status: "cancelled", title: "", content: "", error: "提交前已取消讲解，未发布正文" });
			}
		});
		this.active.set(key, { controller, promise });
		try { return await promise; } finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); this.active.delete(key); }
	}
	async dispose(): Promise<void> { this.closed = true; for (const { controller } of this.active.values()) controller.abort(new Error("主题学习服务已关闭")); await Promise.allSettled([...this.active.values()].map(a => a.promise)); }
}
