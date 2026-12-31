"use strict";
const fs = require("node:fs/promises"), path = require("node:path");
const load = require("./load-storage-validator.cjs");

function documentKind(p, noteRoot) {
	if (!p.endsWith(".md") || p.split("/").some(s => s.startsWith("."))) return;
	const api = load();
	if (api.isArticleAnnotationPath(p) || [noteRoot, "wiki"].some(root => p.startsWith(root + "/annotations/"))) return "annotation";
	if (!api.isQaNote(p, noteRoot)) return;
	if ([noteRoot, "wiki"].some(root => p.startsWith(root + "/qa/answer-excerpts/"))) {
		return api.validAnswerExcerptPath(p, noteRoot) ? "answer-excerpt" : "invalid-answer-path";
	}
	return "qa";
}

// Only read known fields in generated frontmatter, never scan arbitrary prose for paths.
function describeDocument(p, kind, bytes) {
	const refs = [], add = (field, target, scope = "vault") => refs.push({ field, target, scope, planned: false });
	const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	if (kind === "answer-excerpt") {
		const ref = load().readAnswerExcerpt(text, p).record.answer.ref;
		if (ref.kind === "reading") add("answer.ref.sessionId", ref.sessionId, "session");
		else add("answer.ref.route", "topic-learning-dialogues/" + ref.topicId + "/" + ref.route, "plugin-directory");
		return { refs, invalid: false, format: kind };
	}
	const fm = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1] || "";
	function field(key, frontmatter = fm) {
		const value = new RegExp("^" + key + ":[ \\t]*(.+)$", "m").exec(frontmatter)?.[1]?.trim();
		if (value?.startsWith('"') || value?.startsWith("[")) { try { return JSON.parse(value); } catch { return; } }
		return value?.replace(/^'(.*)'$/, "$1");
	}
	if (kind === "annotation") {
		if (field("annotation_schema") === "2") {
			const source = /^source:\s*\r?\n((?:[ \t]+.+(?:\r?\n|$))+)/m.exec(fm)?.[1] || "";
			const target = field("[ \\t]+path", source);
			if (typeof target === "string" && target) add("source.path", target);
			return { refs, invalid: !refs.length, format: "legacy-annotation" };
		}
		const { records, errors } = load().readAnnotationRecords(text, p);
		for (const [i, r] of records.entries()) add("records[" + i + "].sourcePath", r.sourcePath);
		return { refs, invalid: !!errors.length || !records.length, format: "annotation" };
	}
	const topic = field("topic_session"), reading = field("reading_session"), route = field("topic_route_digest");
	const hasTopic = /^(?:topic_session|topic_route_digest):/m.test(fm) || field("type") === "topic-learning-record";
	const hasReading = /^reading_session:/m.test(fm);
	if (!hasTopic && !hasReading) return { refs, invalid: false, format: "other-qa" };
	let invalid = hasTopic && hasReading;
	if (hasTopic && /^t-[a-f0-9-]{36}$/.test(topic)) {
		add("topic_session", "topic-learning-sessions/" + topic, "plugin-directory");
		if (/^[a-f0-9]{64}$/.test(route)) add("topic_route_digest", "topic-learning-dialogues/" + topic + "/" + route, "plugin-directory");
		else invalid = true;
	} else if (hasTopic) invalid = true;
	if (hasReading) {
		if (/^r-[a-f0-9-]{36}$/.test(reading)) add("reading_session", reading, "session");
		else invalid = true;
	}
	const notes = field("related_notes");
	if (/^related_notes:/m.test(fm)) {
		if (!Array.isArray(notes)) invalid = true;
		else notes.forEach((target, i) => {
			if (typeof target === "string" && target.trim()) add("related_notes[" + i + "]", target);
			else invalid = true;
		});
	}
	return { refs, invalid, format: "learning-export" };
}

async function scanDocuments({ root, pluginDir, noteRoot, limits, portable, inspectAbsolute, readStable, issue, enqueue, watch }) {
	const documents = [];
	let visited = 0;
	const fail = code => { throw Object.assign(new Error(code), { code }); };
	async function visit(relative, depth) {
		if (depth > limits.depth) fail("VAULT_DEPTH_LIMIT");
		const absolute = path.join(root, relative);
		watch(relative, await inspectAbsolute(absolute));
		const entries = [];
		for await (const item of await fs.opendir(absolute)) {
			if (++visited > limits.entries) fail("VAULT_ENTRY_LIMIT");
			if (!item.name.startsWith(".")) entries.push(item);
		}
		for (const item of entries.sort((a, b) => a.name.localeCompare(b.name))) {
			const p = relative ? relative + "/" + item.name : item.name;
			if (p === pluginDir) continue;
			if (item.isSymbolicLink()) { issue("LINK_OR_SPECIAL_PATH", p, "vault"); continue; }
			if (item.isDirectory()) { await visit(p, depth + 1); continue; }
			const kind = documentKind(p, noteRoot);
			if (!kind) continue;
			if (!portable(p) || kind === "invalid-answer-path") { issue("INVALID_DOCUMENT_PATH", p, "vault"); continue; }
			try {
				const stat = await inspectAbsolute(path.join(root, p));
				watch(p, stat);
				const entry = { path: p, kind, size: stat.size, mtimeMs: stat.mtimeMs };
				const description = describeDocument(p, kind, await readStable(p, stat, root));
				if (description.invalid) issue("INVALID_VAULT_DOCUMENT", p, "vault");
				if (description.format === "other-qa") continue;
				entry.kind = description.format;
				for (const ref of description.refs) enqueue("vault:" + p, ref);
				documents.push(entry);
			} catch (e) {
				if (e.code === "REFERENCE_LIMIT" || e.code === "READ_BUDGET_EXCEEDED") throw e;
				issue("DOCUMENT_UNREADABLE", p, "vault");
			}
		}
	}
	try { await visit("", 0); } catch (e) {
		issue(["VAULT_DEPTH_LIMIT", "VAULT_ENTRY_LIMIT", "REFERENCE_LIMIT", "READ_BUDGET_EXCEEDED"].includes(e.code) ? e.code : "VAULT_SCAN_FAILED", "", "vault");
	}
	return documents;
}
module.exports = { scanDocuments, describeDocument, documentKind };
