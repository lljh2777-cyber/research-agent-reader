/** Foreground reading time in milliseconds, grouped by local calendar day. */
export interface ReadingTimeLog {
	since: string;
	days: Record<string, number>;
}

export const READING_IDLE_MS = 5 * 60_000;
const MAX_SAMPLE_GAP = 90_000;

export function readingDay(date = new Date()): string {
	return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
}

function validDay(value: unknown): value is string {
	return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && readingDay(new Date(value + "T12:00:00")) === value;
}

export function normalizeReadingTime(value: unknown, today = readingDay()): ReadingTimeLog {
	const old = value as Partial<ReadingTimeLog> | null;
	const log: ReadingTimeLog = { since: validDay(old?.since) && old.since <= today ? old.since : today, days: {} };
	for (const [day, ms] of Object.entries(old?.days || {})) {
		if (!validDay(day) || !Number.isSafeInteger(ms) || ms <= 0) continue;
		log.days[day] = ms;
		if (day < log.since) log.since = day;
	}
	return log;
}

/** Settle elapsed time before a foreground change or a new interaction renews the idle deadline. */
export class ReadingClock {
	private last?: number;
	private reading = false;
	private idleAt = 0;
	constructor(private readonly log: ReadingTimeLog) {}

	sample(now: number, reading: boolean, interaction = false): boolean {
		const from = this.last;
		const gap = from !== undefined && (now < from || now - from > MAX_SAMPLE_GAP);
		const end = Math.min(now, this.idleAt);
		const credit = this.reading && !gap && from !== undefined && end > from;
		if (credit) {
			const day = readingDay(new Date(from));
			const finish = new Date(end);
			const endDay = readingDay(finish);
			let first = end - from;
			if (day !== endDay) {
				// A credited sample is at most 90 seconds and can cross just one midnight.
				const boundary = Math.max(from, Math.min(end, finish.setHours(0, 0, 0, 0)));
				first = boundary - from;
				if (end > boundary) this.log.days[endDay] = (this.log.days[endDay] || 0) + end - boundary;
			}
			if (first > 0) this.log.days[day] = (this.log.days[day] || 0) + first;
			if (day < this.log.since) this.log.since = day;
		}
		if (!reading || gap) this.idleAt = 0;
		if (reading && (!this.reading || interaction)) this.idleAt = now + READING_IDLE_MS;
		this.reading = reading;
		this.last = now;
		return credit;
	}
}

export function readingDuration(ms: number): string {
	if (ms <= 0) return "0 分钟";
	const minutes = Math.floor(ms / 60_000);
	if (!minutes) return "不足 1 分钟";
	if (minutes < 60) return minutes + " 分钟";
	const rest = minutes % 60;
	return Math.floor(minutes / 60) + " 小时" + (rest ? " " + rest + " 分钟" : "");
}

export function readingCalendar(today: Date): Date[][] {
	const day = new Date(today);
	day.setHours(12, 0, 0, 0);
	day.setDate(day.getDate() - (day.getDay() + 6) % 7 - 12 * 7);
	return Array.from({ length: 13 }, () => Array.from({ length: 7 }, () => {
		const date = new Date(day);
		day.setDate(day.getDate() + 1);
		return date;
	}));
}
