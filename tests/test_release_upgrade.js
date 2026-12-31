"use strict";
// Explicit integration test. Supply the published assets, never a user's plugin directory.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const loadInstalledPlugin = require("./installed-plugin.cjs");

const repo = path.resolve(__dirname, "..");
const baseline = "0.94.2";
const expected = {
	"main.js": "944dbc17531f941cf3a586d0ff26bab58f47a20c55cf01ad1647869c7cd6017f",
	"manifest.json": "dd5bc4a4a54c5d8721f6f63578e30447aac5f145bdfcafc821626324f421059f",
	"styles.css": "7f0d81af08aa39ee952a3c38a6b86645ad4322c19207474cefeb095420c3d529",
};
const files = Object.keys(expected);
const config = ".obsidian";
const source = "papers/sample.md";
const question = "Which observations are independent?";
const answer = "The first and third observations are independent.";
const draft = "Revisit the third observation.";

function assets(directory, verify) {
	return files.map(name => {
		const bytes = fs.readFileSync(path.join(directory, name));
		if (verify) assert.equal(createHash("sha256").update(bytes).digest("hex"), expected[name], "Unexpected " + baseline + " asset " + name);
		return [name, bytes];
	});
}

function install(root, bundle, upgrade = false) {
	const dir = path.join(root, config, "plugins", "research-agent-reader");
	if (!upgrade) fs.mkdirSync(dir, { recursive: true });
	for (const [name, bytes] of bundle) fs.writeFileSync(path.join(dir, name), bytes, { flag: upgrade ? "w" : "wx" });
	if (!upgrade) assert.deepEqual(fs.readdirSync(dir).sort(), files);
}

async function open(root, fresh) {
	const { plugin, directory, TFile } = loadInstalledPlugin(root, config);
	assert.equal(plugin.manifest.id, "research-agent-reader");
	await plugin.loadSettings();
	assert.equal(plugin.readingPluginDirectory(), directory);
	assert.deepEqual(plugin.settings.providerProfiles, []);
	const file = Object.assign(new TFile(), { path: source, basename: "sample", extension: "md" });
	const exists = () => fs.existsSync(path.join(root, source));
	Object.assign(plugin.app.vault, {
		getMarkdownFiles: () => exists() ? [file] : [],
		getAbstractFileByPath: name => name === source && exists() ? file : null,
		read: async f => { assert.equal(f, file); return fs.readFileSync(path.join(root, source), "utf8"); },
	});
	plugin.app.metadataCache.getFileCache = () => null;
	if (fresh) {
		const library = await plugin.inspectPaperLibrary();
		assert(library.complete);
		assert.deepEqual(library.papers, []);
		assert.deepEqual(await plugin.getTopicLearning().store.list(), []);
	}
	return plugin;
}

async function seed(plugin, root) {
	plugin.settings.mineruReaderBilingualSplitRatio = 0.63;
	await plugin.saveSettings();
	fs.mkdirSync(path.join(root, "papers"), { recursive: true });
	fs.writeFileSync(path.join(root, source), "# Sample\n\nThree observations.\n", { flag: "wx" });
	const reading = plugin.getReadingWorkspace();
	const session = await reading.create("article", source, "", "");
	await reading.repository.transact(session, s => { s.ui.drafts.main = draft; });
	await reading.dispose();

	const topics = plugin.getTopicLearning(), study = plugin.getTopicStudy();
	const rev = await topics.create({ topic: "Evidence", goal: question, background: "" });
	const id = rev.session.id;
	const plan = await topics.editPlan(id, rev.digest, { version: 1, modules: [
		{ id: "unit-a", title: "Evidence", question, objective: "Identify observations", prerequisites: [] },
		{ id: "unit-b", title: "Analysis", question: "How do the observations relate?", objective: "Compare observations", prerequisites: ["unit-a"] },
	] });
	const confirmed = await topics.confirmPlan(id, plan.digest);
	const route = await study.start(id, confirmed.digest);
	await study.generate(id, route, (await study.get(id, route)).head, { kind: "next" }, () => ({
		name: "Mock", model: "offline", complete: async () => JSON.stringify({ title: "Independence", content: answer }),
	}));
	const state = await study.get(id, route);
	assert.equal(state.nodes[0].status, "done");
	await study.mark(id, route, state.head, state.nodes[0].id, "question");
	const head = (await study.get(id, route)).head;
	await study.dispose();
	return { session, id, route, revision: confirmed.digest, head };
}

async function reopen(plugin, history) {
	assert.equal(plugin.settings.mineruReaderBilingualSplitRatio, 0.63);
	const reading = plugin.getReadingWorkspace();
	const result = await reading.open("article", source, "", "");
	assert.equal(result.created, false);
	assert.equal(result.id, history.session);
	assert.equal(reading.repository.get(result.id).ui.drafts.main, draft);
	await reading.dispose();
	const rev = await plugin.getTopicLearning().get(history.id, history.revision);
	assert.equal(rev.session.intent.goal, question);
	const study = plugin.getTopicStudy();
	const state = await study.get(history.id, history.route, history.head);
	assert.equal(state.nodes.length, 1);
	assert.equal(state.nodes[0].content, answer);
	assert.equal(state.nodes[0].understanding.state, "question");
	await study.dispose();
}

(async () => {
	assert(process.argv[2], "Usage: pnpm test:upgrade <directory with the three published " + baseline + " assets>");
	const previous = assets(process.argv[2], true), current = assets(repo, false);
	const parent = path.join(fs.realpathSync(repo), ".agent-trash");
	fs.mkdirSync(parent, { recursive: true });
	assert.equal(fs.realpathSync(parent), parent);
	const sandbox = fs.mkdtempSync(path.join(parent, "release-upgrade-"));
	const old = path.join(sandbox, "upgrade"), clean = path.join(sandbox, "candidate");
	console.log("Retained isolated fixtures:", sandbox);
	install(old, previous);
	const trial = await open(old, true);
	assert.equal(trial.manifest.version, baseline);
	const history = await seed(trial, old);
	await reopen(await open(old, false), history);
	install(clean, current);
	const fresh = await open(clean, true);
	const identity = fresh.getBuildIdentity();
	assert(identity.includes(fresh.manifest.version));
	const candidateHistory = await seed(fresh, clean);
	await reopen(await open(clean, false), candidateHistory);
	install(old, current, true);
	const upgraded = await open(old, false);
	assert.equal(upgraded.getBuildIdentity(), identity);
	await reopen(upgraded, history);
	await reopen(await open(old, false), history);
	console.log("RELEASE_UPGRADE_OK", baseline, "->", identity, "(fresh installs, settings, reading draft, topic answer and mark, second reopen)");
})().catch(error => { console.error(error); process.exitCode = 1; });
