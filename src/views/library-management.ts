import { App, FuzzySuggestModal, Modal, Notice, type TFile } from "obsidian";
import type AgentDashboardPlugin from "../plugin";
import { libraryDirectories } from "../runtime/library-directories";
import { previewLibraryMoves, applyLibraryMove, libraryDiagnostics } from "../services/library-management";
import { potentialDuplicatePapers, suggestClassification, type ClassificationInput } from "../services/library-classification";
export { ensureLibraryFolder } from "../services/library-management";

export class LibraryManagementModal extends Modal {
	private controller = new AbortController();
	constructor(app: App, private readonly plugin: AgentDashboardPlugin) { super(app); }
	onOpen(): void {
		const root = this.contentEl, current = this.plugin.settings.libraryDirectories;
		this.setTitle("管理文献库");
		const field = (label: string, value?: string) => {
			const el = root.createEl("p").createEl("label", { text: label + "　" });
			const input = el.createEl("input", { type: "text", placeholder: "本库中的文件夹路径" }); input.value = value ?? ""; return input;
		};
		const papers = field("文献目录", current?.papers), notes = field("笔记目录", current?.notes);
		const read = () => libraryDirectories({ papers: papers.value, notes: notes.value });
		const save = root.createEl("button", { text: "使用这些目录" });
		const scan = root.createEl("button", { text: "扫描并预览" });
		const maintain = root.createEl("button", { text: "知识笔记维护" });
		maintain.onclick = () => { this.close(); this.plugin.openKnowledgeMaintenance(); };
		const ai = root.createEl("details");
		ai.createEl("summary", { text: "AI 整理建议" });
		ai.ontoggle = () => {
			if (ai.open && !ai.querySelector("section")) this.renderSuggestions(ai.createEl("section"));
		};
		const status = root.createEl("p", { attr: { role: "status" } }), results = root.createDiv();
		save.onclick = async () => {
			save.disabled = true;
			try { await this.plugin.configureLibraryDirectories(read()); status.setText("目录已就绪，现有文件保留在原位置。"); results.empty(); }
			catch (e) { status.setText(String(e)); } finally { save.disabled = false; }
		};
		scan.onclick = async () => {
			scan.disabled = true; results.empty();
			try {
				const blocked: string[] = [];
				const dirs = read(), moves = previewLibraryMoves(this.app, dirs, blocked);
				const issues = await libraryDiagnostics(this.app, dirs);
				status.setText("可选移动 " + moves.length + " 项，重复或断链 " + issues.length + " 项。");
				if (blocked.length) {
					const details = results.createEl("details");
					details.createEl("summary", { text: `有 ${blocked.length} 条批注保护提示，查看保留原位的原因` });
					details.open = blocked.length === 1;
					for (const reason of blocked) details.createEl("p", { text: reason });
				}
				for (const issue of issues) results.createEl("p", { text: issue });
				const chosen = new Set<typeof moves[number]>();
				for (const item of moves) {
					const line = results.createEl("p").createEl("label"), box = line.createEl("input", { type: "checkbox" });
					line.createSpan({ text: " " + item.kind + "　" + item.from + " → " + item.to + "　引用：" + (item.links.join("、") || "无") });
					box.onchange = () => { if (box.checked) chosen.add(item); else chosen.delete(item); };
				}
				if (moves.length) {
					const apply = results.createEl("button", { text: "移动勾选项" });
					apply.onclick = async () => {
						if (!chosen.size) return;
						if (dirs.papers !== this.plugin.settings.libraryDirectories?.papers || dirs.notes !== this.plugin.settings.libraryDirectories?.notes || JSON.stringify(read()) !== JSON.stringify(dirs)) { new Notice("请先使用所选目录并重新扫描"); return; }
						apply.disabled = scan.disabled = true;
						let count = 0;
						try { for (const move of chosen) { await applyLibraryMove(this.app, dirs, move); count++; } status.setText("已移动 " + count + " 项。"); }
						catch (e) { status.setText("已移动 " + count + " 项。" + String(e)); }
						finally { results.empty(); scan.disabled = false; }
					};
				}
			} catch (e) { status.setText(String(e)); } finally { scan.disabled = false; }
		};
	}
	private renderSuggestions(area: HTMLElement): void {
		const models = this.plugin.getTopicModels(), select = area.createEl("select", { attr: { "aria-label": "整理建议模型" } });
		for (const model of models) select.createEl("option", { value: model.id, text: model.name + " · " + model.model });
		const useExcerpt = area.createEl("label"), includeText = useExcerpt.createEl("input", { type: "checkbox" });
		useExcerpt.createSpan({ text: "笔记归类时附正文前 180 字" });
		const note = area.createEl("button", { text: "选择笔记并建议主题" }), duplicates = area.createEl("button", { text: "本地查找疑似重复书目" });
		const status = area.createEl("p", { attr: { role: "status" } }), pairs = area.createDiv();
		if (!models.length) { status.setText("可在插件设置中连接模型后获取建议。"); note.disabled = true; }
		const signal = this.controller.signal;
		let busy = false;
		const suggest = async (input: ClassificationInput, label: string) => {
			if (busy || signal.aborted) return;
			busy = true; status.setText("正在核对 " + label + "…");
			try {
				const backend = this.plugin.createTopicBackend(select.value);
				const cache = this.plugin.settings.libraryClassificationCache || {};
				const response = await suggestClassification(input, backend, cache, signal);
				if (!response.cached) {
					const entries = Object.entries(this.plugin.settings.libraryClassificationCache || {}).slice(-199);
					this.plugin.settings.libraryClassificationCache = { ...Object.fromEntries(entries), [response.key]: response.text };
					await this.plugin.saveSettings();
				}
				if (!signal.aborted) status.setText(label + " · " + (response.cached ? "已保存的建议" : "AI 建议") + "　" + response.text);
			} catch (e) { if (!signal.aborted) status.setText(String(e)); } finally { busy = false; }
		};
		note.onclick = () => {
			const app = this.app, dir = this.plugin.settings.libraryDirectories?.notes || "wiki";
			const picker = new class extends FuzzySuggestModal<TFile> {
				getItems() { return app.vault.getMarkdownFiles().filter(file => file.path.startsWith(dir + "/") || file.path.startsWith("wiki/")); }
				getItemText(file: TFile) { return file.path; }
				async onChooseItem(file: TFile) {
					try {
						const raw = app.metadataCache.getFileCache(file)?.frontmatter?.title;
						const title = (typeof raw === "string" && raw.trim() || file.basename).slice(0, 350);
						const excerpt = includeText.checked ? (await app.vault.cachedRead(file)).replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "").trim().slice(0, 180) : "";
						await suggest({ kind: "note", title, ...(excerpt ? { excerpt } : {}) }, title);
					} catch (e) { if (!signal.aborted) status.setText(String(e)); }
				}
			}(app);
			picker.setPlaceholder("选择需要归类的笔记"); picker.open();
		};
		duplicates.onclick = async () => {
			duplicates.disabled = true; pairs.empty();
			try {
				const candidates = potentialDuplicatePapers((await this.plugin.inspectPaperLibrary(signal)).papers);
				if (signal.aborted) return;
				status.setText(candidates.length ? "请选择需要 AI 辅助核对的书目对。建议供人工确认。" : "没有发现符合标题、作者或年份线索的疑似重复书目。");
				for (const pair of candidates) {
					const row = pairs.createEl("p");
					for (const item of pair) row.createDiv({ text: [item.title, item.authors.join("、"), item.year].filter(Boolean).join(" · ") });
					const ask = row.createEl("button", { text: "AI 辅助核对" });
					ask.disabled = !models.length; ask.onclick = () => { void suggest({ kind: "pair", papers: pair }, pair[0].title + " / " + pair[1].title); };
				}
			} catch (e) { if (!signal.aborted) status.setText(String(e)); } finally { duplicates.disabled = false; }
		};
	}
	onClose(): void { this.controller.abort(); this.contentEl.empty(); }
}
