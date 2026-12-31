"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

// Every entry point has one owner. Profiles can share groups without launching the same test twice.
const groups = {
	self: [
		"test_suite_manifest.js",
	],
	core: [
		"test_library_reader.js", "test_library_management.js", "test_library_browser.js",
		"test_library_projection.js", "test_library_mineru_origin.js", "test_library_reading_state.js",
		"test_library_primary_note.js", "test_paper_records.js", "test_paper_entry.js",
		"test_pdf_excerpts.js", "test_reading_evidence_scope.js", "test_knowledge_retrieval.js",
		"test_retrieval_checkpoints.js", "test_knowledge_evidence.js", "test_dashboard_workbench.js",
		"test_reader_handoff.js", "test_legacy_query_history.js", "test_question_status.js",
		"test_assistant_actions.js", "test_knowledge_pages.js", "test_curation_writer.js",
		"test_answer_excerpts.js", "test_saved_content.js", "test_pending_center.js",
		"test_storage_restore.js", "test_dashboard_summary.js", "test_topic_learning.js",
		"test_topic_workspace.js", "test_topic_study.js", "test_topic_teaching_versions.js",
		"test_topic_records.js", "test_topic_stage1_entry.js", "test_topic_stage2_map.js",
		"test_topic_stage3_retrieval.js", "test_topic_stage4_streaming.js",
		"test_legacy_annotation_migration.js", "test_clipper_directory.js", "test_source_intake.js",
		"test_jats_intake.js", "test_fulltext_acquisition.js", "test_knowledge_drafts.js",
		"test_curation_service.js", "test_release_audit.js", "test_build_identity.js", "test_trial_workflow.js",
	],
	shared: [
		"test_reading_export.js", "test_reading_outcomes.js",
	],
	reading: [
		"test_reading_sessions.js", "test_reading_timestamps.js", "test_reading_quotes.js",
		"test_reading_load_issues.js", "test_reading_source_picker.js", "test_reading_domains.js",
		"test_reading_entry.js", "test_reading_quality.js", "test_reading_web.js",
		"test_reading_progress.js", "test_reading_teaching.js", "test_reading_planning.js",
		"test_reading_catalog.js", "test_reading_documents.js", "test_reading_layout.js",
		"test_reading_navigation.js", "test_reading_paper_map.js", "test_reading_inline_guide.js",
		"test_reading_presentation.js", "test_reading_engine.js", "test_reading_paper_agent.js",
		"test_reading_usage.js", "test_reading_backends.js", "test_reading_branches.js",
		"test_reading_export_review.js", "test_reading_integration.js",
	],
	offline: [
		"test_agent_feedback.js", "test_agent_ingest_evidence.js", "test_annotation_cli_discovery.js",
		"test_annotation_color_clear.js", "test_annotation_editor_lifecycle.js",
		"test_annotation_source_integrity.js", "test_annotation_web_search.js",
		"test_answer_excerpt_curation.js", "test_answer_revision_history.js", "test_answer_revisions.js",
		"test_bilingual_annotations.js", "test_bilingual_document.js", "test_bilingual_navigation.js",
		"test_bilingual_paragraph_hover.js", "test_bilingual_position.js", "test_bilingual_rendering.js",
		"test_bilingual_sentences.js", "test_cli_evidence_guard.js", "test_cli_evidence_scope.js",
		"test_cli_grounded_explanation.js", "test_code_reading_quotes.js", "test_code_reading_sessions.js",
		"test_code_reading_source.js", "test_codebuddy_annotations.js", "test_curation_context.js",
		"test_curation_selection.js", "test_dashboard_annotations.js",
		"test_dashboard_direct_api_boundary.js", "test_dashboard_markdown_reader.js",
		"test_dashboard_mineru_reader.js", "test_dashboard_obsidian_cli.js",
		"test_dashboard_paper_actions.js", "test_dashboard_query_view.js", "test_dashboard_vault_lint.js",
		"test_excerpt_curation.js", "test_excerpt_history.js", "test_excerpt_library.js",
		"test_excerpts.js", "test_fulltext_intake_safety.js", "test_fulltext_oa.js",
		"test_fulltext_pmc.js", "test_fulltext_review.js", "test_fulltext_storage.js",
		"test_fulltext_transport.js", "test_ingest_pdf_draft.js", "test_ingest_registration.js",
		"test_ingest_requests.js", "test_ingest_task_lifecycle.js", "test_jats_acquisition.js",
		"test_jats_curation.js", "test_jats_projection.js", "test_jats_reading.js", "test_jats_tex.js",
		"test_jats_wiki.js", "test_knowledge_finder.js", "test_learning_library.js",
		"test_library_code_links.js", "test_linked_annotations.js", "test_local_pdf_intake.js",
		"test_local_pdf_intake_view.js", "test_manual_metadata.js", "test_manual_split_reading.js",
		"test_metadata_intake.js", "test_mineru_pdf_limits.js", "test_opencode_annotations.js",
		"test_paper_continuation.js", "test_paper_intake.js", "test_pdf_excerpt_curation.js",
		"test_production_retrieval_check.js", "test_provider_stream_results.js",
		"test_public_runtime_boundary.js", "test_qoder_annotations.js", "test_reader_preferences.js",
		"test_reader_tab_title.js", "test_reading_assistant.js", "test_reading_file_tree.js",
		"test_reading_note_properties.js", "test_reading_quality_baseline.js", "test_reading_schema.js",
		"test_safe_markdown.js", "test_saved_pdf_processing.js", "test_settings_navigation.js",
		"test_source_agent.js", "test_split_pdf_pane.js", "test_split_swap.js",
		"test_topic_quality_baseline.js", "test_topic_quality_comparison.js",
		"test_vault_tree_reconcile.js",
	],
	fixtures: [
		"test_agent_loop.js", "test_cli_text.js", "test_mineru_atomic_publish.js",
		"test_mineru_package_limits.js", "test_mineru_process.js", "test_portable_install.js",
		"test_query_answer_cleanup.js", "test_query_answer_file.js", "test_query_answer_read.js",
		"test_query_submission.js", "test_release_metadata.js", "test_settings_file.js",
		"test_task_output_persistence.js", "test_vault_context.js",
	],
	loopback: [
		"test_dashboard_providers.js", "test_provider_http_lifecycle.js",
	],
	disk: [
		"test_jats_storage.js", "test_library_compatibility.js", "test_local_pdf_source.js",
		"test_paper_record_storage.js", "test_r3_persistence.js", "test_reading_quality_runner.js",
		"test_source_storage.js", "test_storage_inventory.js", "test_storage_validation.js",
		"test_topic_learning_storage.js", "test_topic_quality_runner.js", "test_topic_study_storage.js",
		"test_trusted_note_create.js",
	],
	benchmark: [
		"test_retrieval_benchmark.js", "test_topic_home_performance.js", "test_topic_study_performance.js",
	],
	upgrade: [
		"test_release_upgrade.js",
	],
	readingDisk: [
		"test_reading_document_lifecycle.js", "test_reading_generation_failures.js",
	],
	live: [
		"obsidian-fulltext-discovery.cjs", "obsidian-fulltext-oa.cjs", "obsidian-fulltext-pmc.cjs",
	],
	paid: [
		"obsidian-bilingual-ai.cjs", "obsidian-code-reading-live.cjs", "obsidian-curation-benchmark.ts",
		"obsidian-knowledge-review.cjs", "obsidian-reading-development.cjs",
	],
	host: [
		"obsidian-annotation-panel.js", "obsidian-annotation-settings.js",
		"obsidian-bilingual-ai-readback.cjs", "obsidian-bilingual-closeout.cjs",
		"obsidian-bilingual-inputs.cjs", "obsidian-bilingual-preview.cjs",
		"obsidian-bilingual-restart.cjs", "obsidian-code-reading.cjs", "obsidian-curation-ui.cjs",
		"obsidian-dashboard-summary.cjs", "obsidian-dashboard-workbench.js",
		"obsidian-fulltext-acquisition.cjs", "obsidian-fulltext-intake.cjs",
		"obsidian-ingest-continuation.cjs", "obsidian-jats-curation.cjs", "obsidian-jats-reading.cjs",
		"obsidian-jats-wiki.cjs", "obsidian-jats.cjs", "obsidian-reading-design.cjs",
		"obsidian-reading-domains.cjs", "obsidian-reading-library.cjs", "obsidian-reading-motion.cjs",
		"obsidian-reading-navigation.cjs", "obsidian-reading-node-selection.cjs",
		"obsidian-reading-outcomes.cjs", "obsidian-reading-progress.cjs", "obsidian-reading-scenario.cjs",
		"obsidian-reading-window.cjs", "obsidian-settings-navigation.js", "obsidian-source-intake.cjs",
		"obsidian-source-picker.cjs",
	],
	hostBench: [
		"benchmark_library.js", "obsidian-reading-long.cjs", "obsidian-topic-performance.cjs",
	],
};
const offline = ["self", "core", "shared", "reading", "offline"];
const profiles = {
	core: ["core", "shared"],
	reading: ["reading", "shared", "readingDisk"],
	offline,
	ci: [...offline, "readingDisk", "fixtures", "loopback"],
};
const exceptions = {
	disk: "Retained filesystem fixtures, symlinks or child processes. Run the relevant storage or quality suite separately.",
	benchmark: "Timing or corpus benchmark. Run explicitly with its fixture options.",
	upgrade: "Requires the exact released assets and the candidate build.",
	host: "Interactive Obsidian test vault required.",
	hostBench: "Long host or large-library benchmark.",
	live: "Live source lookup or document download. Requires explicit network access.",
	paid: "Configured live model or retrieval service. May incur charges.",
};

function scriptsFor(profile) {
	return profiles[profile].flatMap(group => groups[group]);
}

function checkManifest(registry = groups, files = fs.readdirSync(__dirname)) {
	const discovered = new Set(files.filter(name => /^(test_|benchmark_|obsidian-).*\.(?:[cm]?js|ts)$/.test(name)));
	const assigned = new Map(), errors = [];
	for (const [group, names] of Object.entries(registry)) {
		const required = profiles.ci.includes(group);
		if (!required && !Object.hasOwn(exceptions, group)) errors.push("Unclassified group: " + group);
		for (const name of names) {
			if (required && !/^test_[a-z0-9_]+\.js$/.test(name)) errors.push("Unsafe automatic entry: " + name);
			if (assigned.has(name)) errors.push("Duplicate: " + name + " in " + assigned.get(name) + " and " + group);
			if (!discovered.has(name)) errors.push("Missing: " + name);
			assigned.set(name, group);
		}
	}
	for (const name of discovered) if (!assigned.has(name)) errors.push("Unlisted: " + name);
	if (errors.length) throw Error("Update tests/test-manifest.cjs\n" + errors.join("\n"));
}

const flags = {
	"test_portable_install.js": ["--test"],
	"test_query_answer_read.js": ["--unhandled-rejections=strict", "--test"],
	"test_query_answer_cleanup.js": ["--unhandled-rejections=strict", "--test"],
};

function runTests(profile, spawn = spawnSync) {
	for (const name of scriptsFor(profile)) {
		const result = spawn(process.execPath, [...(flags[name] || []), "tests/" + name], {
			cwd: path.resolve(__dirname, ".."), stdio: "inherit", windowsHide: true,
		});
		if (result.error) throw result.error;
		if (result.status !== 0) return result.status || 1;
	}
	return 0;
}

module.exports = { groups, profiles, exceptions, scriptsFor, checkManifest, runTests };
