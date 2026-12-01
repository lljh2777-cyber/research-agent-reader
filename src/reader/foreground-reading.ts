import type { App, WorkspaceLeaf } from "obsidian";
import { ReadingClock, readingDay, type ReadingTimeLog } from "./reading-time";

/** One clock follows the active leaf across panes and pop-out windows. */
export function trackForegroundReading(app: App, log: ReadingTimeLog, isPaper: (leaf: WorkspaceLeaf) => boolean,
	save: () => Promise<void>, changed: () => void): () => void {
	const clock = new ReadingClock(log);
	let doc: Document | undefined;
	let unbind: (() => void) | undefined;
	let outside = false;
	let dirty = false;
	let publishedDay = readingDay();
	let lastCheckpoint = Date.now();

	function sample(interaction = false, paused = false): void {
		const leaf = app.workspace.activeLeaf;
		const foreground = !paused && !outside && Boolean(leaf && doc && leaf.view.containerEl.ownerDocument === doc
			&& !doc.hidden && doc.hasFocus() && isPaper(leaf) && !doc.querySelector(".modal-container"));
		if (clock.sample(Date.now(), foreground, interaction)) dirty = true;
	}
	function publish(): void {
		const day = readingDay();
		if (!dirty && day === publishedDay) return;
		publishedDay = day;
		if (dirty) {
			dirty = false;
			void save().catch(error => { dirty = true; console.warn("阅读时长保存失败", error); });
		}
		changed();
	}
	const leave = () => { sample(false, true); publish(); };
	const focus = () => { outside = false; sample(true); };
	const visibility = () => { if (doc?.hidden) leave(); else focus(); };
	const input = (event: Event) => {
		if (!event.isTrusted) return;
		const element = app.workspace.activeLeaf?.view.containerEl;
		outside = !element || !event.composedPath().includes(element);
		sample(!outside);
	};
	function follow(): void {
		const next = app.workspace.activeLeaf?.view.containerEl.ownerDocument;
		if (next !== doc) {
			unbind?.();
			doc = next;
			const win = next?.defaultView;
			if (next && win) {
				win.addEventListener("focus", focus);
				win.addEventListener("blur", leave);
				next.addEventListener("visibilitychange", visibility);
				const events = ["pointerdown", "keydown", "wheel", "touchmove"];
				for (const event of events) next.addEventListener(event, input, { capture: true, passive: true });
				unbind = () => {
					win.removeEventListener("focus", focus);
					win.removeEventListener("blur", leave);
					next.removeEventListener("visibilitychange", visibility);
					for (const event of events) next.removeEventListener(event, input, true);
				};
			}
		}
		outside = false;
		sample(true);
		publish();
	}
	const leafEvent = app.workspace.on("active-leaf-change", follow);
	const fileEvent = app.workspace.on("file-open", follow);
	const tick = window.setInterval(() => {
		sample();
		const now = Date.now();
		if (now - lastCheckpoint >= 30_000 || now < lastCheckpoint) {
			lastCheckpoint = now;
			publish();
		}
	}, 2_000);
	follow();
	return () => {
		window.clearInterval(tick);
		app.workspace.offref(leafEvent);
		app.workspace.offref(fileEvent);
		unbind?.();
		leave();
	};
}
