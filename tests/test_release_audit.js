"use strict";
// Exercise the real audit with a synthetic Git stream. Nothing is written to disk.
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { Readable } = require("node:stream");

function git(tracked, others = [], exit = 0) {
	return (command, args, options) => {
		assert.equal(command, "git");
		assert.deepEqual(args.slice(0, 2), ["ls-files", "-z"]);
		const cached = args.includes("--cached");
		assert.deepEqual(args.slice(2), cached ? ["--cached"] : ["--others", "--exclude-standard"]);
		assert(!options.shell);
		const child = new EventEmitter();
		child.stdout = Readable.from(cached ? tracked : others, { objectMode: false });
		child.stdout.once("end", () => child.emit("close", exit));
		return child;
	};
}

(async () => {
	const { auditSources } = await import("../scripts/release-audit.mjs");
	const clean = { retained: false, generated: false, privateMarker: false, shellEnabled: false, stringExec: false };
	assert.deepEqual(await auditSources(git(["README.md\0LICENSE\0"]), () => "public"), clean);

	const count = 12000;
	let bytes = 0, produced = 0, reads = 0;
	function* large() {
		for (let i = 0; i < count; i++) {
			const name = "docs/" + "long-path-".repeat(10) + i + ".md\0";
			bytes += Buffer.byteLength(name);
			produced++;
			yield Buffer.from(name);
		}
	}
	const result = await auditSources(git(large()), name => {
		if (!reads) assert(produced < count, "start auditing before Git has enumerated all files");
		assert(name.endsWith("-" + reads + ".md"));
		reads++;
		return "ok";
	});
	assert(bytes > 1024 * 1024);
	assert.equal(reads, count);
	assert.deepEqual(result, clean);

	const name = "资料/说明\n文件.md";
	const file = Buffer.from(name + "\0");
	const paths = [file.subarray(0,1), file.subarray(1,5), file.subarray(5), "new.js\0new.cjs\0"];
	const untracked = await auditSources(git([], paths), path => {
		if (path === name) return "paper-" + "knowledge-base";
		if (path === "new.js") return "shell" + ": true";
		if (path === "new.cjs") return "child_" + "process" + ".exec(";
		assert.fail("Unexpected filename");
	});
	assert.deepEqual(untracked, { ...clean, privateMarker: true, shellEnabled: true, stringExec: true });
	const local = ".agent-trash/retained.bin\0.agent-trash/sample.md\0";
	const noRead = () => assert.fail("retained files must not be read");
	assert.deepEqual(await auditSources(git([], [local]), noRead), clean);
	assert.deepEqual(await auditSources(git([local]), noRead), { ...clean, retained: true });
	for (const path of ["main.js", "data.json"]) {
		assert.deepEqual(await auditSources(git([path + "\0"]), () => ""), { ...clean, generated: true });
	}
	await assert.rejects(auditSources(git(["truncated.ts"])), /Incomplete Git file list/);
	await assert.rejects(auditSources(git([], [], 1)), /Incomplete Git file list/);
	console.log("RELEASE_AUDIT_OK (" + bytes + " bytes, " + reads + " paths, untracked sources, retained files and failed Git)");
})().catch(error => { console.error(error); process.exitCode = 1; });
