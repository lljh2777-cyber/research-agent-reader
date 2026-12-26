import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { TOPIC_HASH, TOPIC_ID, topicDate } from "./contracts";
import { scopeNames, type TopicMaterials } from "./materials";
import type { TopicHistory } from "./store";
import { assessmentQuestion, isAssessment, isFeedback, STUDY_COMMIT_ID, type TopicStudy } from "./study";
import { topicPartialDraft } from "./teaching";

export interface TopicReviewItem {
	topicId: string; route: string; nodeId: string; markId: string;
	topic: string; question: string; parentQuestion?: string; state: "question" | "revisit"; date: string;
	interaction?: "assessment" | "feedback";
}
export type SearchText = string | { digest: string };
interface NodeSummary { id: string; search: SearchText; state?: "question" | "revisit" | "draft" }
export interface Activity {
	route: string; date: string; stamp?: string; search: SearchText; nodes: NodeSummary[];
	draft: boolean; question: boolean; revisit: boolean; reviews: TopicReviewItem[];
}
interface TopicSummary {
	id: string; title: string; goal: string; savedAt: string; stamp?: string; status: string; scope?: TopicMaterials["mode"];
	search: SearchText; planSearch: SearchText; draft: boolean;
}
export interface TopicListItem extends TopicSummary { updatedAt: string; activity: Activity[] }
const questionText = (value: string) => value.split(/\r?\n\r?\n参考选段/, 1)[0].trim();

export const topicStatus = (history: TopicHistory): string => history.errors.length ? "历史需处理" : history.current?.session.confirmation ? "路线已确认" : history.current?.session.plan ? "路线待确认" : history.current ? "仅有目标" : "尚无已提交版本";

export function summarizeTopic(id: string, history: TopicHistory, stamp?: string): TopicSummary {
	const session = history.current?.session;
	const title = session?.intent.topic || (history.errors.length ? "需处理的主题历史" : id);
	const goal = session ? questionText(session.intent.goal) : "请查看保留的历史版本";
	const planTitles = session?.planOrigin?.kind === "selected-papers" ? session.planOrigin.papers.map(p => p.title) : [];
	const questions = session?.plan?.modules.map(m => questionText(m.question)) || [];
	const label = session?.intent.goal.match(/\r?\n\r?\n参考选段（([^\r\n]+)）：\r?\n/)?.[1];
	const search = [title, goal, id, label, session?.passage?.source, ...planTitles, ...(session?.materials?.papers || [])].join("\n").toLowerCase();
	return { id, title, goal, savedAt: session?.updatedAt || "", stamp, status: topicStatus(history), search, planSearch: questions.join("\n").toLowerCase(),
		draft: !!session && !session.confirmation, scope: session?.confirmation ? session.materials?.mode : undefined };
}

export function summarizeActivity(study: TopicStudy, date: string): Activity {
	const terms = new Set<string>();
	if (study.session.planOrigin?.kind === "selected-papers") for (const paper of study.session.planOrigin.papers) terms.add(paper.title);
	for (const ref of study.session.materials?.papers ?? []) terms.add(ref);
	if (study.session.passage) terms.add(study.session.passage.source);
	const summaries: NodeSummary[] = [];
	const reviews: TopicReviewItem[] = [];
	const questions = new Map<string, string>();
	const nodes = new Map(study.nodes.map(node => [node.id, node]));
	for (const node of study.nodes) {
		const parent = node.parentId ? nodes.get(node.parentId) : undefined;
		const quiz = isAssessment(node) ? node : isFeedback(node, parent) ? parent : undefined;
		const question = quiz ? assessmentQuestion(quiz) : questionText(node.question);
		questions.set(node.id, question);
		const title = quiz ? "" : questionText(node.title);
		const summary: NodeSummary = { id: node.id, search: (title && title !== question ? question + "\n" + title : question).toLowerCase() };
		if (topicPartialDraft(node)) summary.state = "draft";
		summaries.push(summary);
		const mark = node.understanding;
		if (node.status === "done" && mark && (mark.state === "question" || mark.state === "revisit")) {
			summary.state = mark.state;
			const review: TopicReviewItem = { topicId: study.session.id, topic: study.session.intent.topic, route: study.routeDigest,
				nodeId: node.id, markId: mark.commitId, question, date: mark.date, state: mark.state };
			if (quiz) review.interaction = node === quiz ? "assessment" : "feedback";
			else if (node.branchId && node.parentId) review.parentQuestion = questions.get(node.parentId);
			reviews.push(review);
		}
		for (const { evidence } of node.attempts) {
			if (evidence?.materials.mode === "selected") for (const id of evidence.materials.papers) terms.add(id);
			for (const row of evidence?.coverage || []) terms.add(row.title);
			for (const citation of evidence?.citations || []) { terms.add(citation.title); terms.add(citation.source); }
		}
	}
	return { route: study.routeDigest, date, search: [...terms].join("\n").toLowerCase(), nodes: summaries,
		draft: summaries.some(n => n.state === "draft"),
		question: reviews.some(r => r.state === "question"), revisit: reviews.some(r => r.state === "revisit"), reviews };
}
export const recentFirst = (a: TopicListItem, b: TopicListItem) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);

export interface HomeIndexStorage {
	loadLocalStorage(key: string): unknown;
	saveLocalStorage(key: string, value: unknown): void;
}

const KEY = "research-agent-reader:topic-home";
const SEARCH_KEY = KEY + ":search";
const MAX_CHARS = 512 * 1024;
const INLINE_CHARS = 256;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
interface SearchManifest { keys: string; chars: number }
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const validText = (text: SearchText) => typeof text === "string" || typeof text?.digest === "string" && TOPIC_HASH.test(text.digest);

function validRow(row: TopicListItem): boolean {
	return TOPIC_ID.test(row.id) && !!row.stamp && TOPIC_HASH.test(row.stamp) && !!topicDate(row.savedAt) && !!topicDate(row.updatedAt)
		&& typeof row.title === "string" && typeof row.goal === "string" && typeof row.status === "string"
		&& validText(row.search) && validText(row.planSearch) && typeof row.draft === "boolean"
		&& (row.scope === undefined || Object.prototype.hasOwnProperty.call(scopeNames, row.scope))
		&& Array.isArray(row.activity) && row.activity.every(a =>
			TOPIC_HASH.test(a.route) && !!a.stamp && TOPIC_HASH.test(a.stamp) && !!topicDate(a.date)
			&& validText(a.search) && typeof a.draft === "boolean" && typeof a.question === "boolean" && typeof a.revisit === "boolean"
			&& Array.isArray(a.nodes) && a.nodes.length <= 192 && a.nodes.every(n => typeof n.id === "string" && validText(n.search)
				&& (n.state === undefined || n.state === "draft" || n.state === "question" || n.state === "revisit"))
			&& Array.isArray(a.reviews) && a.reviews.every(r =>
				r.topicId === row.id && r.route === a.route && STUDY_COMMIT_ID.test(r.markId) && !!topicDate(r.date)
				&& typeof r.nodeId === "string" && typeof r.topic === "string" && typeof r.question === "string"
				&& (r.parentQuestion === undefined || typeof r.parentQuestion === "string")
				&& (r.state === "question" || r.state === "revisit")
				&& (!r.interaction || r.interaction === "assessment" || r.interaction === "feedback")));
}

/** Vault-local, disposable display data. Never supplies a session, edit receipt or answer. */
export class TopicHomeIndex {
	private digest = "";
	private blocks?: Record<string, string>;
	private readonly decoded = new Map<string, string>();
	private search?: SearchManifest;
	constructor(private readonly storage?: HomeIndexStorage) {}
	load(): TopicListItem[] {
		try {
			const data = this.storage?.loadLocalStorage(KEY) as { version: number; digest: string; payload: string; search?: SearchManifest } | null;
			// Version 2 stored all strings inline, so matching rows can be reused during migration.
			if (!data || (data.version !== 2 && data.version !== 3) || typeof data.payload !== "string" || data.payload.length > MAX_CHARS || hash(data.payload) !== data.digest) return [];
			const rows: TopicListItem[] = JSON.parse(data.payload);
			if (!Array.isArray(rows) || rows.length > 4096 || !rows.every(validRow)) return [];
			this.digest = data.digest;
			this.search = data.search;
			return rows;
		} catch { return []; }
	}
	private searchBlocks(): Record<string, string> {
		if (!this.blocks) {
			try {
				const raw = this.storage?.loadLocalStorage(SEARCH_KEY);
				if (typeof raw === "string" && raw.length <= MAX_CHARS) {
					const parsed = JSON.parse(raw);
					if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) this.blocks = parsed;
				}
			} catch { /* Missing text is recovered from the corresponding history on demand. */ }
		}
		return this.blocks ??= {};
	}
	searchText(value: SearchText): string | undefined {
		if (typeof value === "string") return value;
		const { digest } = value, known = this.decoded.get(digest);
		if (known !== undefined) return known;
		const block = this.searchBlocks()[digest];
		if (typeof block === "string") try {
			const text = inflateRawSync(Buffer.from(block, "base64"), { maxOutputLength: MAX_TEXT_BYTES }).toString("utf8");
			if (hash(text) === digest) {
				this.decoded.set(digest, text);
				return text;
			}
		} catch { /* Rebuild only this block's history. */ }
		this.search = undefined;
	}
	private saveSearch(texts: Map<string, string | undefined>, remaining: number): void {
		if (!this.storage || (!texts.size && !this.search)) return;
		// A mark can change ordering and review counts without changing any searchable text.
		const keys = hash([...texts.keys()].sort().join(""));
		if (this.search?.keys === keys && this.search.chars <= remaining) return;
		const blocks: Record<string, string> = {};
		remaining -= 2; // Outer braces.
		for (const [key, text] of texts) {
			const overhead = key.length + 6; // Two quoted strings, colon and comma.
			if (remaining <= overhead) break;
			if (text && Buffer.byteLength(text) > MAX_TEXT_BYTES) continue;
			const block = text === undefined ? this.searchBlocks()[key] : deflateRawSync(text, { level: 1 }).toString("base64");
			if (typeof block !== "string" || block.length + overhead > remaining) continue;
			blocks[key] = block;
			remaining -= block.length + overhead;
		}
		const raw = JSON.stringify(blocks);
		this.storage.saveLocalStorage(SEARCH_KEY, raw);
		this.blocks = blocks;
		this.search = texts.size ? { keys, chars: raw.length } : undefined;
		for (const key of this.decoded.keys()) if (!texts.has(key)) this.decoded.delete(key);
	}
	save(items: TopicListItem[]): void {
		if (!this.storage) return;
		try {
			// Reserve the shared budget for verified list and review rows first.
			const rows: string[] = [];
			const texts = new Map<string, string | undefined>();
			let remaining = MAX_CHARS - 2;
			for (const item of items) {
				if (remaining < 256) break;
				if (!item.stamp || item.activity.some(a => !a.stamp)) continue;
				const fields = new Map<string, string | undefined>();
				const row = JSON.stringify(item, (key, value: SearchText) => {
					if (key !== "search" && key !== "planSearch") return value;
					if (typeof value !== "string") { fields.set(value.digest, undefined); return value; }
					if (value.length <= INLINE_CHARS) return value;
					const digest = hash(value);
					fields.set(digest, value);
					return { digest };
				});
				if (row.length + 1 > remaining) continue;
				rows.push(row);
				for (const [digest, text] of fields) if (text || !texts.has(digest)) texts.set(digest, text);
				remaining -= row.length + 1;
			}
			if (!rows.length && !this.digest) return;
			const payload = "[" + rows.join(",") + "]", digest = hash(payload);
			try { this.saveSearch(texts, remaining); } catch { this.search = undefined; }
			if (this.digest === digest) return;
			this.storage.saveLocalStorage(KEY, { version: 3, digest, payload, search: this.search });
			this.digest = digest;
		} catch { /* A missing API or full local storage must not block history. */ }
	}
}
