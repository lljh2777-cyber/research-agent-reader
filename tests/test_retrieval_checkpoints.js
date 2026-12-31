"use strict";
// The actual binary codec and storage adapter run against this in-memory file system.
const assert = require("node:assert/strict");
const path = require("node:path");
const { loadReading } = require("./reading-test-helpers");
const { classify } = require("../scripts/storage-inventory-rules.cjs");
const { KnowledgeRetrievalService } = loadReading("retrieval/service.ts");
const { chunkDocument, contentHash } = loadReading("retrieval/chunks.ts");
const { EMBEDDING_MODEL, INDEX_VERSION } = loadReading("retrieval/types.ts");
const vector = () => new Float32Array(1024).fill(1, 0, 1);
function paper(n, prefix = "Section") {
	const text = Array.from({ length: n }, (_, i) => "## " + prefix + " " + i + "\nBody " + i + "\n").join("");
	return { path: "wiki/sources/example.md", title: "Sample", text, hash: contentHash(text) };
}

function memory() {
	const files = new Map();
	const faults = {};
	const get = file => {
		if (!files.has(file)) throw Object.assign(Error("Missing"), { code: "ENOENT" });
		return files.get(file);
	};
	const stat = async file => ({ isFile: () => true, isSymbolicLink: () => false, nlink: 1, size: get(file).length });
	const fs = {
		async mkdir(root) { if (!files.has(root)) files.set(root, Buffer.alloc(0)); },
		stat, lstat: stat,
		async readFile(file) { return Buffer.from(get(file)); },
		async writeFile(file, data) {
			if (faults.reset) throw Error("interrupted reset");
			files.set(file, Buffer.from(data));
		},
		async rename(from, to) {
			if (faults.rename) throw Error("rename failed");
			files.set(to, get(from)); files.delete(from);
		},
		async open(file, mode) {
			if (mode === "w") files.set(file, Buffer.alloc(0));
			return {
				async stat() { return stat(file); },
				async truncate(length) { files.set(file, get(file).subarray(0, length)); },
				async writeFile(bytes) { files.set(file, Buffer.from(bytes)); },
				async write(bytes, start, length, position) {
					assert.equal(position, get(file).length);
					const count = faults.short ? length - 10 : length;
					files.set(file, Buffer.concat([get(file), bytes.subarray(start, start + count)]));
					return { bytesWritten: count };
				},
				async sync() {}, async close() {},
			};
		},
	};
	const { FileVectorStorage, decodeIndex, encodeIndex } = loadReading("retrieval/store.ts", { "node:fs/promises": fs });
	const root = path.resolve("memory-only");
	const index = path.join(root, "retrieval-index", "bge-v1.bin");
	const journal = index + ".journal";
	const storage = directory => new FileVectorStorage(root, directory);
	let processed = 0, writes = 0, batches = 0;
	const uploads = [];
	function service(docs) {
		const db = storage();
		const count = {
			read: () => db.read(),
			write: snapshot => { processed += snapshot.vectors.size; writes++; return db.write(snapshot); },
			checkpoint: batch => {
				assert(batch.vectors.size <= 16); assert.deepEqual(batch.documentHashes, {});
				processed += batch.vectors.size; batches++; return db.checkpoint(batch);
			},
		};
		return new KnowledgeRetrievalService(async () => docs, count,
			{ embed: async inputs => { uploads.push(inputs.length); return inputs.map(vector); } }, () => "hybrid");
	}
	return { service, files, faults, storage, index, journal, uploads, encodeIndex, decodeIndex, counts: () => ({ processed, writes, batches }) };
}

async function interrupt(service, done) {
	const unsubscribe = service.subscribe(() => { if (service.status.done === done) service.stop(); });
	await service.update(); unsubscribe();
	assert.equal(service.status.state, "interrupted");
	service.dispose();
}

(async () => {
	for (const directory of ["retrieval-index", "learning-index"]) {
		assert.equal(classify(directory + "/bge-v1.bin.journal").category, "rebuildable-cache");
		assert.equal(classify(directory + "/user.journal").category, "unknown");
	}
	const big = memory();
	const doc = paper(1600);
	const first = big.service([doc]);
	await first.update();
	assert.deepEqual(big.counts(), { processed: 3200, writes: 1, batches: 100 });
	assert.equal(first.status.done, 1600);
	assert.equal(big.decodeIndex(big.files.get(big.index)).vectors.size, 1600);
	assert.equal(big.files.get(big.journal).length, 32);
	assert.equal(await big.storage("learning-index").read(), null);
	assert.equal((await big.storage().read()).interrupted, undefined);
	await first.update();
	assert.deepEqual(big.counts(), { processed: 3200, writes: 1, batches: 100 }, "No writes on unchanged update");
	first.dispose();

	const m = memory(), source = paper(37);
	// An old, complete v1 snapshot remains readable until the new generation commits.
	const legacy = { model: EMBEDDING_MODEL, version: INDEX_VERSION, updated: "legacy", documentHashes: { [source.path]: paper(1).hash },
		vectors: new Map([[chunkDocument(source)[0].vectorKey, vector()]]) };
	const prior = m.encodeIndex(legacy); m.files.set(m.index, prior);
	await interrupt(m.service([source]), 17);
	assert.deepEqual(m.files.get(m.index), prior);
	const afterStop = m.service([source]);
	const restored = await afterStop.inspect();
	assert.equal(restored.state, "interrupted"); assert.equal(restored.done, 17);
	m.faults.short = true;
	await assert.rejects(afterStop.update(), /保存不完整/);
	assert.equal(afterStop.status.done, 17);
	assert.equal((await m.storage().read()).vectors.size, 17, "Ignore only the torn tail");
	afterStop.dispose();
	m.faults.short = false;
	await interrupt(m.service([source]), 33);
	const good = Buffer.from(m.files.get(m.journal));
	m.files.get(m.journal)[good.length - 1] ^= 1;
	assert.equal((await m.storage().read()).vectors.size, 17, "Reject a corrupt frame");
	m.files.set(m.journal, good);
	m.faults.rename = true;
	await assert.rejects(m.service([source]).update(), /rename failed/);
	assert.deepEqual(m.files.get(m.index), prior);
	assert.equal((await m.storage().read()).vectors.size, 37, "Failed merge must preserve every completed batch");
	m.faults.rename = false; m.faults.reset = true;
	await m.service([source]).update();
	assert.deepEqual(m.uploads, [16, 16, 16, 4], "Resume should resend just the torn batch and pending inputs");
	const complete = await m.storage().read();
	assert.equal(complete.interrupted, undefined, "A stale journal cannot overlay the replacement");
	assert.equal(complete.vectors.size, 37);
	assert.equal(complete.documentHashes[source.path], source.hash);

	const second = memory(), replacement = paper(20, "Changed");
	await interrupt(second.service([source]), 16);
	const next = second.service([replacement, { ...replacement, path: "another.md" }]);
	assert.equal((await next.inspect()).done, 0, "Never associate old vectors with changed inputs");
	await next.update();
	assert.deepEqual(second.uploads, [16, 16, 4]);
	assert.equal(next.status.done, 40, "Duplicate chunks count towards display coverage");
	assert.deepEqual([...(await second.storage().read()).vectors.keys()], chunkDocument(replacement).map(c => c.vectorKey));
	assert.throws(() => second.encodeIndex({ ...legacy, model: "different" }), /模型/);
	const damaged = memory();
	damaged.files.set(damaged.index, Buffer.from("invalid index"));
	await interrupt(damaged.service([source]), 16);
	await damaged.service([source]).update();
	assert.deepEqual(damaged.uploads, [16, 16, 5], "Interrupted rebuilds must recover usable batches even if the old cache was damaged");
	assert.equal((await damaged.storage().read()).vectors.size, 37);
	console.log("RETRIEVAL_CHECKPOINTS_OK (1600 unique chunks, 100 delta batches, 1 snapshot, 3200 vectors, stop/restart, torn writes and stale journals)");
})().catch(error => { console.error(error); process.exitCode = 1; });
