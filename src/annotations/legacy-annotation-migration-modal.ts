import { Modal, type App } from "obsidian";
import type { AnnotationService } from "./annotation-service";
import { migrateLegacyExcerpts, previewLegacyExcerpts, type LegacyMove } from "./legacy-annotation-migration";

export class LegacyAnnotationMigrationModal extends Modal {
	private readonly controller = new AbortController();
	constructor(app: App, private readonly service: AnnotationService) { super(app); }

	async onOpen(): Promise<void> {
		this.setTitle("归集旧批注到文章目录");
		const root = this.contentEl, signal = this.controller.signal;
		root.style.overflowWrap = "anywhere";
		const status = root.createEl("p", { text: "正在检查旧批注…", attr: { role: "status" } });
		try {
			const { moves, skipped } = await previewLegacyExcerpts(this.app, this.service, signal);
			if (signal.aborted) return;
			status.setText("可归集 " + moves.length + " 个，需保留原位 " + skipped.length + " 个。");
			if (skipped.length) {
				const issues = root.createEl("details");
				issues.createEl("summary", { text: "保留原位的文件" });
				for (const issue of skipped) issues.createEl("p", { text: issue.from + " · " + issue.message });
			}
			if (!moves.length) return;
			const choices = root.createDiv();
			choices.createEl("p", { text: "勾选要归集的旧文件。归集后，原文件备份到库内 .agent-trash。" });
			const selected = new Set<LegacyMove>();
			const apply = choices.createEl("button", { text: "归集所选文件", cls: "mod-cta" });
			apply.disabled = true;
			const groups = new Map<string, LegacyMove[]>();
			for (const item of moves) {
				const group = groups.get(item.displayTarget) || [];
				group.push(item); groups.set(item.displayTarget, group);
			}
			for (const [to, group] of groups) {
				const files = choices.createEl("details");
				files.createEl("summary", { text: to + "（" + group.length + " 个）" });
				for (const item of group) {
					const label = files.createEl("p").createEl("label");
					const box = label.createEl("input", { type: "checkbox" });
					label.createSpan({ text: " " + item.from });
					box.onchange = () => {
						if (box.checked) selected.add(item); else selected.delete(item);
						apply.disabled = !selected.size;
						apply.setText(selected.size ? "归集所选 " + selected.size + " 个文件" : "归集所选文件");
					};
				}
			}
			apply.onclick = async () => {
				const items = [...selected];
				choices.empty(); status.setText("正在归集 " + items.length + " 个文件…");
				try {
					const result = await migrateLegacyExcerpts(this.app, this.service, items, signal);
					if (signal.aborted) return;
					status.setText("已归集 " + result.moved.length + " 个，跳过 " + result.skipped.length + " 个。");
					if (result.moved.length) {
						const backups = root.createEl("details");
						backups.createEl("summary", { text: "备份位置 " + result.batch });
						for (const item of result.moved) backups.createEl("p", { text: item.backup });
					}
					for (const issue of result.skipped) root.createEl("p", { text: issue.from + " · " + issue.message });
				} catch (e) { if (!signal.aborted) status.setText(String(e)); }
			};
		} catch (e) { if (!signal.aborted) status.setText(String(e)); }
	}

	onClose(): void { this.controller.abort(); this.contentEl.empty(); }
}
