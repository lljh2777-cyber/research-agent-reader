const assert = require("node:assert/strict");
const { loadReading } = require("./reading-test-helpers");
const { searchSettings } = loadReading("settings/navigation.ts");

const notices = [];
let opened;
class Element {
	constructor() { this.children = []; }
	createEl(tag, options = {}) {
		const child = Object.assign(new Element(), options, { tag });
		this.children.push(child);
		return child;
	}
	createDiv(options) { return this.createEl("div", options); }
	empty() { this.children = []; }
	setText(text) { this.text = text; }
	all() { return [this, ...this.children.flatMap(child => child.all())]; }
}
class Control {
	setValue(value) { this.value = value; return this; }
	addOption() { return this; }
	onChange(fn) { this.change = fn; return this; }
	onClick(fn) { this.click = fn; return this; }
	setButtonText(text) { this.text = text; return this; }
	setWarning() { return this; }
	setDisabled(value) { this.disabled = value; return this; }
}
class Setting {
	constructor(rows) { rows.push(this); }
	setName(name) { this.name = name; return this; }
	setDesc(desc) { this.desc = desc; return this; }
	addButton(fn) { fn(this.button = new Control()); return this; }
	addDropdown(fn) { fn(this.dropdown = new Control()); return this; }
	addText() { return this; }
}
const obsidian = {
	Setting, Plugin: class {}, PluginSettingTab: class { constructor(app) { this.app = app; } },
	Modal: class {
		contentEl = new Element();
		setTitle(text) { this.title = text; }
		open() { this.onOpen(); opened = this.contentEl; }
	},
	ItemView: class {}, Component: class {}, SuggestModal: class {}, FuzzySuggestModal: class {},
	Notice: class { constructor(text) { notices.push(text); } },
};

async function run() {
	const find = query => searchSettings(query).map(row => row.label);
	assert.ok(find("库内问答").some(label => label.includes("主题学习")));
	assert.ok(find("知识库对话").some(label => label.includes("讲解模型")));
	assert.ok(find("重置查询历史").includes("清理旧版问答历史"));
	assert.ok(find("旧版 导出").includes("旧版问答历史"));

	let fullAnswer = "旧回答（完整内容）";
	const mocks = {
		obsidian, electron: {}, "./views/library-management": { ensureLibraryFolder: async () => {} },
		"./runtime/task-output-persistence": { readQueryAnswerFile: async () => fullAnswer },
	};
	const { default: Plugin } = loadReading("plugin.ts", mocks);
	const { AgentDashboardSettingTab } = loadReading("settings/settings-tab.ts", mocks);
	const notes = new Map();
	const app = { vault: {
		getAbstractFileByPath: path => notes.get(path), createFolder: async () => {},
		create: async (path, body) => { notes.set(path, body); return { path }; },
	} };
	const plugin = Object.create(Plugin.prototype);
	plugin.app = app;
	plugin.readingPluginDirectory = () => "memory";
	plugin.settings = { taskHistoryLimit: 20, queryNotesFolder: "wiki/qa", sceneProfiles: { query: "legacy" }, topicDefaultProfileId: "topic" };
	plugin.saveSettings = async () => {};
	const { TopicLearningService } = loadReading("topic-learning/service.ts");
	const { TopicSessionStore } = loadReading("topic-learning/store.ts");
	const files = new Map();
	const store = new TopicSessionStore({
		mkdir: async () => {}, read: async path => files.get(path) ?? null,
		create: async (path, data) => { assert.ok(!files.has(path)); files.set(path, Buffer.from(data)); },
		list: async path => [...files.keys()].filter(key => key.startsWith(path + "/"))
			.map(key => ({ name: key.slice(path.length + 1), directory: false })),
	});
	plugin.topicLearning = new TopicLearningService(store);
	let target;
	plugin.activateLearningSpace = async value => { target = value; };
	await plugin.activateQueryWikiView("主题问题");
	assert.deepEqual(target, { kind: "topic", subject: "主题问题", materials: { mode: "vault", papers: [] } });
	const savedTopic = await plugin.getTopicLearning().createMap(target.subject, target.materials);

	const tab = new AgentDashboardSettingTab(app, plugin);
	tab.createSettingsPageHeader = tab.display = () => {};
	tab.createSettingsDisclosure = el => el;
	const models = [{ id: "other", model: "b", targetKey: "v1" }, { id: "topic", model: "a" }];
	plugin.getTopicModels = () => models.map(m => ({ name: m.id, ...m }));
	const modelChoice = () => { const rows = []; tab.renderTopicModelChoice(rows); return rows[0].dropdown; };
	const stale = modelChoice();
	assert.equal(stale.value, "topic");
	models[0].targetKey = "v2";
	await stale.change("other");
	assert.equal(plugin.settings.topicDefaultProfileId, "topic");
	await modelChoice().change("other");
	assert.equal(plugin.settings.topicDefaultProfileId, "other");
	assert.equal(plugin.settings.sceneProfiles.query, "legacy");
	plugin.saveSettings = async () => { throw Error("模型保存失败"); };
	await modelChoice().change("topic");
	assert.equal(plugin.settings.topicDefaultProfileId, "other");
	plugin.saveSettings = async () => {};
	models.shift();
	assert.equal(modelChoice().value, "", "a missing topic model must not silently select a replacement");

	const legacy = { id: "old", title: "旧会话", messages: [
		{ id: "q", role: "user", content: "旧问题" },
		{ id: "a", role: "assistant", status: "done", content: "旧回答", contentLength: fullAnswer.length, vaultSources: [{ path: "来源.md" }] },
	] };
	const blank = { id: "blank", messages: [] };
	plugin.querySessions = [blank, legacy];
	plugin.activeQuerySessionId = blank.id;
	plugin.makeQuerySession = () => ({ id: "new", messages: [] });
	const cleaned = [];
	plugin.cleanupQueryAnswerFiles = async (_, ids) => { cleaned.push([...ids]); };
	assert.equal(plugin.getQueryNoteFolder(), "wiki/qa");
	await plugin.configureLibraryDirectories({ notes: "笔记", papers: "文献" });
	const settings = () => { const rows = []; tab.renderDataSettings(rows); return name => rows.find(row => row.name === name); };
	const row = settings();
	row("旧版问答历史").button.click();
	const items = opened.all();
	assert.ok(items.some(el => el.text === "旧回答"));
	assert.ok(items.some(el => el.text?.includes("笔记/qa")));
	assert.equal(items.filter(el => el.tag === "option").length, 1);
	assert.ok(!items.some(el => el.tag === "textarea" || el.text?.includes(target.subject)));
	assert.equal(plugin.activeQuerySessionId, blank.id);
	await items.find(el => el.text === "查看完整回答").onclick();
	assert.ok(items.some(el => el.text === fullAnswer));
	assert.equal(legacy.messages[1].content, "旧回答");
	const exportButton = items.find(el => el.tag === "button" && el.text.includes("导出"));
	await exportButton.onclick();
	const [[path, text]] = notes;
	assert.ok(text.includes(fullAnswer));
	assert.match(path, /^笔记\/qa\//);
	assert.match(text, /旧问题[\s\S]+旧回答[\s\S]+\[\[来源\]\]/);
	plugin.settings.queryNotesFolder = "自选\\旧记录\\";
	assert.equal(plugin.getQueryNoteFolder(), "自选/旧记录");
	await exportButton.onclick();
	assert.equal(notes.size, 1, "changed export destination requires a new preview");
	fullAnswer = null;
	const partial = await plugin.saveQueryAnswerNoteWithStatus("old", "a");
	assert.match(partial.path, /^自选\/旧记录\//);
	assert.match(partial.problem, /回答文件不存在/);
	assert.match(notes.get(partial.path), /回答已被截短/);
	for (const folder of ["../x", ".obsidian/data", "C:\\outside", "/root"]) {
		plugin.settings.queryNotesFolder = folder;
		await assert.rejects(plugin.saveQueryAnswerNote("old", "a"));
	}
	assert.equal(notes.size, 2);

	let prompt;
	global.window = { confirm: message => { prompt = message; return false; } };
	const clear = row("清理旧版问答历史").button;
	await clear.click();
	assert.match(prompt, /旧版问答.*1 个会话.*2 条消息.*主题学习/);
	assert.equal(plugin.getQuerySessions().length, 2);
	global.window.confirm = () => true;
	plugin.queryTasks = { forSession: id => id === "old" };
	await clear.click();
	assert.match(notices.at(-1), /正在|进行/);
	plugin.queryTasks = { forSession: () => null };
	plugin.saveSettings = async () => { throw Error("保存失败"); };
	await clear.click();
	assert.equal(plugin.getQuerySessions().length, 2);
	assert.equal(plugin.activeQuerySessionId, blank.id);
	assert.deepEqual(cleaned, []);
	plugin.saveSettings = async () => {};
	await clear.click();
	assert.equal(cleaned.length, 1);
	assert.ok(cleaned[0].includes("old") && !cleaned[0].includes(savedTopic.session.id));
	assert.equal(plugin.getQuerySessions().length, 1);
	assert.equal(plugin.getQuerySessions()[0].messages.length, 0);
	assert.equal(settings()("清理旧版问答历史").button.disabled, true);
	assert.equal(notes.size, 2);
	assert.equal((await store.read(savedTopic.session.id)).current.digest, savedTopic.digest);
	console.log("legacy query history tests passed");
}
run().catch(error => { console.error(error); process.exitCode = 1; });
