import { readingCalendar, readingDay, readingDuration, type ReadingTimeLog } from "../reader/reading-time";

const level = (ms: number): number => ms >= 3_600_000 ? 4 : ms >= 1_800_000 ? 3 : ms >= 900_000 ? 2 : ms > 0 ? 1 : 0;
const weekdays = ["一", "二", "三", "四", "五", "六", "日"];

export class ReadingHeatmap {
	private readonly chart: HTMLElement;
	private readonly summary: HTMLElement;
	private readonly detail: HTMLElement;
	private cells: HTMLButtonElement[] = [];
	private today = "";
	private selected = "";

	constructor(parent: HTMLElement) {
		const section = parent.createEl("section", { cls: "rar-reading-heatmap", attr: { "aria-label": "阅读时间" } });
		const head = section.createDiv("rar-heat-heading");
		head.createEl("h2", { text: "阅读时间" });
		head.createSpan({ text: "近 13 周" });
		this.summary = section.createEl("p", { cls: "rar-heat-summary" });
		this.chart = section.createDiv({ cls: "rar-heat-calendar", attr: { role: "group", "aria-label": "每日阅读时长，方向键选择日期" } });
		const footer = section.createDiv("rar-heat-footer");
		this.detail = footer.createSpan("rar-heat-detail");
		const legend = footer.createSpan({ cls: "rar-heat-legend", attr: { "aria-label": "颜色从浅到深表示零、不足十五分钟、十五至三十分钟、三十至六十分钟、一小时及以上" } });
		legend.createSpan({ text: "少" });
		for (let i = 0; i <= 4; i++) legend.createSpan({ cls: "rar-heat-swatch", attr: { "data-level": String(i) } });
		legend.createSpan({ text: "多" });
	}

	refresh(log: ReadingTimeLog, now = new Date()): void {
		const today = readingDay(now);
		if (this.today !== today) {
			this.today = today;
			this.build(now);
		}
		let weekMs = 0, weekDays = 0;
		const monday = new Date(now);
		monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
		const start = readingDay(monday);
		for (const cell of this.cells) {
			const day = cell.dataset.day!;
			const ms = log.days[day] || 0;
			cell.dataset.level = day < log.since ? "unknown" : String(level(ms));
			const detail = day + " · " + (day < log.since ? "尚未开始记录" : readingDuration(ms));
			cell.title = detail;
			cell.setAttribute("aria-label", detail);
			if (day >= start && ms > 0) { weekMs += ms; weekDays++; }
		}
		this.summary.setText("本周阅读 " + weekDays + " 天 · " + readingDuration(weekMs));
		this.detail.setText(this.cells.find(cell => cell.dataset.day === this.selected)?.title || "从 " + log.since + " 开始记录");
	}

	private build(now: Date): void {
		this.chart.empty();
		this.cells = [];
		this.selected = "";
		const labels = this.chart.createDiv("rar-heat-week");
		labels.createSpan();
		weekdays.forEach((day, index) => labels.createSpan({ cls: "rar-heat-weekday", text: index % 2 === 0 ? day : "" }));
		let lastMonth = -1;
		for (const dates of readingCalendar(now)) {
			const week = this.chart.createDiv("rar-heat-week");
			const first = dates.find(date => date.getDate() === 1 && readingDay(date) <= this.today) || dates[0];
			const month = first.getMonth();
			week.createSpan({ cls: "rar-heat-month", text: month !== lastMonth ? (month + 1) + "月" : "" });
			lastMonth = month;
			for (const date of dates) {
				const day = readingDay(date);
				if (day > this.today) { week.createSpan(); continue; }
				const cell = week.createEl("button", { cls: "rar-heat-cell", attr: { type: "button", "data-day": day } });
				const index = this.cells.push(cell) - 1;
				cell.tabIndex = day === this.today ? 0 : -1;
				if (day === this.today) cell.setAttribute("aria-current", "date");
				const show = () => { this.selected = day; this.detail.setText(cell.title); };
				cell.onmouseenter = show;
				cell.onclick = show;
				cell.onfocus = () => {
					for (const other of this.cells) other.tabIndex = other === cell ? 0 : -1;
					show();
				};
				cell.onkeydown = event => {
					const offset = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[event.key];
					if (offset === undefined) return;
					event.preventDefault();
					this.cells[Math.max(0, Math.min(index + offset, this.cells.length - 1))].focus();
				};
			}
		}
	}
}
