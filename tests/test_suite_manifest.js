"use strict";
const assert = require("node:assert/strict");
const { groups, profiles, exceptions, checkManifest, scriptsFor, runTests } = require("./test-manifest.cjs");

checkManifest();
const all = Object.values(groups).flat();
const required = scriptsFor("ci"), offline = scriptsFor("offline");
assert.equal(required[0], "test_suite_manifest.js");
for (const profile of Object.keys(profiles)) {
	const scripts = scriptsFor(profile);
	assert.equal(new Set(scripts).size, scripts.length, profile + " launches a test twice");
	assert(scripts.every(name => required.includes(name)), profile + " omitted from CI");
}
for (const group of Object.keys(exceptions)) assert(!profiles.ci.includes(group), group + " must be opt-in");
assert.throws(() => checkManifest(groups, [...all, "test_new_case.js"]), /Unlisted: test_new_case.js/);
assert.throws(() => checkManifest(groups, [...all, "obsidian-new-test.cjs"]), /Unlisted: obsidian-new-test.cjs/);
assert.throws(() => checkManifest(groups, all.slice(1)), /Missing: test_suite_manifest.js/);
assert.throws(() => checkManifest({ ...groups, shared: [all[0]] }, all), /Duplicate: test_suite_manifest.js/);
assert.throws(() => checkManifest({ ...groups, other: [] }, all), /Unclassified group/);
assert.throws(() => checkManifest({ ...groups, core: ["obsidian-check.js"] }, all), /Unsafe automatic entry/);

// Inject failures at the actual dispatcher boundary without launching any integration test.
for (const name of ["topic_stage1_entry", "topic_stage3_retrieval", "library_management", "legacy_annotation_migration",
	"clipper_directory", "reading_evidence_scope", "knowledge_retrieval", "fulltext_acquisition", "jats_intake",
	"curation_service", "storage_restore", "release_audit", "build_identity", "trial_workflow",
	"reader_handoff", "dashboard_workbench", "library_reader", "legacy_query_history", "saved_content", "topic_records"]) {
	const file = "test_" + name + ".js";
	assert(offline.includes(file), file + " must remain an offline gate");
	const seen = [];
	const code = runTests("ci", (_, args) => {
		seen.push(args.at(-1));
		return { status: args.at(-1) === "tests/" + file ? 17 : 0 };
	});
	assert.equal(code, 17, file);
	assert.equal(seen.at(-1), "tests/" + file, "a failed gate must stop verification");
}
assert.equal(runTests("core", () => ({ status: null, signal: "SIGTERM" })), 1);
assert.throws(() => runTests("core", () => ({ error: Error("spawn failure") })), /spawn failure/);
console.log(`SUITE_MANIFEST_OK (${all.length} entries; ${required.length} CI, including ${offline.length} offline; ${all.length - required.length} opt-in)`);
