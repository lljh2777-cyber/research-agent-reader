/** Keep both readers mounted so temporary discussion never recreates their document state. */
export function dockAnnotationPanel(panel: HTMLElement, origin: HTMLElement): (() => void) | undefined {
	const content = origin.closest<HTMLElement>(".view-content");
	if (!content) return;
	const workspace = origin.closest<HTMLElement>(".agent-bilingual-workspace, .agent-dashboard-mineru-workspace");
	const other = workspace && [...workspace.children].find((child): child is HTMLElement =>
		child instanceof HTMLElement && child.tagName === "SECTION" && !child.contains(origin));
	const container = content.parentElement;
	if (!container) return;
	// Narrowing a native Markdown page can wrap everything above the selected sentence.
	const scroller = origin.closest<HTMLElement>(".cm-scroller, .markdown-preview-view, .agent-bilingual-scroll, .agent-dashboard-mineru-markdown-scroll");
	const selected = origin.ownerDocument.getSelection();
	const range = selected?.rangeCount && !selected.isCollapsed ? selected.getRangeAt(0).cloneRange() : undefined;
	const visibleRange = range && origin.contains(range.commonAncestorContainer) ? range : undefined;
	const top = visibleRange?.getBoundingClientRect().top;
	const scrolls = other ? [other, ...other.querySelectorAll<HTMLElement>(".agent-bilingual-scroll, .agent-dashboard-mineru-markdown-scroll, .agent-dashboard-mineru-reference-body")].filter(el => el.scrollHeight > el.clientHeight).map(el => [el, el.scrollTop] as const) : [];
	if (other) other.classList.add("rar-annotation-covered");
	else content.classList.add("rar-annotation-document-half");
	panel.classList.add("rar-annotation-docked");
	const position = () => {
		const box = (other || content).getBoundingClientRect();
		const right = container.getBoundingClientRect().right;
		const left = other ? box.left : box.right;
		panel.style.left = left + "px";
		panel.style.top = box.top + "px";
		panel.style.width = Math.max(0, other ? box.width : right - left) + "px";
		panel.style.height = box.height + "px";
	};
	const resize = new ResizeObserver(position);
	resize.observe(container);
	resize.observe(other || content);
	window.addEventListener("resize", position);
	position();
	if (!other && scroller && visibleRange && top !== undefined) {
		requestAnimationFrame(() => {
			if (panel.isConnected && content.classList.contains("rar-annotation-document-half") && visibleRange.startContainer.isConnected) {
				scroller.scrollTop += visibleRange.getBoundingClientRect().top - top;
			}
		});
	}
	return () => {
		resize.disconnect();
		window.removeEventListener("resize", position);
		other?.classList.remove("rar-annotation-covered");
		content.classList.remove("rar-annotation-document-half");
		for (const [el, top] of scrolls) el.scrollTop = top;
		panel.classList.remove("rar-annotation-docked");
		panel.style.removeProperty("height");
	};
}
