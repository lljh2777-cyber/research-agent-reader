"use strict";

const { spawnSync } = require("child_process");
const path = require("path");

const projectRoot = path.resolve(__dirname, "..");
const commands = [
	[process.execPath, ["tests/test_cli_evidence_scope.js"]],
	[process.execPath, ["tests/test_annotation_cli_discovery.js"]],
	[process.execPath, ["tests/test_cli_text.js"]],
	[process.execPath, ["tests/test_cli_evidence_guard.js"]],
	[process.execPath, ["tests/test_cli_grounded_explanation.js"]],
	[process.execPath, ["tests/test_codebuddy_annotations.js"]],
	[process.execPath, ["tests/test_qoder_annotations.js"]],
	[process.execPath, ["tests/test_opencode_annotations.js"]],
	[process.execPath, ["tests/test_settings_navigation.js"]],
	[process.execPath, ["tests/test_settings_file.js"]],
	[process.execPath, ["--test", "tests/test_portable_install.js"]],
	[process.execPath, ["tests/test_library_reader.js"]],
	[process.execPath, ["tests/test_reader_preferences.js"]],
	[process.execPath, ["tests/test_manual_split_reading.js"]],
	[process.execPath, ["tests/test_reading_file_tree.js"]],
	[process.execPath, ["tests/test_split_swap.js"]],
	[process.execPath, ["tests/run_reading_tests.js"]],
	[process.execPath, ["tests/test_bilingual_document.js"]],
	[process.execPath, ["tests/test_bilingual_rendering.js"]],
	[process.execPath, ["tests/test_bilingual_navigation.js"]],
	[process.execPath, ["tests/test_bilingual_position.js"]],
	[process.execPath, ["tests/test_bilingual_sentences.js"]],
	[process.execPath, ["tests/test_bilingual_paragraph_hover.js"]],
	[process.execPath, ["tests/test_reading_note_properties.js"]],
	[process.execPath, ["tests/test_bilingual_annotations.js"]],
	[process.execPath, ["tests/test_release_metadata.js"]],
	[process.execPath, ["tests/test_dashboard_providers.js"]],
	[process.execPath, ["tests/test_provider_stream_results.js"]],
	[process.execPath, ["tests/test_dashboard_direct_api_boundary.js"]],
	[process.execPath, ["tests/test_vault_context.js"]],
	[process.execPath, ["tests/test_dashboard_query_view.js"]],
	[process.execPath, ["tests/test_query_submission.js"]],
	[process.execPath, ["tests/test_dashboard_annotations.js"]],
	[process.execPath, ["tests/test_annotation_editor_lifecycle.js"]],
	[process.execPath, ["tests/test_annotation_web_search.js"]],
	[process.execPath, ["tests/test_annotation_source_integrity.js"]],
	[process.execPath, ["tests/test_linked_annotations.js"]],
	[process.execPath, ["tests/test_annotation_color_clear.js"]],
	[process.execPath, ["tests/test_dashboard_obsidian_cli.js"]],
	[process.execPath, ["tests/test_dashboard_markdown_reader.js"]],
	[process.execPath, ["tests/test_dashboard_paper_actions.js"]],
	[process.execPath, ["tests/test_agent_loop.js"]],
	[process.execPath, ["tests/test_agent_ingest_evidence.js"]],
	[process.execPath, ["tests/test_safe_markdown.js"]],
	[process.execPath, ["tests/test_mineru_atomic_publish.js"]],
	[process.execPath, ["tests/test_mineru_process.js"]],
	[process.execPath, ["tests/test_mineru_package_limits.js"]],
	[process.execPath, ["tests/test_mineru_pdf_limits.js"]],
	[process.execPath, ["tests/test_task_output_persistence.js"]],
	[process.execPath, ["tests/test_query_answer_file.js"]],
	[process.execPath, ["--unhandled-rejections=strict", "--test", "tests/test_query_answer_read.js"]],
	[process.execPath, ["--unhandled-rejections=strict", "--test", "tests/test_query_answer_cleanup.js"]],
	[process.execPath, ["tests/test_vault_tree_reconcile.js"]],
	[process.execPath, ["tests/test_dashboard_vault_lint.js"]],
	[process.execPath, ["tests/test_public_runtime_boundary.js"]],
	[process.execPath, ["tests/test_dashboard_mineru_reader.js"]],
];

for (const [command, args] of commands) {
	const result = spawnSync(command, args, {
		cwd: projectRoot,
		encoding: "utf8",
		stdio: "inherit",
		windowsHide: true,
	});
	if (result.error) {
		console.error(result.error.message);
		process.exit(1);
	}
	if (result.status !== 0) process.exit(result.status || 1);
}

console.log("AGENT_DASHBOARD_ALL_TESTS_OK");
