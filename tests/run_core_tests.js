"use strict";

const { spawnSync } = require("node:child_process");
const path = require("node:path");

// Offline, in-memory regression tests. Keep host QA and performance fixtures separate.
const tests = [
	"tests/test_library_reader.js",
	"tests/test_library_management.js",
	"tests/test_library_browser.js",
	"tests/test_library_projection.js",
	"tests/test_library_mineru_origin.js",
	"tests/test_library_reading_state.js",
	"tests/test_library_primary_note.js",
	"tests/test_paper_records.js",
	"tests/test_paper_entry.js",
	"tests/test_pdf_excerpts.js",
	"tests/test_reading_evidence_scope.js",
	"tests/test_knowledge_retrieval.js",
	"tests/test_retrieval_checkpoints.js",
	"tests/test_knowledge_evidence.js",
	"tests/test_dashboard_workbench.js",
	"tests/test_reader_handoff.js",
	"tests/test_legacy_query_history.js",
	"tests/test_question_status.js",
	"tests/test_reading_export.js",
	"tests/test_reading_outcomes.js",
	"tests/test_assistant_actions.js",
	"tests/test_knowledge_pages.js",
	"tests/test_curation_writer.js",
	"tests/test_answer_excerpts.js",
	"tests/test_saved_content.js",
	"tests/test_pending_center.js",
	"tests/test_storage_restore.js",
	"tests/test_dashboard_summary.js",
	"tests/test_topic_learning.js",
	"tests/test_topic_workspace.js",
	"tests/test_topic_study.js",
	"tests/test_topic_teaching_versions.js",
	"tests/test_topic_records.js",
	"tests/test_topic_stage1_entry.js",
	"tests/test_topic_stage2_map.js",
	"tests/test_topic_stage3_retrieval.js",
	"tests/test_topic_stage4_streaming.js",
];
for (const file of tests) {
	const result = spawnSync(process.execPath, [file], {
		cwd: path.resolve(__dirname, ".."), stdio: "inherit", windowsHide: true,
	});
	if (result.error) throw result.error;
	if (result.status !== 0) process.exit(result.status || 1);
}
console.log(`CORE_TESTS_OK (${tests.length} scripts)`);
