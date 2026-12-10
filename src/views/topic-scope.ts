import { App, Modal } from "obsidian";
import { isSafeTopicFileRef, parseTopicFileRef, scopeNames, type TopicMaterials } from "../topic-learning/materials";

export function topicScopeControl(app: App, root: HTMLElement, current: TopicMaterials, choices: () => Promise<{ id: string; title: string }[]>, change: (value: TopicMaterials) => void, disabled = false): void {
	const group = root.createDiv("rar-topic-scope");
	const label = group.createEl("label");
	label.createSpan({ text: "资料范围" });
	const select = label.createEl("select");
	for (const [value, text] of Object.entries(scopeNames)) select.createEl("option", { value, text });
	select.disabled = disabled;
	const edit = group.createEl("button", { attr: { type: "button" } });
	edit.disabled = disabled;
	const sync = () => {
		select.value = current.mode;
		edit.hidden = current.mode !== "selected";
		edit.setText("已选 " + current.papers.length + " 篇");
	};
	const applyScope = (value: TopicMaterials) => { current = value; sync(); change(value); };
	sync();
	const choose = () => {
		const modal = new Modal(app), chosen = new Set(current.papers);
		modal.setTitle("选定文献");
		modal.modalEl.addClass("rar-topic-paper-picker");
		const search = modal.contentEl.createEl("input", { type: "search", placeholder: "搜索文献标题", attr: { "aria-label": "搜索文献标题" } });
		const list = modal.contentEl.createDiv("rar-topic-paper-list");
		const status = list.createEl("p", { text: "正在读取文献库…", attr: { role: "status" } });
		const footer = modal.contentEl.createDiv("rar-topic-paper-actions");
		const count = footer.createSpan({ attr: { role: "status" } });
		const apply = footer.createEl("button", { text: "使用选中文献", cls: "mod-cta", attr: { type: "button" } });
		const updateCount = () => {
			count.setText(chosen.size > 100 ? "最多可选 100 篇" : "已选 " + chosen.size + " 篇");
			apply.setText(chosen.size || current.mode !== "selected" ? "使用选中文献" : "清空所选资料");
			apply.disabled = (!chosen.size && current.mode !== "selected") || chosen.size > 100;
		};
		apply.disabled = true;
		apply.onclick = () => { modal.close(); applyScope({ mode: chosen.size ? "selected" : "free", papers: [...chosen] }); };
		modal.open();
		void choices().then(items => {
			const available = new Set(items.map(item => item.id));
			for (const id of chosen) if (!available.has(id) && !isSafeTopicFileRef(id)) chosen.delete(id);
			const files = [...chosen].filter(isSafeTopicFileRef).map(id => ({ id, title: `当前库内文件 · ${parseTopicFileRef(id)}` }));
			updateCount();
			const rows = [...files, ...items].map(item => {
				const row = list.createEl("label"), check = row.createEl("input", { type: "checkbox" });
				check.checked = chosen.has(item.id); row.createSpan({ text: item.title });
				check.onchange = () => { if (check.checked) chosen.add(item.id); else chosen.delete(item.id); updateCount(); };
				return { row, title: item.title.toLowerCase() };
			});
			const filter = () => {
				const query = search.value.trim().toLowerCase();
				for (const { row, title } of rows) row.hidden = !title.includes(query);
				const any = rows.some(({ row }) => !row.hidden);
				status.hidden = any;
				status.setText(any ? "" : rows.length ? "没有匹配的文献。" : "文献库目前没有可选记录。");
			};
			search.oninput = filter; filter();
		}).catch(error => status.setText(String(error)));
	};
	select.onchange = () => {
		if (select.value === "selected") { select.value = current.mode; choose(); }
		else applyScope({ ...current, mode: select.value as TopicMaterials["mode"] });
	};
	edit.onclick = choose;
}
