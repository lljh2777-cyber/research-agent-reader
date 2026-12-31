"use strict";
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

// The only host substitutes are the Obsidian API and its external modules.
module.exports = function loadInstalledPlugin(root, configDir) {
	const relative = path.posix.join(configDir, "plugins", "research-agent-reader");
	const directory = path.join(root, relative);
	class FileSystemAdapter { getBasePath() { return root; } }
	class Base {}
	const obsidian = {
		Plugin: Base, Component: Base, ItemView: Base, Modal: Base, PluginSettingTab: Base,
		TFile: class {}, FileSystemAdapter, normalizePath: value => value, parseYaml: JSON.parse,
	};
	const entry = path.join(directory, "main.js"), installed = new Module(entry, module);
	installed.require = id => {
		if (id === "obsidian") return obsidian;
		if (id === "electron") return {};
		if (Module.isBuiltin(id) || ["@codemirror/state", "@codemirror/view"].includes(id)) return require(id);
		throw Error("Undeclared runtime dependency: " + id);
	};
	installed.load(entry);
	const plugin = new installed.exports();
	plugin.manifest = { ...JSON.parse(fs.readFileSync(path.join(directory, "manifest.json"), "utf8")), dir: relative };
	plugin.app = { vault: { adapter: new FileSystemAdapter(), configDir, getMarkdownFiles: () => [] }, metadataCache: { resolvedLinks: {} } };
	return { root, plugin, directory, TFile: obsidian.TFile };
};
