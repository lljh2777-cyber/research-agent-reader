import { App, Modal } from "obsidian";
import { isSafeTopicFileRef, parseTopicFileRef, scopeNames, TOPIC_CITATION_LIMIT, type TopicMaterials } from "../topic-learning/materials";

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
	if (current.mode === "selected" && current.papers.length > TOPIC_CITATION_LIMIT) {
		group.createSpan({ cls: "rar-study-muted", text: "本轮最多提供 " + TOPIC_CITATION_LIMIT + " 个片段。逐篇比较可分批提问。" });
	}
	const choose = () => {
		const modal = new Modal(app), chosen = new Set(current.papers);
		modal.setTitle("选定文献");
		modal.modalEl.addClass("rar-topic-paper-picker");
		const search = modal.contentEl.createEl("input", { type: "search", placeholder: "搜索文献标题或库内文件路径", attr: { "aria-label": "搜索文献标题或库内文件路径" } });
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
			const files = [...chosen].filter(id => !available.has(id) && isSafeTopicFileRef(id))
				.map(id => ({ id, title: `文件已缺失或不再可选 · ${parseTopicFileRef(id)}` }));
			updateCount();
			const results = list.createDiv();
			const addRow = (item: { id: string; title: string }) => {
				const row = results.createEl("label"), check = row.createEl("input", { type: "checkbox" });
				check.checked = chosen.has(item.id); row.createSpan({ text: item.title });
				check.onchange = () => { if (check.checked) chosen.add(item.id); else chosen.delete(item.id); updateCount(); };
			};
			const filter = () => {
				const query = search.value.trim().toLowerCase();
				results.empty();
				let count = 0, matches = 0;
				for (const item of [...files, ...items]) {
					if (query && !item.title.toLowerCase().includes(query)) continue;
					if (item.id.startsWith("file:") && !chosen.has(item.id) && (!query || ++matches > 50)) continue;
					addRow(item); count++;
				}
				status.hidden = count > 0 && matches <= 50;
				status.setText(matches > 50 ? "仅显示前 50 个匹配文件，请缩小搜索范围。" : query ? "没有匹配的文献或文件。" : "输入文件名可查找库内的 Markdown 或 PDF。");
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
