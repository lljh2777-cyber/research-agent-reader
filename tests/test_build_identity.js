"use strict";
// Exercise the production footer and the diagnostics UI in memory, without changing the installed plugin.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const esbuild = require("esbuild");
const { loadReading } = require("./reading-test-helpers");
const root = path.resolve(__dirname, "..");

(async () => {
	const { buildIdentity, footer, revisionInfo, stampBundle } = await import("../scripts/build-identity.mjs");
	const version = "1.2.3", manifest = JSON.stringify({ version });
	const revision = "ab".repeat(20), git = { revision, clean: true };
	const env = { GITHUB_ACTIONS: "true", GITHUB_EVENT_NAME: "push", GITHUB_REF: "refs/tags/1.2.3",
		GITHUB_REF_NAME: version, GITHUB_SHA: revision, GITHUB_TOKEN: "fixture-private-value" };
	const identify = (state = git, vars = env, watch = false) => buildIdentity("app", manifest, "css", state, watch, vars);
	assert.match(identify(), /^Research Agent Reader 1\.2\.3 · 标签构建 · abababababab · [0-9a-f]{12}$/);
	assert.match(identify({}, env), /源码构建 · [0-9a-f]{12}$/);
	assert.match(identify(git, {}), /开发构建/);
	assert.match(identify(git, env, true), /开发构建/);
	assert.match(identify({ ...git, clean: false }), /含本地改动/);
	for (const key of ["GITHUB_ACTIONS", "GITHUB_EVENT_NAME", "GITHUB_REF", "GITHUB_REF_NAME", "GITHUB_SHA"]) {
		const id = identify(git, { ...env, [key]: "fixture-private-value" });
		assert.match(id, /开发构建/);
		assert(!id.includes("fixture-private-value"));
	}
	assert.notEqual(buildIdentity("app2", manifest, "css", git, false, env), identify());
	assert.notEqual(buildIdentity("app", manifest, "css2", git, false, env), identify());
	assert.throws(() => buildIdentity("app", '{"version":"private/path"}', "css", git, false, env), /version/);
	assert.deepEqual(revisionInfo(__dirname, () => assert.fail("Source archive must not use an ancestor repository")), {});
	if (fs.existsSync(path.join(root, ".git"))) {
		assert.deepEqual(revisionInfo(root, () => ({ status: null })), {});
		assert.deepEqual(revisionInfo(root, () => ({ status: 0, stdout: "invalid/path" })), {});
		const state = revisionInfo(root, (_, args) => {
			if (args[0] === "rev-parse") return { status: 0, stdout: revision + "\n" };
			assert(args.includes("--") && args.includes("src") && !args.includes("AGENTS.md"));
			return { status: 0, stdout: " M src/fixture-private-value.ts" };
		});
		assert.deepEqual(state, { revision, clean: false });
	}

	const buttons = new Map(), descriptions = new Map();
	class Setting {
		setName(name) { this.name = name; return this; }
		setDesc(text) { descriptions.set(this.name, text); return this; }
		addButton(init) {
			init({ setButtonText(text) { this.text = text; return this; }, setWarning() { return this; },
				setDisabled() { return this; }, onClick(callback) { buttons.set(this.text, callback); } });
			return this;
		}
		addText() { return this; }
		addDropdown() { return this; }
	}
	const obsidian = new Proxy({ Setting }, { get: (obj,key) => obj[key] || class {} });
	const entry = path.join(root, "src/main.ts");
	const { outputFiles: [bundle] } = esbuild.buildSync({
		entryPoints: [entry], write: false, bundle: true, platform: "node", format: "cjs", minify: true,
		external: ["obsidian", "electron", "@codemirror/state", "@codemirror/view"], loader: { ".md": "text" }, footer: { js: footer },
	});
	const loaded = new Module(entry, module);
	loaded.require = name => name === "obsidian" ? obsidian : name === "electron" ? {} : require(name);
	loaded._compile(stampBundle(root, bundle, false), entry);
	const plugin = Object.assign(Object.create(loaded.exports.prototype), {
		manifest: { version: "different-installed-manifest" }, getQuerySessions: () => [], settings: {
			providerProfiles: [], codexExecutable: "", claudeExecutable: "", openCodeExecutable: "",
			mineruExecutable: "", obsidianCliExecutable: "",
		},
	});
	const actual = plugin.getBuildIdentity();
	assert(actual.startsWith("Research Agent Reader " + require("../manifest.json").version + " · "));
	assert.match(actual, / · [0-9a-f]{12}$/);
	assert.equal(plugin.buildDiagnosticsSummary().split("\n")[0], actual);

	const { searchSettings } = loadReading("settings/navigation.ts");
	for (const term of ["插件版本", "复制构建标识", "build"])
		assert(searchSettings(term).some(hit => hit.entry.page === "data" && hit.label === "构建标识"));
	const { AgentDashboardSettingTab } = loadReading("settings/settings-tab.ts", { obsidian, electron: {} });
	const tab = Object.assign(Object.create(AgentDashboardSettingTab.prototype), { plugin, createSettingsPageHeader() {}, createSettingsDisclosure() {} });
	tab.renderDataSettings({});
	assert.equal(descriptions.get("构建标识"), actual);
	let copied;
	Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText(value) { copied = value; } } } });
	await buttons.get("复制构建标识")();
	assert.equal(copied, actual);
	console.log("BUILD_IDENTITY_OK (tag, development, source archive, fingerprint, diagnostics and copy)");
})().catch(error => { console.error(error); process.exitCode = 1; });
