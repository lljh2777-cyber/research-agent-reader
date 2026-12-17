import type { ReadingBackend, ReadingImage } from "../reading/types";
import { finishReadingWeb, prepareReadingWeb } from "../reading/web";
import { topicPlanDigest } from "./contracts";
import type { TopicLearningService } from "./service";
import { nextTopicNode, STUDY_PROMPT_VERSION, studyContext, topicQuestion, type TopicNodeSpec, type TopicStudy, type TopicStudyEvent, type TopicStudyUsage, type TopicUnderstanding } from "./study";
import { TopicStudyStore } from "./study-store";
import { parseStreamingTopicTeaching, parseTopicTeaching, topicTeachingRequest } from "./teaching";
import { topicRetrievalQuery } from "./retrieval-query";
import type { TopicEvidence, TopicImageReceipt, TopicMaterials, TopicWebEvidence } from "./materials";
import type { TopicSearchHit } from "./vault-materials";

type Lookup = (scope: TopicMaterials, question: string, signal: AbortSignal, query: string) => Promise<TopicSearchHit[]>;
export type TopicGenerationPhase = "retrieving" | "web" | "thinking" | "streaming";
export interface TopicLiveNodeState {
	topicId: string;
	route: string;
	node: TopicNodeSpec;
	phase: TopicGenerationPhase;
	title: string;
	content: string;
	raw: string;
	materials: TopicMaterials;
	images?: TopicImageReceipt[];
	web?: TopicWebEvidence;
}
export interface TopicGenerateOptions {
	scope?: TopicMaterials;
	images?: ReadingImage[];
	imageLabels?: string[];
	requestWeb?: boolean;
	onProgress?: (live: TopicLiveNodeState) => void;
}
export type TopicGenerateAction =
	| { kind: "next" }
	| { kind: "ask"; parentId: string; question: string; newBranch: boolean }
	| { kind: "retry"; nodeId: string; continueFrom?: string };

export class TopicStudyService {
	private active = new Map<string, { controller: AbortController; promise: Promise<void> }>();
	private closed = false;
	constructor(readonly store: TopicStudyStore, private readonly topics: TopicLearningService, private readonly lookup?: Lookup) {}
	async start(topicId: string, revision: string): Promise<string> {
		if (this.closed) throw new Error("主题学习服务已关闭");
		const r = await this.topics.get(topicId, revision); if (!r.session.confirmation) throw new Error("请先确认主题路线");
		const route = topicPlanDigest(r.session), history = await this.store.read(topicId, route);
		if (history.errors.length) throw new Error(history.errors.join("；"));
		if (!history.study) await this.store.append(topicId, route, null, { type: "start", session: r.session, revision });
		return route;
	}
	async get(topicId: string, route: string, expected?: string): Promise<TopicStudy> {
		const h = await this.store.read(topicId, route);
		if (h.errors.length) throw new Error(h.errors.join("；")); if (!h.study) throw new Error("学习记录不存在或尚未提交");
		if (expected !== undefined && h.study.head !== expected) throw new Error("学习记录已变化，请重新读取"); return h.study;
	}
	async mark(topicId: string, route: string, expected: string, nodeId: string, state: TopicUnderstanding): Promise<void> {
		const key = topicId + "/" + route;
		if (this.closed || this.active.has(key)) throw new Error("正在处理当前学习记录，请稍后标记");
		const controller = new AbortController(), promise = Promise.resolve().then(async () => {
			controller.signal.throwIfAborted(); const study = await this.get(topicId, route, expected), node = study.nodes.find(n => n.id === nodeId);
			if (!node || node.status !== "done") throw new Error("请先选择已返回的讲解再标记理解");
			if ((node.understanding?.state || "unmarked") === state) return;
			await this.store.append(topicId, route, expected, { type: "understanding", nodeId, answerRequestId: node.attempts.slice(-1)[0]!.requestId, actor: "user", state }, controller.signal);
		});
		this.active.set(key, { controller, promise }); try { await promise; } finally { this.active.delete(key); }
	}
	async generate(topicId: string, route: string, expected: string, action: TopicGenerateAction, makeBackend: () => ReadingBackend, signal?: AbortSignal, scopeOrOptions?: TopicMaterials | TopicGenerateOptions): Promise<void> {
		const key = topicId + "/" + route;
		if (this.closed || this.active.has(key)) throw new Error("主题学习已关闭或正在生成，请等待或取消");
		const opts: TopicGenerateOptions = scopeOrOptions && "mode" in scopeOrOptions ? { scope: scopeOrOptions } : (scopeOrOptions || {});
		const controller = new AbortController(), abort = () => controller.abort(new Error("主题讲解已取消"));
		signal?.addEventListener("abort", abort, { once: true }); if (signal?.aborted) abort();
		const timer = setTimeout(() => controller.abort(new Error("主题讲解超过 3 分钟，可显式重试")), 180000);
		const promise = Promise.resolve().then(async () => {
			controller.signal.throwIfAborted(); const study = await this.get(topicId, route, expected); controller.signal.throwIfAborted();
			const capacity = await this.store.read(topicId, route);
			if (capacity.commits.length + capacity.pending.length > 509) throw new Error("学习记录剩余空间不足以保存请求与返回，请保留历史并开启新的路线记录");
			let spec: TopicNodeSpec;
			if (action.kind === "next") spec = nextTopicNode(study);
			else if (action.kind === "ask") spec = topicQuestion(study, action.parentId, action.question, action.newBranch);
			else {
				const n = study.nodes.find(n => n.id === action.nodeId); if (!n || n.status === "done") throw new Error("此节点没有可重试的失败请求");
				spec = { id: n.id, parentId: n.parentId, branchId: n.branchId, moduleId: n.moduleId, question: n.question };
			}
			const defaultTitle = (spec.moduleId ? study.session.plan!.modules.find(m => m.id === spec.moduleId)?.title : "") || spec.question.split("\n\n参考选段", 1)[0].trim().slice(0, 160);
			const materials = opts.scope || study.session.materials || { mode: "free" as const, papers: [] };
			const imageReceipts: TopicImageReceipt[] | undefined = opts.images?.length
				? opts.images.map((_, index) => ({ label: (opts.imageLabels?.[index] || `附图 ${index + 1}`).trim().slice(0, 200) || `附图 ${index + 1}` }))
				: undefined;
			const emit = (phase: TopicGenerationPhase, content = "", raw = "", web?: TopicWebEvidence) => {
				if (controller.signal.aborted) return;
				const preview = raw ? parseStreamingTopicTeaching(raw, defaultTitle) : { title: defaultTitle, content };
				opts.onProgress?.({ topicId, route, node: spec, phase, title: preview.title || defaultTitle, content: preview.content, raw, materials, ...(imageReceipts ? { images: imageReceipts } : {}), ...(web ? { web } : {}) });
			};
			if (materials.mode !== "free" && this.lookup) emit("retrieving");
			const hits = materials.mode === "free" ? [] : await this.lookup?.(materials, spec.question, controller.signal, topicRetrievalQuery(study, spec));
			controller.signal.throwIfAborted();
			const citations = (hits || []).filter(hit => !hit.previewOnly);
			const backend = makeBackend();
			let web: TopicWebEvidence | undefined;
			let webProtocol: import("../types/contracts").NativeWebSearchProtocol | undefined;
			if (opts.requestWeb) {
				const resolution = backend.webSearch?.() || { kind: "unavailable" as const, reason: "当前模型未启用联网搜索" };
				if (resolution.kind === "native") webProtocol = resolution.protocol;
				emit("web");
				web = await prepareReadingWeb(resolution, spec.question, study.session.intent.topic, controller.signal);
				controller.signal.throwIfAborted();
			}
			const evidence: TopicEvidence = { materials, citations, ...(imageReceipts ? { images: imageReceipts } : {}), ...(web ? { web } : {}) };
			const continueFrom = action.kind === "retry" ? action.continueFrom : undefined;
			const useOptions = Boolean(backend.topicStreaming || opts.images?.length || web || continueFrom);
			const request = topicTeachingRequest(study, spec, controller.signal, STUDY_PROMPT_VERSION, evidence, useOptions ? {
				streamingMarkdown: Boolean(backend.topicStreaming),
				images: opts.images,
				web,
				webProtocol,
				continueFrom,
			} : undefined);
			const context = studyContext(study, spec.parentId);
			const committed = await this.store.append(topicId, route, expected, { type: "request", node: spec, evidence, provider: backend.name, model: backend.model, promptVersion: STUDY_PROMPT_VERSION, contextIds: context.ids, omitted: context.omitted }, controller.signal);
			const usage: TopicStudyUsage = {}; let response = "", streamed = "", detach: (() => void) | undefined, reporting = true;
			let result: Extract<TopicStudyEvent, { type: "result" }>;
			try {
				controller.signal.throwIfAborted();
				emit("thinking", "", "", web);
				const cancelled = new Promise<never>((_, reject) => { const rejectAbort = () => reject(controller.signal.reason); controller.signal.addEventListener("abort", rejectAbort, { once: true }); detach = () => controller.signal.removeEventListener("abort", rejectAbort); });
				response = await Promise.race([backend.complete({
					...request,
					onDelta: delta => {
						if (!reporting || controller.signal.aborted || !delta) return;
						streamed += delta;
						emit("streaming", "", streamed, web);
					},
					onUsage: report => { if (reporting && !controller.signal.aborted) for (const key of ["input", "output", "cachedInput"] as const) if (Number.isFinite(report[key]) && report[key]! >= 0) usage[key] = report[key]; },
				}), cancelled]);
				controller.signal.throwIfAborted(); if (typeof response !== "string") { response = ""; throw new Error("主题讲解响应无效"); }
				const answer = parseTopicTeaching(response, evidence, defaultTitle);
				if (web) finishReadingWeb(web, answer.content, citations.map(c => c.text));
				const unit = study.session.plan?.modules[0];
				if (unit?.id === "unit-topic" && study.session.plan?.modules.length === 1 && spec.moduleId === unit.id) answer.title = unit.title;
				result = { type: "result", requestId: committed.id, status: "done", ...answer, error: "", response, usage };
			} catch (e) {
				const rawSaved = typeof response === "string" && response ? response : streamed;
				result = { type: "result", requestId: committed.id, status: controller.signal.aborted ? "cancelled" : "failed", title: "", content: "", error: String(e).slice(0, 2000), response: rawSaved.slice(0, 100000), usage };
			}
			finally { reporting = false; detach?.(); }
			// Publish a cancelled/failed receipt as well; do not erase an already published request.
			if (result.status === "done" && controller.signal.aborted) { result.status = "cancelled"; result.title = ""; result.content = ""; result.error = "主题讲解已取消"; }
			try { await this.store.append(topicId, route, committed.digest, result, result.status === "done" ? controller.signal : undefined); }
			catch (error) {
				const h = await this.store.read(topicId, route);
				if (result.status !== "done" || !controller.signal.aborted || h.errors.length || h.study?.head !== committed.digest) throw error;
				await this.store.append(topicId, route, committed.digest, { ...result, status: "cancelled", title: "", content: "", error: "提交前已取消讲解，未发布正文" });
			}
		});
		this.active.set(key, { controller, promise });
		try { await promise; } finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); this.active.delete(key); }
	}
	async dispose(): Promise<void> { this.closed = true; for (const { controller } of this.active.values()) controller.abort(new Error("主题学习服务已关闭")); await Promise.allSettled([...this.active.values()].map(a => a.promise)); }
}
