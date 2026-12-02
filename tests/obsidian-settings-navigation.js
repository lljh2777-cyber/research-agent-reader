// Run in the development vault with Obsidian CLI eval. No live writes or model requests.
(async () => {
	app.setting.open();
	app.setting.openTabById("research-agent-reader");
	const tab = app.setting.pluginTabs.find(t => t.id === "research-agent-reader");
	const el = tab.containerEl, win = el.ownerDocument.defaultView;
	const previous = JSON.stringify(tab.plugin.settings), style = el.style.cssText;
	const checks = [];
	const check = (condition, label) => { if (!condition) throw Error(label); checks.push(label); };
	const row = name => [...el.querySelectorAll(".setting-item")].find(item => item.querySelector(".setting-item-name")?.textContent === name);
	const category = id => el.querySelector(`[data-filter="${id}"]`).click();
	const search = query => {
		const input = el.querySelector('input[type="search"]');
		input.value = query;
		input.dispatchEvent(new win.Event("input"));
	};
	const choose = label => [...el.querySelectorAll(".rar-settings-results button")].find(item => item.firstElementChild.textContent === label).click();
	try {
		tab.navigateSettings("reader");
		check(el.querySelectorAll("[data-filter]").length === 4, "four categories");
		const zoom = row("默认 PDF 缩放").querySelector('input[type="range"]');
		check(zoom.checkVisibility() && +zoom.value === Math.round(tab.plugin.settings.mineruReaderPdfZoom * 100), "PDF zoom visible with stored value");
		check(el.querySelectorAll(".rar-settings-palette input").length === 5, "five excerpt meanings");
		const resolved = tab.plugin.getProviderProfile(tab.plugin.paperProfileId(undefined, true));
		check(row("批注解释模型").textContent.includes(resolved?.lastTest?.ok ? resolved.model : "尚无可用的已验证模型"), "effective annotation model");
		row("批注解释模型").querySelector("button").click();
		check(el.dataset.settingsPage === "direct-api" && row("默认批注配置") === el.ownerDocument.activeElement, "change lands on annotation model choice");
		search("邮箱"); choose("Unpaywall 联系邮箱");
		check(el.dataset.settingsPage === "fulltext" && row("Unpaywall 联系邮箱") === el.ownerDocument.activeElement, "global search focuses the email option");
		category("knowledge");
		check(!row("Paper Clipper 文献目录"), "no external library connection");
		check(row("当前 Obsidian 库").querySelector(".setting-item-description").textContent === app.vault.getName(), "active vault identified");
		check(row("目录整理").querySelector("button").textContent === "管理文献库", "library management reachable");
		category("system"); check(row("脱敏诊断") && !el.querySelector('[data-disclosure="data-cleanup"]').open, "diagnostics available with cleanup collapsed");
		search("栏宽"); choose("双语英文栏宽度");
		check(row("双语英文栏宽度").closest("details").open && row("双语英文栏宽度") === el.ownerDocument.activeElement, "search expands nested option");
		el.style.width = "360px"; el.style.maxWidth = "360px";
		for (const id of ["reading", "knowledge", "connections", "system"]) {
			category(id);
			check(el.scrollWidth <= el.clientWidth + 2, "narrow layout: " + id);
		}
		check(JSON.stringify(tab.plugin.settings) === previous, "navigation preserves preferences");
		return { ok: true, checks };
	} finally {
		el.style.cssText = style;
		tab.navigateSettings("reader");
		const advanced = el.querySelector('[data-disclosure="reader-layout"]');
		if (advanced) advanced.open = false;
		el.scrollTop = 0;
	}
})()
