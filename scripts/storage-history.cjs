"use strict";

// data.json mixes settings (including credentials) and past work. Only these fields
// belong in a *private*, explicitly requested history copy. Reports use refs/counts.
const array = value => Array.isArray(value) ? value : [];
const pick = (value, keys) => Object.fromEntries(keys.filter(k => ["string", "number", "boolean"].includes(typeof value?.[k])).map(k => [k, value[k]]));
function projectHistory(data) {
	return {
		querySessions: array(data?.querySessions).map(s => ({
			...pick(s, ["id", "title", "createdAt", "updatedAt", "retrievalMode"]),
			messages: array(s?.messages).map(m => ({
				...pick(m, ["id", "role", "content", "contentLength", "status", "createdAt", "outputLimitReached"]),
				vaultSources: array(m?.vaultSources).map(v => pick(v, ["path", "title", "cited"])),
				attachments: array(m?.attachments).map(v => pick(v, ["path", "name", "mimeType", "size", "sourceNotePath"])),
			})),
		})),
		taskRuns: array(data?.taskRuns).map(r => ({
			...pick(r, ["id", "actionId", "label", "status", "startedAt", "finishedAt", "exitCode", "summary", "error", "output", "outputPath", "completionPending", "cleanupPending"]),
			artifacts: { ...pick(r?.artifacts, ["articlePath", "wikiPath"]), filesWritten: array(r?.artifacts?.filesWritten).filter(p => typeof p === "string") },
		})),
	};
}
const queryPath = /^task-output\/query-answers\/query-[a-z0-9-]{1,64}\/message-[a-z0-9-]{1,64}\.md$/;
const runPath = /^task-output\/dashboard-runs\/([A-Za-z0-9][A-Za-z0-9._-]{0,199})\.json$/;
const isOutput = p => queryPath.test(p) || runPath.test(p);
function historyReferences(data) {
	const refs = [];
	const add = (field, target, scope = "vault") => {
		if (typeof target === "string" && target) refs.push({ field, target, scope, planned: false });
	};
	for (const [i, s] of array(data?.querySessions).entries()) for (const [j, m] of array(s?.messages).entries()) {
		const field = "querySessions[" + i + "].messages[" + j + "]";
		for (const [k, v] of array(m?.vaultSources).entries()) add(field + ".vaultSources[" + k + "].path", v?.path);
		for (const [k, v] of array(m?.attachments).entries()) for (const key of ["path", "sourceNotePath"]) add(field + ".attachments[" + k + "]." + key, v?.[key]);
		if (m?.role === "assistant" && m.contentLength > (m.content?.length || 0)) {
			const p = "task-output/query-answers/" + s.id + "/" + m.id + ".md";
			if (queryPath.test(p)) add(field + ".content", p, "plugin");
			else add(field + ".content", "(invalid query id)", "invalid");
		}
	}
	for (const [i, r] of array(data?.taskRuns).entries()) {
		const field = "taskRuns[" + i + "]";
		if (r?.outputPath) {
			if (runPath.exec(r.outputPath)?.[1] === r.id && typeof r.id === "string") add(field + ".outputPath", r.outputPath, "plugin");
			else if (r.outputPath === "tool-library/output/dashboard-runs/" + r.id + ".json") add(field + ".outputPath", r.outputPath, "external-toolkit");
			else add(field + ".outputPath", "(invalid output path)", "invalid");
		}
		for (const key of ["articlePath", "wikiPath"]) add(field + ".artifacts." + key, r?.artifacts?.[key]);
		for (const [k, p] of array(r?.artifacts?.filesWritten).entries()) add(field + ".artifacts.filesWritten[" + k + "]", p);
	}
	return refs;
}
function checkHistory(data, outputs) {
	const issues = [], history = projectHistory(data);
	const invalid = field => issues.push({ field, code: "INVALID_HISTORY_RECORD" });
	if (["querySessions", "taskRuns"].some(k => data?.[k] !== undefined && !Array.isArray(data[k]))) invalid("data.json");
	let messages = 0;
	for (const [i, s] of history.querySessions.entries()) {
		const prefix = "querySessions[" + i + "]";
		if (typeof s.id !== "string" || !Array.isArray(data.querySessions[i]?.messages)) invalid(prefix);
		for (const [j, m] of s.messages.entries()) {
			messages++;
			if (typeof m.id !== "string" || typeof m.content !== "string" || !["user", "assistant"].includes(m.role)) invalid(prefix + ".messages[" + j + "]");
		}
	}
	for (const [i, r] of history.taskRuns.entries()) {
		if (typeof r.id !== "string") invalid("taskRuns[" + i + "]");
		if (r.completionPending || r.cleanupPending) issues.push({ field: "taskRuns[" + i + "]", code: "TASK_PENDING" });
	}
	const expected = new Set();
	for (const ref of historyReferences(history)) {
		if (ref.scope === "invalid") { invalid(ref.field); continue; }
		if (ref.scope !== "plugin") continue;
		expected.add(ref.target);
		const bytes = outputs.get(ref.target);
		if (!bytes) { issues.push({ field: ref.field, target: ref.target, code: "HISTORY_OUTPUT_MISSING" }); continue; }
		try {
			const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
			if (queryPath.test(ref.target)) {
				const [i, j] = ref.field.match(/\d+/g), m = history.querySessions[i].messages[j];
				if (text.length !== m.contentLength || !text.startsWith(m.content)) throw Error();
			} else {
				const value = JSON.parse(text);
				if (bytes.length > 16 * 1024 * 1024 || ![1, 2].includes(Number(value.schema_version)) || value.run_id !== runPath.exec(ref.target)[1] || typeof value.output !== "string") throw Error();
			}
		} catch { issues.push({ field: ref.field, target: ref.target, code: "HISTORY_OUTPUT_INVALID" }); }
	}
	for (const p of outputs.keys()) if (!expected.has(p)) issues.push({ field: p, code: "HISTORY_OUTPUT_UNREFERENCED" });
	return { querySessions: history.querySessions.length, messages, taskRuns: history.taskRuns.length, outputs: outputs.size, issues };
}
module.exports = { projectHistory, historyReferences, isOutput, checkHistory };
