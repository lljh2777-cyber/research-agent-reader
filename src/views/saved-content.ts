import { Modal, type App } from "obsidian";
import { ExcerptLibraryService } from "../annotations/excerpt-library";
import type AgentDashboardPlugin from "../plugin";
import { readSavedContent, SAVED_KINDS, verifySavedExport, type SavedItem, type SavedScope } from "../services/saved-content";

export class SavedContentModal extends Modal {
	private readonly abort = new AbortController();
	private opening = false;
	private status!: HTMLElement;
	constructor(app: App, private host: AgentDashboardPlugin, private sourceScope: SavedScope) { super(app); }

	onOpen(): void {
		this.setTitle("已保存内容");
		this.contentEl.createEl("p", { text: this.sourceScope.kind === "paper" ? this.sourceScope.paper.title : this.sourceScope.title });
		this.status = this.contentEl.createEl("p", { text: "正在查找关联内容…", attr: { role: "status" } });
		void this.load().catch(error => { if (!this.abort.signal.aborted) this.status.setText(String(error)); });
	}

	private async load(): Promise<void> {
		const { items, issues } = await readSavedContent(this.app, this.sourceScope, {
			excerpts: new ExcerptLibraryService(this.app), answers: this.host.getAnswerExcerpts(), pages: this.host.getKnowledgePages(),
		}, this.abort.signal);
		if (this.abort.signal.aborted) return;
		this.status.setText(items.length ? "找到 " + items.length + " 条关联内容" : "暂未找到关联内容");
		if (issues.length) {
			const more = this.contentEl.createEl("details");
			more.createEl("summary", { text: "列表可能不完整，查看读取提示（" + issues.length + "）" });
			for (const message of issues.slice(0, 20)) more.createEl("p", { text: message });
		}
		for (const [kind, label] of Object.entries(SAVED_KINDS)) {
			const matches = items.filter(item => item.kind === kind);
			if (!matches.length) continue;
			const section = this.contentEl.createEl("details");
			section.open = items.length <= 12;
			section.createEl("summary", { text: label + " · " + matches.length });
			const rows = section.createDiv();
			const more = section.createEl("button", { text: "显示更多" });
			let count = 0;
			const showMore = () => {
				for (const item of matches.slice(count, count + 20)) {
					const row = rows.createEl("article", { cls: "rar-library-card" });
					row.createEl("strong", { text: item.title });
					row.createEl("code", { cls: "rar-library-path", text: item.path });
					const open = row.createEl("button", { text: "打开", attr: { "aria-label": "打开" + label + " · " + item.title } });
					open.onclick = () => void this.openItem(item);
				}
				count += 20; more.hidden = count >= matches.length;
			};
			more.onclick = showMore; showMore();
		}
	}

	private async openItem(item: SavedItem): Promise<void> {
		const signal = this.abort.signal;
		if (this.opening || signal.aborted) return;
		this.opening = true;
		try {
			if (item.kind === "excerpt") this.host.openExcerptBrowser(item.ref);
			else if (item.kind === "answer") this.host.openAnswerExcerptBrowser(item.path);
			else if (item.kind === "draft") this.host.openKnowledgeDrafts(item.id);
			else if (item.kind === "note" && item.object) await this.host.openLibraryObject(item.object, false, signal);
			else {
				if (item.kind === "record") await verifySavedExport(this.app, this.sourceScope, item, signal);
				if (item.kind === "record" && this.sourceScope.kind === "topic") await this.host.openTopicExport(item.path);
				else this.host.openVaultFile(item.path);
			}
			if (!signal.aborted) this.close();
		} catch (error) { if (!signal.aborted) this.status.setText(String(error)); }
		finally { this.opening = false; }
	}

	onClose(): void { this.abort.abort(); this.contentEl.empty(); }
}
