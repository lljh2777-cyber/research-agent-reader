import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import type { DashboardSettings } from "./settings";
import { QUERY_PREVIEW_MAX_CHARS } from "./query-output-limit";
import { decodeSavedPdfRef } from "../papers/saved-pdf";
import type {
	ExecutionConfig,
	LintReport,
	QuerySession,
	TaskRun,
	TaskRunArtifacts,
	TaskRunStatus,
} from "../types/contracts";
import { normalizeProviderProfile } from "../providers/profile";
import { isCliBackendId } from "../config";
import { normalizeIngestProgress } from "../agent/ingest-progress";
import { decodeIntakeRef } from "../fulltext/contracts";

type UnknownRecord = Record<string, unknown>;

export interface DashboardPersistenceState {
	settings: DashboardSettings;
	taskRuns: TaskRun[];
	querySessions: QuerySession[];
	activeQuerySessionId: string;
	latestLintReport: LintReport | null;
}

export interface DashboardStoredData extends UnknownRecord {
	settings?: UnknownRecord;
	taskRuns?: unknown[];
	querySessions?: unknown[];
	activeQuerySessionId?: string;
	latestLintReport?: unknown;
}

interface SaveWaiter {
	resolve: () => void;
	reject: (error: unknown) => void;
}

interface DashboardPersistenceOptions {
	load: () => Promise<unknown>;
	save: (data: unknown) => Promise<void>;
	getState: () => DashboardPersistenceState;
}

function asRecord(value: unknown): UnknownRecord {
	return value !== null && typeof value === "object" ? value as UnknownRecord : {};
}

function normalizeTaskStatus(value: unknown): TaskRunStatus {
	const status = String(value || "");
	return status === "queued"
		|| status === "running"
		|| status === "done"
		|| status === "failed"
		|| status === "interrupted"
		? status
		: "interrupted";
}

function normalizeExecutionConfig(value: unknown): ExecutionConfig | null {
	const source = asRecord(value);
	const model = String(source.model || "").trim();
	const backend = source.backend === "direct-api"
		? "direct-api"
		: isCliBackendId(source.backend)
			? source.backend
			: "codex-cli";
	if (!model && !isCliBackendId(source.backend)) return null;
	const serviceTier = source.serviceTier === "inherit" && backend === "codex-cli"
		? "inherit"
		: source.serviceTier === "fast" || source.serviceTier === "default"
			? source.serviceTier
			: null;
	return {
		backend,
		providerId: String(source.providerId || ""),
		providerName: String(source.providerName || ""),
		model,
		reasoningEffort: source.reasoningEffort === null
			? null
			: String(source.reasoningEffort || ""),
		serviceTier,
		modelSource: String(source.modelSource || ""),
		reasoningSource: String(source.reasoningSource || ""),
	};
}

/**
 * Restores light-agent artifacts from persisted task runs. Paths are
 * vault-relative only: absolute paths, traversal segments, and oversized
 * values are dropped so a tampered data.json cannot point result buttons
 * outside the vault.
 */
export function normalizeTaskRunArtifacts(value: unknown): TaskRunArtifacts | undefined {
	const source = asRecord(value);
	const normalizeArtifactPath = (raw: unknown): string => {
		const rawText = String(raw || "").trim();
		if (!rawText) return "";
		const candidate = rawText
			.replace(/\\/g, "/")
			.replace(/^\/+/, "");
		// Reject absolute paths (drive-letter or leading slash) and traversal
		// before they can masquerade as vault-relative artifacts.
		if (
			!candidate
			|| rawText.startsWith("/")
			|| rawText.startsWith("\\")
			|| candidate.split("/").includes("..")
			|| /^[A-Za-z]:\//.test(candidate)
		) {
			return "";
		}
		return candidate.slice(0, 1000);
	};
	const articlePath = normalizeArtifactPath(source.articlePath);
	const wikiPath = normalizeArtifactPath(source.wikiPath);
	const filesWritten = Array.isArray(source.filesWritten)
		? source.filesWritten
			.map(normalizeArtifactPath)
			.filter(Boolean)
			.slice(0, 100)
		: [];
	if (!articlePath && !wikiPath && !filesWritten.length) {
		return undefined;
	}
	return { articlePath, wikiPath, filesWritten };
}

function acquisitionReference(value:unknown):TaskRun["acquisitionSource"] {try{return decodeIntakeRef(value);}catch{return undefined;}}
function savedPdfReference(value:unknown):TaskRun["savedPdfSource"] {try{return decodeSavedPdfRef(value);}catch{return undefined;}}
export function normalizeStoredTaskRuns(value: unknown, limit = 30): TaskRun[] {
	if (!Array.isArray(value)) return [];
	const boundedLimit = Math.max(5, Math.min(100, limit));
	const normalized = value.slice(0, 300).map((item) => {
		const source = asRecord(item);
		return {
			id: String(source.id || ""),
			actionId: String(source.actionId || ""),
			label: String(source.label || ""),
			agent: String(source.agent || ""),
			summary: String(source.summary || "").slice(0, 4000),
			executionConfig: normalizeExecutionConfig(source.executionConfig),
			status: normalizeTaskStatus(source.status),
			startedAt: String(source.startedAt || ""),
			finishedAt: String(source.finishedAt || ""),
			exitCode: typeof source.exitCode === "number" ? source.exitCode : null,
			output: String(source.output || "").slice(0, 12000),
			outputPath: String(source.outputPath || "") || undefined,
			error: String(source.error || "").slice(0, 4000),
			cleanupPending: source.cleanupPending === true || undefined,
			completionPending: source.completionPending === true || undefined,
			artifacts: normalizeTaskRunArtifacts(source.artifacts),
			acquisitionSource: source.actionId==="paper-ingest"?acquisitionReference(source.acquisitionSource):undefined,
			savedPdfSource: source.actionId==="paper-ingest"?savedPdfReference(source.savedPdfSource):undefined,
			ingestProgress: normalizeIngestProgress(source.ingestProgress),
		};
	});
	return selectTaskRunsForPersistence(normalized, boundedLimit);
}

function selectTaskRunsForPersistence(taskRuns: TaskRun[], limit: number): TaskRun[] {
	const primary = taskRuns.slice(0, limit);
	const exceptional = taskRuns.slice(limit).filter((run) => (
		run.status === "running"
		|| run.status === "queued"
		|| run.cleanupPending === true
		|| run.completionPending === true
		|| !!run.acquisitionSource
		|| !!run.savedPdfSource
	));
	return [...primary, ...exceptional].slice(0, 300);
}

export function hasPlaintextCredentialFields(value: unknown): boolean {
	if (!value || typeof value !== "object") return false;
	return Object.entries(value).some(([key, child]) => {
		if (
			/(api.?key|access.?token|oauth.?token|github.?token|secret.?value|password)/i.test(key)
			&& key !== "secretId"
		) {
			return Boolean(child);
		}
		return child && typeof child === "object" && hasPlaintextCredentialFields(child);
	});
}

export function sanitizeSettingsForStorage(settings: DashboardSettings): DashboardSettings {
	const sanitized = { ...settings } as DashboardSettings & UnknownRecord;
	Object.keys(sanitized).forEach((key) => {
		if (
			/(api.?key|access.?token|oauth.?token|github.?token|secret.?value|password)/i.test(key)
			&& key !== "secretId"
		) {
			delete sanitized[key];
		}
	});
	if (Object.prototype.hasOwnProperty.call(settings, "topicDefaultProfileId")) {
		sanitized.topicDefaultProfileId = normalizeTopicDefaultProfileId(settings.topicDefaultProfileId);
	}
	if (Object.prototype.hasOwnProperty.call(settings, "topicReasoningEffort")) {
		sanitized.topicReasoningEffort = normalizeTopicReasoningEffort(settings.topicReasoningEffort);
	}
	sanitized.providerProfiles = Array.isArray(settings.providerProfiles)
		? settings.providerProfiles.slice(0, 20).map((profile) => normalizeProviderProfile(profile))
		: [];
	sanitized.activeProviderId = sanitized.providerProfiles.some(
		(profile) => profile.id === settings.activeProviderId && profile.lastTest?.ok,
	)
		? settings.activeProviderId
		: "";
	return sanitized;
}

export function normalizeTopicDefaultProfileId(value: unknown): string {
	return typeof value === "string" ? value.slice(0, 200) : "";
}

const TOPIC_REASONING_EFFORTS = new Set(["", "none", "low", "medium", "high", "xhigh", "max"]);
export function normalizeTopicReasoningEffort(value: unknown): string {
	return typeof value === "string" && TOPIC_REASONING_EFFORTS.has(value) ? value : "";
}

export function createPersistenceSnapshot(state: DashboardPersistenceState): DashboardStoredData {
	const taskHistoryLimit = Math.max(5, Math.min(100, state.settings.taskHistoryLimit || 30));
	const querySessionLimit = Math.max(1, Math.min(30, state.settings.querySessionLimit || 8));
	const queryMessageLimit = Math.max(10, Math.min(100, state.settings.queryMessageLimit || 30));
	return JSON.parse(JSON.stringify({
		settings: sanitizeSettingsForStorage(state.settings),
		taskRuns: selectTaskRunsForPersistence(state.taskRuns, taskHistoryLimit).map((run) => ({
			...run,
			output: String(run.output || "").slice(0, 12000),
			error: String(run.error || "").slice(0, 4000),
		})),
		querySessions: state.querySessions.slice(0, querySessionLimit).map((session) => ({
			...session,
			messages: session.messages.slice(-queryMessageLimit).map((message) => {
				const text = String(message.content || "");
				const content = text.slice(0, QUERY_PREVIEW_MAX_CHARS);
				const contentLength = Math.max(message.contentLength ?? 0, text.length);
				return {
					...message,
					content,
					contentLength: message.role === "assistant" && contentLength > content.length ? contentLength : undefined,
					outputLimitReached: message.outputLimitReached === true ? true : undefined,
					error: String(message.error || "").slice(0, 4000),
				};
			}),
		})),
		activeQuerySessionId: state.activeQuerySessionId,
		latestLintReport: state.latestLintReport,
	})) as DashboardStoredData;
}

/** Leave the last complete configuration readable until its replacement is durable. */
export function desktopSettingsFile(directory: string) {
	const filename = path.join(directory, "data.json");
	let readyToSave = false;
	return {
		async load(): Promise<unknown> {
			try {
				const saved: unknown = JSON.parse((await fs.readFile(filename, "utf8")).replace(/^\uFEFF/, ""));
				if (!saved || typeof saved !== "object" || Array.isArray(saved)) throw new Error("无效的设置格式");
				readyToSave = true;
				return saved;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "ENOENT") {
					readyToSave = true;
					return null;
				}
				readyToSave = false;
				throw new Error("Reader 无法读取已有设置，已保留原文件。");
			}
		},
		async save(data: unknown): Promise<void> {
			if (!readyToSave) throw new Error("Reader 尚未读入设置。");
			const pending = path.join(directory, ".data-" + randomUUID() + ".pending");
			const handle = await fs.open(pending, "wx", 0o600);
			try {
				await handle.writeFile(JSON.stringify(data, null, 2), "utf8");
				await handle.sync();
			} finally {
				await handle.close();
			}
			await fs.rename(pending, filename);
		},
	};
}

export class DashboardPersistence {
	private saveQueue: Promise<void> = Promise.resolve();
	private saveTimer: number | null = null;
	private readonly saveWaiters: SaveWaiter[] = [];

	constructor(private readonly options: DashboardPersistenceOptions) {}

	async load(): Promise<DashboardStoredData> {
		const loaded = await this.options.load();
		const data = asRecord(loaded) as DashboardStoredData;
		if (!data.settings) return data;
		const settings = { ...data.settings };
		let changed = false;
		if (Object.prototype.hasOwnProperty.call(settings, "topicDefaultProfileId")) {
			settings.topicDefaultProfileId = normalizeTopicDefaultProfileId(settings.topicDefaultProfileId);
			changed = true;
		}
		if (Object.prototype.hasOwnProperty.call(settings, "topicReasoningEffort")) {
			settings.topicReasoningEffort = normalizeTopicReasoningEffort(settings.topicReasoningEffort);
			changed = true;
		}
		return changed ? { ...data, settings } : data;
	}

	async save(): Promise<void> {
		const snapshot = createPersistenceSnapshot(this.options.getState());
		this.saveQueue = this.saveQueue
			.catch((error: unknown) => {
				console.error("Previous Dashboard settings save failed", error);
			})
			.then(() => this.options.save(snapshot));
		await this.saveQueue;
	}

	schedule(delayMs = 400): Promise<void> {
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		return new Promise((resolve, reject) => {
			this.saveWaiters.push({ resolve, reject });
			this.saveTimer = window.setTimeout(() => {
				void this.flush();
			}, delayMs);
		});
	}

	async flush(): Promise<void> {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		const waiters = this.saveWaiters.splice(0);
		if (!waiters.length) return this.saveQueue;
		try {
			await this.save();
			waiters.forEach(({ resolve }) => resolve());
		} catch (error) {
			waiters.forEach(({ reject }) => reject(error));
		}
	}
}
