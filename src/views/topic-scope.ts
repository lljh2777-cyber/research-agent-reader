import { App, Modal } from "obsidian";
import { scopeNames, type TopicMaterials } from "../topic-learning/materials";
export function topicScopeControl(app: App, root: HTMLElement, current: TopicMaterials, choices: () => Promise<{ id: string; title: string }[]>, change: (value: TopicMaterials) => void, disabled = false): void {
	const label = root.createEl("label", { text: "资料范围　" }), select = label.createEl("select");
	for (const [value, text] of Object.entries(scopeNames)) select.createEl("option", { value, text });
	select.value = current.mode; select.disabled = disabled;
	const choose = () => {
		const modal = new Modal(app), chosen = new Set(current.papers);
		modal.setTitle("选定文献");
		const status = modal.contentEl.createEl("p", { text: "正在读取文献库…" }), list = modal.contentEl.createDiv();
		const apply = modal.contentEl.createEl("button", { text: "使用选中文献" }); apply.disabled = true;
		apply.onclick = () => { change({ mode: "selected", papers: [...chosen] }); modal.close(); };
		modal.open();
		void choices().then(items => {
			const available = new Set(items.map(item => item.id)); for (const id of chosen) if (!available.has(id)) chosen.delete(id);
			status.setText(items.length ? "" : "文献库目前没有可选记录。");
			apply.disabled = !chosen.size;
			for (const item of items) {
				const row = list.createDiv().createEl("label"), check = row.createEl("input", { type: "checkbox" }); check.checked = chosen.has(item.id); row.createSpan({ text: " " + item.title });
				check.onchange = () => { if (check.checked) chosen.add(item.id); else chosen.delete(item.id); apply.disabled = !chosen.size || chosen.size > 100; };
			}
		}).catch(error => status.setText(String(error)));
	};
	select.onchange = () => { if (select.value === "selected") { select.value = current.mode; choose(); } else change({ ...current, mode: select.value as TopicMaterials["mode"] }); };
	if (current.mode === "selected") { const button = root.createEl("button", { text: "已选 " + current.papers.length + " 篇" }); button.disabled = disabled; button.onclick = choose; }
}
