/** Labels and destinations only. Searching never needs to construct a settings form. */
export type SettingsCategory = "reading" | "knowledge" | "connections" | "system";
export type SettingsPage = "reader" | "library" | "direct-api" | "data" | "annotations"
	| "fulltext" | "mineru" | "retrieval" | "codex" | "claude" | "opencode" | "tasks" | "runtime" | "obsidian-cli";

export const SETTINGS_CATEGORIES: Array<{ id: SettingsCategory; label: string; page: SettingsPage }> = [
	{ id: "reading", label: "阅读与批注", page: "reader" },
	{ id: "knowledge", label: "文献与知识库", page: "library" },
	{ id: "connections", label: "AI 与模型", page: "direct-api" },
	{ id: "system", label: "高级与数据", page: "data" },
];

interface SettingsEntry {
	page: SettingsPage;
	category: SettingsCategory;
	title: string;
	keywords: string;
	/** Visible setting names, optionally followed by search aliases after a pipe. */
	options: string[];
}

export const SETTINGS_ENTRIES: SettingsEntry[] = [
	{ page: "reader", category: "reading", title: "阅读与批注", keywords: "PDF Markdown 英文 中文 双语 阅读器", options: [
		"默认 PDF 缩放", "双语双栏默认联动|滚动 同步", "进入双栏时的组合", "双语英文栏宽度", "Markdown 栏宽度", "原始 PDF 跟随正文页",
		"图片与图注跟随正文图", "默认显示版面框", "PDF 渲染质量", "摘录颜色含义|色块 高亮", "批注快捷键|划选", "批注解释模型",
	] },
	{ page: "library", category: "knowledge", title: "文献目录", keywords: "入库 管理 扫描 初始化 整理", options: [
		"当前 Obsidian 库", "目录整理|库内文献目录 知识笔记目录 管理文献库", "待处理|需处理 待整理 草稿 待复查", "旧版问答笔记目录", "手动体检", "导出 Wiki 知识页|OKF",
	] },
	{ page: "fulltext", category: "knowledge", title: "开放全文来源", keywords: "DOI PMID PMCID PDF 下载 OA PMC", options: ["启用 Unpaywall 回退", "Unpaywall 联系邮箱|email"] },
	{ page: "mineru", category: "knowledge", title: "MinerU 文献解析", keywords: "PDF OCR article.md Markdown 转换", options: [
		"MinerU 可执行文件", "MinerU API Token|凭据 密钥", "服务类型", "MinerU 私有服务地址", "认证来源", "CLI 可用性检查", "解析模型", "文档语言", "默认附带原 PDF", "扫描件 OCR", "识别公式与表格", "提取超时（秒）", "初步文章 Wiki 来源", "每次确认远程上传",
	] },
	{ page: "retrieval", category: "knowledge", title: "知识笔记检索与索引", keywords: "知识库 向量", options: [
		"检索模式|混合 关键词", "硅基流动凭据|密钥 siliconflow", "检索模型|embedding rerank BGE", "本地向量索引", "片段检索预览",
	] },
	{ page: "direct-api", category: "connections", title: "模型连接", keywords: "Direct API provider AI OpenAI", options: [
		"模型连接|添加连接 配置模型 连接与测试", "默认批注配置|批注 AI 解释 解释这一段 划词解释 选区解释", "全文带读使用的模型|带读本文 带读模型 阅读模型", "主题学习与知识库对话的讲解模型|库内问答使用的模型 跨篇提问 主题模型", "旧版查询侧边栏使用的模型|旧版问答", "配置名称", "供应商类型", "API Key / 凭据|密钥 SecretStorage", "API Base URL|endpoint", "选择模型", "获取可用模型", "模型能力", "视觉输入", "测试连接", "联网搜索", "请求超时", "Direct API 超时（秒）", "Tavily API Key|密钥", "每个搜索词的结果数", "搜索超时（秒）", "最大工具循环轮数", "单轮输出 Token 上限",
	] },
	{ page: "annotations", category: "connections", title: "批注解释参数", keywords: "AI 注释", options: ["默认批注配置", "批注联网|原生搜索", "浅层联网解释", "联网时间上限", "搜索深度", "最大输出 Token"] },
	{ page: "codex", category: "connections", title: "Codex CLI", keywords: "CC Switch OpenAI", options: ["配置来源", "全局默认模型", "全局默认推理强度"] },
	{ page: "claude", category: "connections", title: "Claude Code", keywords: "CC Switch Anthropic", options: ["配置来源", "模型覆盖", "默认推理强度", "查询图片"] },
	{ page: "opencode", category: "connections", title: "OpenCode", keywords: "CC Switch Zen", options: ["配置来源", "默认模型", "模型覆盖", "默认推理强度"] },
	{ page: "data", category: "system", title: "历史与诊断", keywords: "数据 系统", options: ["构建标识|复制构建标识 插件版本 版本号 反馈 build version", "任务历史保留数量", "旧版问答会话保留数量|知识库查询会话保留数量", "每个旧版问答会话保留消息数|每个查询会话保留消息数", "旧版问答历史|查看 导出 Markdown 旧版查询历史", "脱敏诊断", "清理本地历史|任务", "清理旧版问答历史|重置查询历史"] },
	{ page: "tasks", category: "system", title: "任务默认策略", keywords: "Agent 执行 流程", options: ["默认运行方式", "默认执行后端", "模型覆盖", "默认推理强度", "默认速度", "旧版新对话默认检索模式", "旧版新对话默认后端"] },
	{ page: "runtime", category: "system", title: "工具链与运行环境", keywords: "本地 CLI 路径 安装", options: ["可选工具包项目目录|Toolkit", "Python 可执行文件", "Codex 可执行文件", "Claude Code 可执行文件", "OpenCode 可执行文件", "任务超时（分钟）"] },
	{ page: "obsidian-cli", category: "system", title: "Obsidian CLI", keywords: "命令行 外部自动化 调试", options: ["Obsidian CLI 可执行文件", "当前 Vault", "最小连接测试"] },
];

export function searchSettings(query: string): Array<{ entry: SettingsEntry; label: string }> {
	const normalize = (text: string) => text.normalize("NFKC").toLowerCase().trim();
	const terms = normalize(query).split(/\s+/).filter(Boolean);
	if (!terms.length) return [];
	const matches = (text: string) => terms.every(term => normalize(text).includes(term));
	return SETTINGS_ENTRIES.flatMap(entry => {
		const context = entry.title + " " + entry.keywords;
		const rows = entry.options.filter(option => matches(context + " " + option) && terms.some(term => normalize(option).includes(term)));
		if (matches(entry.title) || !rows.length && matches(context)) return [{ entry, label: entry.title }];
		return rows.map(option => ({ entry, label: option.split("|")[0] }));
	});
}
