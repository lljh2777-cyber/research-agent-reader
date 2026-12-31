import { setTimeout as delay } from "node:timers/promises";
import { chunkDocument, lexicalChunks, paperScope, queryDois } from "./chunks";
import { EMBEDDING_MODEL, INDEX_VERSION, MAX_VECTORS, type DocumentScope, type IndexStatus, type KnowledgeChunk, type KnowledgeDocument, type KnowledgeHit, type KnowledgeResult, type RetrievalMode, type RetrievalModels, type SearchOptions, type VectorSnapshot, type VectorStorage } from "./types";

export function reciprocalRankFusion(lists: KnowledgeChunk[][], limit = 64): KnowledgeChunk[] {
	const values = new Map<string, { chunk: KnowledgeChunk; score: number }>();
	for (const list of lists) { const seen = new Set<string>(); list.forEach((chunk, i) => { if (seen.has(chunk.id)) return; seen.add(chunk.id); const current = values.get(chunk.id); values.set(chunk.id, { chunk, score: (current?.score || 0) + 1 / (60 + i + 1) }); }); }
	return [...values.values()].sort((a, b) => b.score - a.score || a.chunk.id.localeCompare(b.chunk.id)).slice(0, limit).map((value) => value.chunk);
}
export class KnowledgeRetrievalService {
	private snapshot: VectorSnapshot | null = null; private loading: Promise<void> | null = null;
	private controller: AbortController | null = null; private building: Promise<void> | null = null;
	private listeners = new Set<() => void>();
	private searches = new Set<AbortController>();
	status: IndexStatus = { state: "idle", done: 0, total: 0, documents: 0, changed: 0, updated: "", message: "索引尚未建立" };
	constructor(private readDocuments: (signal?: AbortSignal, scope?: DocumentScope) => Promise<KnowledgeDocument[]>, private storage: VectorStorage, private models: RetrievalModels, private mode: () => RetrievalMode) {}
	subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
	private emit(): void { this.listeners.forEach((listener) => { try { listener(); } catch { /* View may have closed. */ } }); }
	private load(): Promise<void> {
		if (!this.loading) this.loading = (async () => {
			try {
				const snapshot = await this.storage.read();
				if (snapshot) {
					this.snapshot = snapshot;
					this.status = { ...this.status, state: snapshot.interrupted ? "interrupted" : "ready", updated: snapshot.updated,
						documents: Object.keys(snapshot.documentHashes).length, done: snapshot.vectors.size, total: snapshot.vectors.size,
						message: snapshot.interrupted ? "已恢复完成的批次，可继续更新索引" : "已恢复本地索引" };
				}
			} catch { this.status = { ...this.status, state: "error", message: "索引无法读取，查询会回退关键词；可重新更新索引" }; }
			this.emit();
		})(); return this.loading;
	}
	private async corpus(signal?: AbortSignal, scope?: DocumentScope): Promise<{ docs: KnowledgeDocument[]; chunks: KnowledgeChunk[] }> {
		const docs = await this.readDocuments(signal, scope); const chunks: KnowledgeChunk[] = [];
		for (const [i, doc] of docs.entries()) { signal?.throwIfAborted(); chunks.push(...chunkDocument(doc)); if (chunks.length > MAX_VECTORS) throw new Error("知识库超过 20,000 个片段上限"); if (i % 20 === 19) await delay(0, undefined, { signal }); }
		return { docs, chunks };
	}
	async inspect(): Promise<IndexStatus> {
		await this.load(); if (this.building) return { ...this.status };
		const { docs, chunks } = await this.corpus();
		const livePaths = new Set(docs.map((doc) => doc.path));
		this.status = { ...this.status, documents: docs.length, total: chunks.length, done: chunks.filter((chunk) => this.snapshot?.vectors.has(chunk.vectorKey)).length,
			changed: docs.filter((doc) => this.snapshot?.documentHashes[doc.path] !== doc.hash).length + Object.keys(this.snapshot?.documentHashes || {}).filter((file) => !livePaths.has(file)).length };
		this.emit(); return { ...this.status };
	}
	update(): Promise<void> {
		if (this.building) return this.building;
		const controller = new AbortController(); this.controller = controller;
		this.building = this.build(controller.signal).finally(() => { this.building = null; this.controller = null; this.emit(); }); return this.building;
	}
	stop(): void { this.controller?.abort(); }
	dispose(): void { this.stop(); this.searches.forEach((controller) => controller.abort()); this.listeners.clear(); }
	private async build(signal: AbortSignal): Promise<void> {
		await this.load();
		this.status = { ...this.status, state: "building", message: "正在读取知识笔记…" }; this.emit();
		try {
			const { docs, chunks } = await this.corpus(signal); const vectors = new Map<string, Float32Array>();
			const missing = new Map<string, { input: string; count: number }>();
			let done = 0;
			for (const { vectorKey, input } of chunks) {
				const vector = this.snapshot?.vectors.get(vectorKey);
				if (vector) { vectors.set(vectorKey, vector); done++; continue; }
				const item = missing.get(vectorKey);
				if (item) item.count++;
				else missing.set(vectorKey, { input, count: 1 });
			}
			const pending = [...missing];
			const documentHashes = Object.fromEntries(docs.map(doc => [doc.path, doc.hash]));
			const snapshot = (): VectorSnapshot => ({ version: INDEX_VERSION, model: EMBEDDING_MODEL, vectors, documentHashes, updated: new Date().toISOString() });
			const save = async () => { const value = snapshot(); await this.storage.write(value); this.snapshot = value; };
			this.status = { ...this.status, state: "building", total: chunks.length, documents: docs.length, done, message: "正在构建向量；已有片段复用缓存，限流时会等待" }; this.emit();
			signal.throwIfAborted();
			if (!pending.length && this.snapshot && !this.snapshot.interrupted && this.snapshot.vectors.size === vectors.size
				&& Object.keys(this.snapshot.documentHashes).length === docs.length && docs.every(doc => this.snapshot!.documentHashes[doc.path] === doc.hash)) {
				this.status = { ...this.status, state: "ready", changed: 0, message: "索引已是最新" };
				return;
			}
			// Prune obsolete keys before appending if the old cache and new batches would exceed the recovery limit.
			if ((this.snapshot?.vectors.size || 0) + pending.length > MAX_VECTORS) await save();
			// Until the final merge, memory and replay both expose the base plus confirmed batches.
			const available = new Map(this.snapshot?.vectors);
			try {
				for (let i = 0; i < pending.length; i += 16) {
					signal.throwIfAborted();
					const batch = pending.slice(i, i + 16);
					const result = await this.models.embed(batch.map(([, item]) => item.input), signal);
					signal.throwIfAborted();
					if (result.length !== batch.length) throw new Error("嵌入响应数目不一致");
					const delta = new Map(batch.map(([key], index) => [key, result[index]]));
					const current = snapshot();
					await this.storage.checkpoint?.({ ...current, vectors: delta, documentHashes: {} });
					for (const [key, item] of batch) {
						const vector = delta.get(key)!;
						available.set(key, vector); vectors.set(key, vector); this.status.done += item.count;
					}
					this.snapshot = { ...current, vectors: available, documentHashes: this.snapshot?.documentHashes || {}, interrupted: true };
					this.emit(); await delay(0, undefined, { signal });
				}
				signal.throwIfAborted();
			} catch (error) {
				// Snapshot-only adapters can still keep completed work on a controlled stop.
				if (!this.storage.checkpoint && this.status.done > done) await save();
				throw error;
			}
			await save();
			const latest = await this.readDocuments(signal); const latestHashes = Object.fromEntries(latest.map((doc) => [doc.path, doc.hash]));
			const changed = [...new Set([...Object.keys(latestHashes), ...Object.keys(this.snapshot!.documentHashes)])].filter((file) => latestHashes[file] !== this.snapshot!.documentHashes[file]).length;
			this.status = { ...this.status, state: "ready", changed, updated: this.snapshot!.updated, message: changed ? "构建期间原文有变化，请再次更新；旧向量不会关联新文本" : "索引已更新" };
		} catch (error) { this.status = { ...this.status, state: signal.aborted ? "interrupted" : "error", message: signal.aborted ? "索引已停止，已完成的片段保留，可继续更新" : (error instanceof Error ? error.message : "索引更新失败") }; if (!signal.aborted) throw error; }
		finally { this.emit(); }
	}
	async search(rawQuery: string, options: SearchOptions = {}): Promise<KnowledgeResult> {
		options.signal?.throwIfAborted(); const controller = new AbortController(); const abort = () => controller.abort();
		options.signal?.addEventListener("abort", abort, { once: true }); this.searches.add(controller);
		try { return await this.searchSnapshot(rawQuery, { ...options, signal: controller.signal }); }
		finally { options.signal?.removeEventListener("abort", abort); this.searches.delete(controller); }
	}
	private async searchSnapshot(rawQuery: string, options: SearchOptions): Promise<KnowledgeResult> {
		const query = rawQuery.trim().slice(0, 1000); const signal = options.signal; signal?.throwIfAborted(); await this.load();
		const { docs, chunks: all } = await this.corpus(signal, options);
		const identityQuery = options.identityQuery || query, dois = queryDois(identityQuery);
		const scope = paperScope(identityQuery, docs, options.paperPaths, dois);
		const chunks = scope ? all.filter((chunk) => scope.includes(chunk.path)) : all;
		const warnings: string[] = []; const indexed = chunks.filter((chunk) => this.snapshot?.vectors.has(chunk.vectorKey));
		const base = { warnings, scope, documents: docs.length, indexedChunks: indexed.length, totalChunks: chunks.length };
		if (!query || scope && !scope.length) return { ...base, mode: "lexical", hits: [], warnings: ["未找到指定论文的来源笔记，未扩大到其他论文"] };
		const ideas = /研究思路|研究方向|启发|设想|research ideas/i.test(options.identityQuery || query);
		const eligible = chunks.filter((chunk) => ideas || !["navigation", "speculation"].includes(chunk.role));
		let lexical = lexicalChunks(eligible, query);
		// A DOI in frontmatter identifies the source even when no body token matches.
		if (dois.length && !lexical.length) lexical = eligible.map(chunk => ({ ...chunk, score: 0 }));
		let mode = this.mode(); let candidates: KnowledgeChunk[] = lexical.slice(0, 64);
		if (mode === "hybrid") {
			if (indexed.length < chunks.length) warnings.push(`向量已覆盖 ${indexed.length}/${chunks.length} 个片段；新增或变化内容仍参加关键词检索，请更新索引`);
			if (!indexed.length) { mode = "rerank"; warnings.push("尚无可用向量，本轮使用关键词＋重排"); }
			else try {
				const [vector] = await this.models.embed([query], signal); signal?.throwIfAborted();
				const dense = eligible.filter((chunk) => this.snapshot!.vectors.has(chunk.vectorKey)).map((chunk) => {
					let score = 0; const target = this.snapshot!.vectors.get(chunk.vectorKey)!; for (let i = 0; i < vector.length; i++) score += vector[i] * target[i]; return { ...chunk, score };
				}).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
				candidates = reciprocalRankFusion([lexical.slice(0, 64), dense.slice(0, 64)]);
			} catch (error) { signal?.throwIfAborted(); warnings.push((error as Error).message + "；本轮已回退关键词"); mode = "lexical"; candidates = lexical.slice(0, 64); }
		}
		let ranked: KnowledgeHit[] = candidates.map((chunk) => ({ ...chunk, score: lexical.find((item) => item.id === chunk.id)?.score || 0 }));
		if (mode !== "lexical" && candidates.length) try {
			const result = await this.models.rerank(query, candidates.map((chunk) => chunk.input), signal); signal?.throwIfAborted();
			ranked = result.map(({ index, score }) => ({ ...candidates[index], score })).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
		} catch (error) { signal?.throwIfAborted(); warnings.push((error as Error).message + "；重排不可用，已回退关键词"); mode = "lexical"; ranked = lexical.slice(0, 64); }
		// Keep two passages per document, not just its highest scoring introduction.
		const counts = new Map<string, number>(); const hits: KnowledgeHit[] = []; const limit = Math.max(1, Math.min(10, options.limit || 6));
		const perDocument = Math.max(1, Math.min(8, options.perDocumentLimit || 2));
		for (const hit of ranked) { if (!counts.has(hit.path) && counts.size >= limit || (counts.get(hit.path) || 0) >= perDocument) continue; counts.set(hit.path, (counts.get(hit.path) || 0) + 1); hits.push(hit); }
		// Source edits during a request invalidate the returned evidence, even if the model completed.
		const current = hits.length ? await this.readDocuments(signal, { paperPaths: [...counts.keys()], onDocumentRead: options.onDocumentRead }) : [];
		const live = new Map(current.map(doc => [doc.path, doc.hash]));
		const fresh = hits.filter(hit => live.get(hit.path) === hit.hash);
		if (fresh.length !== hits.length) warnings.push("检索期间来源发生变化，已排除旧片段，请重试"); signal?.throwIfAborted();
		return { ...base, mode, hits: fresh };
	}
}
