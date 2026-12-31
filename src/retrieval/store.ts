import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { DIMENSIONS, EMBEDDING_MODEL, INDEX_VERSION, MAX_VECTORS, type VectorSnapshot, type VectorStorage } from "./types";

const MAGIC = "RARBGE01"; const MAX_BYTES = 100 * 1024 * 1024;
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest();
const FRAME_HEADER = 4 + 32; // Byte count and SHA-256 of a self-contained batch.
export function encodeIndex(index: VectorSnapshot): Buffer {
	if (index.version !== INDEX_VERSION || index.model !== EMBEDDING_MODEL) throw new Error("索引版本或模型不兼容");
	const keys = [...index.vectors.keys()]; if (keys.length > MAX_VECTORS) throw new Error("向量索引超过 20,000 个片段上限");
	const metadata = Buffer.from(JSON.stringify({ version: INDEX_VERSION, model: EMBEDDING_MODEL, updated: index.updated, documentHashes: index.documentHashes, keys }), "utf8");
	const output = Buffer.alloc(12 + metadata.length + keys.length * DIMENSIONS * 4); if (output.length > MAX_BYTES) throw new Error("向量索引超过存储容量");
	output.write(MAGIC); output.writeUInt32LE(metadata.length, 8); metadata.copy(output, 12); let offset = 12 + metadata.length;
	for (const key of keys) { const vector = index.vectors.get(key)!; if (vector.length !== DIMENSIONS) throw new Error("向量维度无效"); for (const value of vector) { if (!Number.isFinite(value)) throw new Error("向量数值无效"); output.writeFloatLE(value, offset); offset += 4; } }
	return output;
}
export function decodeIndex(bytes: Buffer): VectorSnapshot {
	if (bytes.length < 12 || bytes.length > MAX_BYTES || bytes.toString("utf8", 0, 8) !== MAGIC) throw new Error("索引文件无效，请更新索引");
	const size = bytes.readUInt32LE(8); if (size > 8 * 1024 * 1024 || 12 + size > bytes.length) throw new Error("索引头部无效");
	const raw = JSON.parse(bytes.toString("utf8", 12, 12 + size));
	if (raw.version !== INDEX_VERSION || raw.model !== EMBEDDING_MODEL || !Array.isArray(raw.keys) || raw.keys.length > MAX_VECTORS ||
		new Set(raw.keys).size !== raw.keys.length || raw.keys.some((key: unknown) => typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) ||
		!raw.documentHashes || typeof raw.documentHashes !== "object" || Array.isArray(raw.documentHashes) ||
		Object.values(raw.documentHashes).some((hash) => typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)) ||
		bytes.length !== 12 + size + raw.keys.length * DIMENSIONS * 4) throw new Error("索引版本或结构不兼容，请更新索引");
	const vectors = new Map<string, Float32Array>(); let offset = 12 + size;
	for (const key of raw.keys) {
		const vector = new Float32Array(DIMENSIONS); let norm = 0;
		for (let i = 0; i < DIMENSIONS; i++) { const value = bytes.readFloatLE(offset); offset += 4; if (!Number.isFinite(value)) throw new Error("索引向量损坏"); vector[i] = value; norm += value * value; }
		if (Math.abs(norm - 1) > 0.01) throw new Error("索引向量未归一化"); vectors.set(key, vector);
	}
	return { version: raw.version, model: raw.model, updated: String(raw.updated || ""), documentHashes: raw.documentHashes, vectors };
}
/** Derived cache only. Atomic replacement; never deletes source or history files. */
export class FileVectorStorage implements VectorStorage {
	private root: string;
	private base = Buffer.alloc(32);
	private journalBytes = 0;
	constructor(pluginDirectory: string, directory: "retrieval-index" | "learning-index" = "retrieval-index") { this.root = path.resolve(pluginDirectory, directory); }
	private async prepare(): Promise<string> {
		await fs.mkdir(this.root, { recursive: true });
		if ((await fs.lstat(this.root)).isSymbolicLink()) throw new Error("索引目录不能是符号链接");
		const target = path.join(this.root, "bge-v1.bin");
		for (const file of [target, target + ".pending", target + ".journal"]) { try { const stat = await fs.lstat(file); if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink > 1) throw new Error("索引路径无效"); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; } }
		return target;
	}
	private async bytes(file: string): Promise<Buffer | null> {
		try { if ((await fs.stat(file)).size > MAX_BYTES) throw new Error("索引过大"); return await fs.readFile(file); }
		catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
	}
	async read(): Promise<VectorSnapshot | null> {
		const target = await this.prepare();
		const bytes = await this.bytes(target);
		this.journalBytes = 0;
		this.base = bytes ? digest(bytes) : Buffer.alloc(32);
		let index: VectorSnapshot | null = null;
		let invalidBase: unknown;
		if (bytes) {
			try { index = decodeIndex(bytes); } catch (error) { invalidBase = error; }
		}
		const journal = await this.bytes(target + ".journal");
		// A crash after the atomic rename can leave a journal belonging to the previous index.
		if (!journal || !journal.subarray(0, this.base.length).equals(this.base)) {
			if (invalidBase) throw invalidBase;
			return index;
		}
		let offset = this.base.length;
		while (offset + FRAME_HEADER <= journal.length) {
			const length = journal.readUInt32LE(offset);
			const start = offset + FRAME_HEADER;
			if (start + length > journal.length) break;
			const frame = journal.subarray(start, start + length);
			if (!digest(frame).equals(journal.subarray(offset + 4, start))) break;
			let batch: VectorSnapshot;
			try { batch = decodeIndex(frame); } catch { break; }
			if (!batch.vectors.size || batch.vectors.size > 16 || (index?.vectors.size || 0) + batch.vectors.size > MAX_VECTORS) break;
			if (!index) index = { ...batch, documentHashes: {}, vectors: new Map() };
			for (const [key, vector] of batch.vectors) index.vectors.set(key, vector);
			index.interrupted = true; index.updated = batch.updated;
			this.journalBytes = offset = start + length;
		}
		// A rebuild of a damaged v1 cache may itself have been interrupted.
		if (!index && invalidBase) throw invalidBase;
		return index;
	}
	async checkpoint(batch: VectorSnapshot): Promise<void> {
		if (!batch.vectors.size || batch.vectors.size > 16) throw new Error("向量批次大小无效");
		const journal = (await this.prepare()) + ".journal";
		const bytes = encodeIndex(batch);
		const header = Buffer.alloc(FRAME_HEADER); header.writeUInt32LE(bytes.length); digest(bytes).copy(header, 4);
		const frame = Buffer.concat(this.journalBytes ? [header, bytes] : [this.base, header, bytes]);
		if (this.journalBytes + frame.length > MAX_BYTES) throw new Error("索引批次超过存储容量");
		const file = await fs.open(journal, this.journalBytes ? "r+" : "w", 0o600);
		try {
			// Resume at the last verified boundary, even after a partial write or failed sync.
			if (this.journalBytes) {
				const size = (await file.stat()).size;
				if (size < this.journalBytes) throw new Error("索引批次已变化，请重新加载");
				if (size > this.journalBytes) await file.truncate(this.journalBytes);
			}
			const { bytesWritten } = await file.write(frame, 0, frame.length, this.journalBytes);
			if (bytesWritten !== frame.length) throw new Error("索引批次保存不完整");
			await file.sync();
			this.journalBytes += frame.length;
		} finally { await file.close(); }
	}
	async write(snapshot: VectorSnapshot): Promise<void> {
		const target = await this.prepare(); const bytes = encodeIndex(snapshot); const file = await fs.open(target + ".pending", "w", 0o600);
		try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
		await fs.rename(target + ".pending", target);
		this.base = digest(bytes);
		if (this.journalBytes) {
			this.journalBytes = 0;
			// If resetting the derived journal fails, the base digest still prevents stale replay.
			try { await fs.writeFile(target + ".journal", this.base, { mode: 0o600 }); } catch { /* retry on the next batch */ }
		}
	}
}
