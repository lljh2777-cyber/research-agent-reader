import { Notice } from "obsidian";

export function savedNotice(kind: string, path: string, open: () => void | Promise<void>, warning?: string): void {
	// The save is committed before this optional host notification runs.
	try {
		const notice = new Notice("已保存" + kind + "至 " + path + (warning ? "。" + warning : ""), 8000);
		const button = notice.messageEl.createEl("button", { text: "打开", attr: { type: "button", "aria-label": "打开" + kind } });
		button.onclick = async event => {
			event.stopPropagation();
			button.disabled = true;
			try { await open(); notice.hide(); }
			catch { button.disabled = false; button.setText("打开失败，重试"); }
		};
	} catch { /* A closed window may no longer accept notifications. */ }
}
