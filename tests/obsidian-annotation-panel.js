// Run via Obsidian CLI eval in paper-test. Uses a temporary reading surface and an unsaved draft.
(async () => {
	const plugin = app.plugins.plugins["research-agent-reader"];
	if (app.vault.getName() !== "paper-test" || document.querySelector(".agent-annotation-popover")) {
		throw new Error("请在没有打开批注面板的 paper-test 中运行");
	}
	const check = (condition, message) => { if (!condition) throw new Error(message); };
	const host = document.body.createDiv();
	host.style.cssText = "position:fixed;left:0;top:0;width:600px;height:500px;pointer-events:none;";
	const content = host.createDiv("view-content");
	content.style.cssText = "height:100%;";
	const origin = content.createEl("p", { text: "Panel layout fixture" });
	const record = { id: "panel-fixture", annotationPath: "panel-fixture.md", sourcePath: "panel-source.md",
		selectedText: origin.textContent, manualText: "", aiText: "测试回答。".repeat(280), archiveTargets: [] };
	const priorFocus = document.activeElement;
	let pop;
	try {
		plugin.openAnnotationPopover({ record, origin, anchorRect: origin.getBoundingClientRect() });
		pop = plugin.annotationPopover;
		const el = document.querySelector(".agent-annotation-popover");
		const toggle = [...el.querySelectorAll(".agent-annotation-header button")].find(b => /侧栏|讨论/.test(b.textContent));
		const note = el.querySelector("textarea[aria-label='个人批注']");
		note.value = "保留草稿"; note.dispatchEvent(new Event("input", { bubbles: true }));
		const floatingWidth = el.offsetWidth;
		for (let i = 0; i < 6; i++) {
			toggle.click();
			const docked = i % 2 === 0;
			check(el.classList.contains("rar-annotation-docked") === docked, "阅读段落重绘后第 " + (i + 1) + " 次切换失败");
			if (i === 0) origin.replaceWith(origin.cloneNode(true));
			check(el.querySelector("textarea[aria-label='个人批注']") === note && note.value === "保留草稿", "切换丢失草稿");
		}
		check(el.offsetWidth === floatingWidth, "浮窗宽度未恢复");
		const body = el.querySelector(".agent-annotation-body");
		const settings = el.querySelector(".agent-annotation-model-settings");
		check(settings && !settings.open, "模型设置未默认折叠");
		check(body.scrollHeight > body.clientHeight && el.scrollHeight <= el.clientHeight + 1, "长回答应在正文区内滚动");
		check(el.scrollWidth <= el.clientWidth + 1, "批注面板横向溢出");
		const save = el.querySelector(".agent-annotation-footer button");
		const before = save.getBoundingClientRect().top;
		body.scrollTop = body.scrollHeight;
		check(Math.abs(save.getBoundingClientRect().top - before) <= 1, "滚动答案时保存按钮移位");
		return "ANNOTATION_PANEL_OK (six mode changes after reflow, draft, width, settings, scroll and save button)";
	} finally {
		pop?.close();
		host.remove();
		if (priorFocus instanceof HTMLElement && priorFocus.isConnected) priorFocus.focus({ preventScroll: true });
	}
})();
