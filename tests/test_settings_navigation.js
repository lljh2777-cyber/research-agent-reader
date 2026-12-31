const assert = require("node:assert/strict");
const { loadReading } = require("./reading-test-helpers");
const { SETTINGS_CATEGORIES, SETTINGS_ENTRIES, searchSettings } = loadReading("settings/navigation.ts");

assert.deepEqual(SETTINGS_CATEGORIES.map(item => item.label), ["阅读与批注", "文献与知识库", "AI 与模型", "高级与数据"]);
assert.equal(SETTINGS_CATEGORIES[0].page, "reader");
for (const category of SETTINGS_CATEGORIES) {
	assert.ok(SETTINGS_ENTRIES.some(entry => entry.page === category.page && entry.category === category.id));
}
for (const [query, page, label] of [
	["缩放", "reader", "默认 PDF 缩放"], ["颜色 含义", "reader", "摘录颜色含义"],
	["Unpaywall 邮箱", "fulltext", "Unpaywall 联系邮箱"], ["库内文献目录", "library", "目录整理"],
	["API key", "direct-api", "API Key / 凭据"], ["导出", "library", "导出 Wiki 知识页"],
	["ＳｉｌｉｃｏｎＦｌｏｗ", "retrieval", "硅基流动凭据"], ["embedding", "retrieval", "检索模型"],
	["Codex 路径", "runtime", "Codex 可执行文件"], ["默认批注配置", "direct-api", "默认批注配置"],
	["待处理", "library", "待处理"], ["需处理", "library", "待处理"], ["连接与测试", "direct-api", "模型连接"],
	["带读本文", "direct-api", "全文带读使用的模型"], ["解释这一段", "direct-api", "默认批注配置"],
	...["主题学习", "讲解模型", "知识库对话", "库内问答"].map(term => [term, "direct-api", "主题学习与知识库对话的讲解模型"]),
]) {
	assert.ok(searchSettings(query).some(hit => hit.entry.page === page && hit.label === label), query);
}
assert.deepEqual(searchSettings("  "), []);
assert.deepEqual(searchSettings("Paper Clipper"), []);
assert.deepEqual(searchSettings("no-such-option-xyz"), []);
console.log("SETTINGS_NAVIGATION_TEST_OK");
