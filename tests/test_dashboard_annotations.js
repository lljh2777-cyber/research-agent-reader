"use strict";

const assert = require("assert");
const fs = require("fs");
const Module = require("module");
const path = require("path");

const originalLoad = Module._load;
Module._load = function loadWithObsidianStub(request, parent, isMain) {
	if (request === "obsidian") {
		class Base {}
		return {
			Component: Base,
			FileSystemAdapter: Base,
			ItemView: Base,
			MarkdownRenderer: { render: async () => {} },
			Menu: class {
				addItem() { return this; }
				showAtMouseEvent() {}
			},
			Modal: Base,
			Notice: class {},
			Plugin: Base,
			PluginSettingTab: Base,
			SecretComponent: Base,
			Setting: Base,
			TFile: Base,
			normalizePath: (value) => value,
			requestUrl: async () => ({ status: 200, text: "", json: null, headers: {} }),
			setIcon: () => {},
		};
	}
	return originalLoad.call(this, request, parent, isMain);
};

const pluginRoot = path.resolve(__dirname, "..");
const AgentDashboardPlugin = require(path.join(pluginRoot, "main.js"));
Module._load = originalLoad;

const source = (relativePath) => fs.readFileSync(path.join(pluginRoot, relativePath), "utf8");
const pluginSource = source("src/plugin.ts");
const serviceSource = source("src/annotations/annotation-service.ts");
const popoverSource = source("src/annotations/annotation-popover.ts");
const settingsSource = source("src/settings/settings-tab.ts");
const runtimeSettingsSource = source("src/runtime/settings.ts");
const actionsSource = source("src/actions.ts");
const styles = source("styles.css");

assert.match(actionsSource, /id:\s*"annotation-explain"/);
assert.match(actionsSource, /showInRail:\s*false/);
assert.match(pluginSource, /id:\s*"annotate-selected-text"/);
assert.doesNotMatch(pluginSource, /hotkeys:\s*\[/);
assert.match(pluginSource, /event\.ctrlKey\s*\|\|\s*event\.metaKey/);
assert.match(pluginSource, /event\.shiftKey/);
assert.match(pluginSource, /"mouseover"/);
assert.match(serviceSource, /wiki\/annotations/);
assert.match(serviceSource, /#\^\$\{record\.id\}/);
assert.match(serviceSource, /isTableCell:\s*block\.matches\("td, th"\)/);
assert.ok(
	serviceSource.includes('selection.isTableCell ? "\\\\|" : "|"'),
	"table-cell annotations should escape the wikilink alias separator",
);
assert.match(serviceSource, /settings\.annotationBackendId/);
assert.match(serviceSource, /settings\.annotationMaxTokens/);
assert.match(serviceSource, /paperProfileId/);
assert.match(serviceSource, /createPaperBackend/);
assert.match(serviceSource, /investigatePaper/);
assert.match(serviceSource, /settings\.annotationWebSearchEnabled/);
assert.match(serviceSource, /settings\.annotationWebSearchTimeoutSeconds/);
assert.doesNotMatch(serviceSource, /resolveCliActionExecutionConfig|runVaultAction\(/);
assert.match(source("src/settings/navigation.ts"), /title:\s*"批注解释参数"/);
assert.match(settingsSource, /renderAnnotationSettings/);
assert.match(settingsSource, /批注快捷键/);
assert.match(settingsSource, /打开快捷键设置/);
assert.match(settingsSource, /openTabById\?\.\("hotkeys"\)/);
assert.match(settingsSource, /浅层联网解释/);
assert.match(settingsSource, /联网时间上限/);
assert.match(settingsSource, /浅层（固定）/);
assert.match(settingsSource, /Direct API · \$\{profile\.name\}/);
// Native/Tavily routing and cancellation are exercised in test_annotation_web_search.js.
assert.match(pluginSource, /directApiBoundaryLabel\(profileId: string\): string/);
assert.match(settingsSource, /directApiBoundaryLabel\(profile\.id\)/);
assert.match(settingsSource, /containerEl\.scrollTop = this\.pageScroll\.get\(this\.activePage\)/);
assert.match(settingsSource, /最大输出 Token/);
assert.match(runtimeSettingsSource, /annotationMaxTokens:\s*900/);
assert.match(runtimeSettingsSource, /annotationWebSearchEnabled:\s*false/);
assert.match(runtimeSettingsSource, /annotationWebSearchTimeoutSeconds:\s*30/);
assert.match(runtimeSettingsSource, /claudeConfigSource:\s*"official"/);
assert.match(runtimeSettingsSource, /codexConfigSource:\s*"official"/);
assert.match(pluginSource, /archiveStatus:\s*"pending"/);
assert.match(popoverSource, /归档/);
assert.match(popoverSource, /个人批注/);
assert.match(popoverSource, /AI 解释/);
assert.match(popoverSource, /MarkdownRenderer\.render/);

assert.match(popoverSource, /data-agent-drag-handle/);
assert.match(popoverSource, /header\.addEventListener\("pointerdown"/);
assert.match(popoverSource, /document\.addEventListener\("pointermove"/);
assert.match(popoverSource, /private clampPosition/);
assert.match(popoverSource, /if \(this\.manualPosition\)/);
assert.doesNotMatch(popoverSource, /text:\s*"关闭"/);
assert.match(styles, /a\.internal-link\[data-href\*="\/annotations\/"\]/);
for (const suffix of [".annotations", ".批注", ".annotations.md", ".批注.md"]) {
	assert.ok(styles.includes('[data-href*="' + suffix + '#^ann-"]'), suffix);
}
assert.match(styles, /\.agent-annotation-header[\s\S]*cursor:\s*grab/);
assert.match(styles, /\.agent-annotation-popover\.is-dragging[\s\S]*cursor:\s*grabbing/);

// The reader keeps an always-visible header button; the floating selection
// chip lives at plugin level so it also covers wiki notes in Live Preview.
const readerSource = source("src/views/mineru-reader.ts");
assert.match(readerSource, /agent-dashboard-mineru-annotate-button/);
assert.match(readerSource, /openSelectionAnnotation/);
assert.doesNotMatch(readerSource, /setupAnnotationChip/);
assert.match(pluginSource, /\tasync openSelectionAnnotation\(explanation = false\): Promise<void> \{/);
assert.doesNotMatch(pluginSource, /\tprivate async openSelectionAnnotation/);
assert.match(pluginSource, /showAnnotationChip/);
assert.match(pluginSource, /editorSelectionRect/);
assert.match(pluginSource, /this\.annotationService\?\.canCaptureSelection\(\)/);
assert.match(serviceSource, /canCaptureEditorSelection/);
assert.match(serviceSource, /captureFromEditor/);
assert.match(serviceSource, /posToOffset/);
assert.match(serviceSource, /coordsAtPos/);
assert.match(serviceSource, /getActiveViewOfType\(MarkdownView\)/);
assert.match(styles, /\.agent-dashboard-mineru-annotate-chip \{[\s\S]*?position: fixed;/);
assert.match(styles, /\.agent-dashboard-mineru-annotate-button/);
assert.match(
	source("scripts/prepare-test-vault.mjs"),
	/a floating 批注 chip should appear next to the selection/,
);

const plugin = new AgentDashboardPlugin();
const targets = plugin.parseAnnotationArchiveTargets(
	'完成。\nANNOTATION_ARCHIVE_TARGETS: ["wiki/methods/hi-c", "knowledge-base/wiki/concepts/spatial-proximity.md"]',
);
assert.deepStrictEqual(targets, [
	"wiki/methods/hi-c",
	"wiki/concepts/spatial-proximity",
]);
assert.deepStrictEqual(
	plugin.parseAnnotationArchiveTargets(
		'ANNOTATION_ARCHIVE_TARGETS: ["wiki/sources/not-allowed", "../outside"]',
	),
	[],
);

async function checkAnnotationLinks() {
	class Link {
		constructor(href) { this.dataset = { href }; }
		closest(selector) { return selector === "a.internal-link" ? this : null; }
	}
	global.Element = Link;
	plugin.app = {};
	const opened = [];
	plugin.annotationService = {
		loadAnnotation: async (target, id) => ({ target, id }),
		openAnnotationDocument: async record => opened.push(record),
	};
	for (const [target, handled] of [
		["wiki/annotations/legacy", true],
		["Field work/中文 survey.md.annotations", true],
		["Field work/tide.pdf.批注.md", true],
		["Field work/ordinary", false],
	]) {
		let prevented = false, stopped = false;
		await plugin.handleAnnotationLinkClick({
			target: new Link(target + "#^ann-123"), button: 0, shiftKey: true,
			preventDefault() { prevented = true; }, stopPropagation() { stopped = true; },
		});
		assert.equal(prevented, handled);
		assert.equal(stopped, handled);
	}
	assert.deepEqual(opened, [
		{ target: "wiki/annotations/legacy", id: "ann-123" },
		{ target: "Field work/中文 survey.md.annotations", id: "ann-123" },
		{ target: "Field work/tide.pdf.批注", id: "ann-123" },
	]);
}
checkAnnotationLinks().then(() => console.log("DASHBOARD_ANNOTATIONS_TEST_OK")).catch(error => { console.error(error); process.exitCode = 1; });
