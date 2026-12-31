import { Modal, Notice, type App } from "obsidian";
import type { AnswerText } from "../query/answer-text";
import type { QueryMessage, QuerySession } from "../types/contracts";

interface HistoryHost {
	getQuerySessions(): QuerySession[];
	getQueryMessageText(sessionId: string, messageId: string): Promise<AnswerText>;
	getQueryNoteFolder(): string;
	saveQueryAnswerNoteWithStatus(sessionId: string, messageId: string, expectedFolder: string): Promise<{ path: string; problem?: string }>;
}

export function legacyHistorySummary(sessions: QuerySession[]): string {
	const records = sessions.filter(session => session.messages.length);
	return `${records.length} 个会话、${records.reduce((sum, session) => sum + session.messages.length, 0)} 条消息`;
}

export class LegacyQueryHistoryModal extends Modal {
	constructor(app: App, private readonly host: HistoryHost) { super(app); }

	onOpen(): void {
		this.setTitle("旧版问答历史（只读）");
		const sessions = this.host.getQuerySessions().filter(session => session.messages.length);
		this.contentEl.createEl("p", { text: "当前知识库对话请在主题学习中查看。" });
		if (!sessions.length) {
			this.contentEl.createEl("p", { text: "没有旧版问答历史。" });
			return;
		}
		const field = this.contentEl.createEl("select", { attr: { "aria-label": "选择旧版问答会话" } });
		for (const session of sessions) {
			field.createEl("option", { value: session.id, text: `${session.title} · ${session.updatedAt?.slice(0, 10)} · ${session.messages.length} 条` });
		}
		field.value = sessions[0].id;
		const body = this.contentEl.createDiv();
		const show = () => {
			body.empty();
			const session = sessions.find(item => item.id === field.value);
			if (!session) return;
			let folder = "";
			try {
				folder = this.host.getQueryNoteFolder();
				body.createEl("p", { text: "导出目录：" + folder });
			} catch {
				body.createEl("p", { text: "请在设置中修正旧版问答笔记目录后再导出。" });
			}
			for (const message of session.messages) this.renderMessage(body, session.id, message, folder);
		};
		field.onchange = show;
		show();
	}

	private renderMessage(root: HTMLElement, sessionId: string, message: QueryMessage, folder: string): void {
		const question = message.role === "user";
		root.createEl("h4", { text: question ? "提问" : ["回答", message.providerName, message.model].filter(Boolean).join(" · ") });
		const body = root.createEl("pre", { cls: "reading-evidence-text", text: message.content || message.error || "没有保存内容" });
		if (question) return;
		if (message.status !== "done") {
			root.createEl("p", { text: "此回答未完成。" });
			return;
		}
		if (message.vaultSources?.length) root.createEl("p", { text: "来源：" + message.vaultSources.map(source => source.path).join("、") });
		if (message.outputLimitReached) root.createEl("p", { text: "模型输出达到上限，回答可能不完整。" });
		if ((message.contentLength ?? 0) > message.content.length) {
			const full = root.createEl("button", { text: "查看完整回答" });
			full.onclick = async () => {
				full.disabled = true;
				try {
					const answer = await this.host.getQueryMessageText(sessionId, message.id);
					body.setText(answer.text);
					if (answer.problem) new Notice(answer.problem);
					full.hidden = answer.complete;
				} catch (error) { new Notice(String(error)); }
				finally { full.disabled = false; }
			};
		}
		if (!folder || !message.content.trim()) return;
		const save = root.createEl("button", { text: "导出本回答为 Markdown" });
		save.onclick = async () => {
			save.disabled = true;
			try {
				const result = await this.host.saveQueryAnswerNoteWithStatus(sessionId, message.id, folder);
				new Notice("已导出到 " + result.path + (result.problem ? "\n" + result.problem : ""));
			} catch (error) { new Notice(String(error)); }
			finally { save.disabled = false; }
		};
	}

	onClose(): void { this.contentEl.empty(); }
}
