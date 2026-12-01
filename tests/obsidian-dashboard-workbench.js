// Run through Obsidian CLI eval in the test vault after installing the build.
// Only local navigation and temporary element styles; no model calls or task writes.
(async () => {
	const plugin = app.plugins.plugins["research-agent-reader"];
	await plugin.activateDashboardView();
	const view = app.workspace.getLeavesOfType("agent-dashboard-research-vault")[0].view;
	const el = view.contentEl, win = el.ownerDocument.defaultView;
	const q = selector => el.querySelector(selector);
	const tick = () => new Promise(resolve => win.setTimeout(resolve, 60));
	const checks = [];
	const check = (value, name) => { if (!value) throw new Error(name); checks.push(name); };
	const history = q(".agent-dashboard-history");
	const before = { style: el.style.cssText, scroll: el.scrollTop, historyOpen: history?.open };
	try {
		const actions = [...el.querySelectorAll("[data-action-id]")].map(button => button.dataset.actionId);
		check(actions.join(",") === "paper-library,topic-learning", "library and topics beside a single resume entry");
		check(!q(".agent-dashboard-tools, .agent-dashboard-maintenance, .agent-dashboard-followup, .rar-reading-week, .rar-reading-counts"), "legacy dashboard sections absent");
		check(el.querySelectorAll(".agent-dashboard-resume").length <= 1, "at most one resume shortcut");
		const heat = q(".rar-reading-heatmap");
		const today = heat?.querySelector('button[aria-current="date"]');
		check(Boolean(today), "heatmap includes today");
		today.click();
		check(heat.querySelector(".rar-heat-detail").textContent === today.title, "daily duration available by click");
		check(heat.querySelectorAll("button[tabindex='0']").length === 1, "calendar has one keyboard entry");
		today.focus();
		today.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
		const previous = el.ownerDocument.activeElement;
		check(previous !== today && heat.contains(previous) && previous.title === heat.querySelector(".rar-heat-detail").textContent, "arrow keys select a date and show its duration");
		today.focus();
		const active = plugin.getRunningTaskRun("paper-ingest");
		if (!active) check(!q(".ingest-progress:not([hidden])"), "no completed intake progress on home");
		if (plugin.getTaskRuns().length) {
			check(Boolean(history), "saved task history reachable");
			history.open = false; await tick();
			check(!history.querySelector(".agent-dashboard-run-row"), "closed history does not build rows");
			history.open = true; await tick();
			const row = history.querySelector(".agent-dashboard-run-row");
			check(Boolean(row), "expanded history shows saved tasks");
			const original = view.openTaskResult;
			let opened;
			try {
				view.openTaskResult = run => { opened = run; };
				row.click();
				check(Boolean(opened?.id && plugin.getTaskRun(opened.id)), "history row opens its saved task");
			} finally { view.openTaskResult = original; }
			history.open = false; await tick();
		}
		for (const width of [800, 360]) {
			el.style.width = width + "px"; el.style.maxWidth = width + "px"; el.style.flex = "none"; await tick();
			check(el.scrollWidth <= el.clientWidth + 2, "no horizontal overflow at " + width);
			check(heat.scrollWidth <= heat.clientWidth + 2, "heatmap fits at " + width);
			check([...heat.querySelectorAll(".rar-heat-cell")].every(cell => Math.abs(cell.offsetWidth - cell.offsetHeight) <= 1), "month labels preserve square cells at " + width);
			for (const button of el.querySelectorAll("[data-action-id]")) {
				check(button.getBoundingClientRect().width > 0, "visible " + button.dataset.actionId + " at " + width);
			}
		}
		return JSON.stringify({ ok: true, checks });
	} finally {
		el.style.cssText = before.style;
		if (history) history.open = before.historyOpen;
		el.scrollTop = before.scroll;
	}
})();
