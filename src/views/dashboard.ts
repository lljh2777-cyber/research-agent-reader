import { ItemView, Notice, setIcon, type WorkspaceLeaf } from "obsidian";
import type { DashboardAction, DashboardActionOptions } from "../actions";
import { VIEW_TYPE } from "../config";
import { ActionInputModal, type ActionRunnerKind, type ExecutionOverrides } from "../modals/action-input";
import { TaskResultModal } from "../modals/task-result";
import { parsePaperIngestInput, type PaperIngestFlowOptions } from "../agent/paper-ingest-flow";
import type { AgentLoopRunOutcome } from "../agent/agent-loop-service";
import { ingestTaskResult } from "../agent/ingest-task-result";
import { serializeActionRequest } from "../runtime/action-request";
import type { DashboardProcessEvent, DashboardProcessResult, ExecutionConfig, PluginHost, TaskRun } from "../types/contracts";
import type { ReadingEntry } from "../reading/entry";
import { recentReading, readingResumeNode, readingTitle } from "../reading/catalog";
import { clipperDirectory, hasCurrentReadingFile } from "../library/clipper";
import { canResumeSplit, splitEntryPosition } from "../reader/manual-split";
import type { ReadingWorkspaceService } from "../reading/workspace";
import { dashboardTaskTitle } from "../services/dashboard-presentation";
import { renderIngestProgress } from "./ingest-progress";
import { ReadingHeatmap } from "./reading-heatmap";
import { readingLanguageHint } from "../reader/reading-file-tree";

interface DashboardHost extends PluginHost {
	subscribeTaskRuns?(listener: (progressOnly?: boolean) => void): () => void;
	getRunningTaskRun(actionId: string): TaskRun | null;
	stopTaskRun(runId: string): boolean;
	activateQueryWikiView(initialInput?: string): Promise<void>;
	openFulltextAcquisition(mode?: "production" | "demo", jobId?: string): void;
	activateReadingWorkspace(entry?: ReadingEntry): Promise<void>;
	openLearningRecord(sessionId: string, nodeId: string): Promise<void>;
	activatePaperLibrary(): Promise<void>;
	openSavedPaperFile(filename: string): Promise<void>;
	openClippedPaper(key: string): Promise<unknown>;
	activateLearningSpace(entry?: import("../learning/entry").LearningEntry): Promise<void>;
	getReadingWorkspace?(): ReadingWorkspaceService;
	supportsFast(model: string): boolean;
	lightPaperIngestAvailable(): { ready: boolean; reason: string };
	lightAgentMineruReady(): boolean;
	getActiveDirectProviderSummary(): { name: string; model: string } | null;
	runLightPaperIngest(
		runId: string,
		options: PaperIngestFlowOptions,
		profileId: string,
		hooks?: { onEvent?: (event: DashboardProcessEvent) => void },
	): Promise<AgentLoopRunOutcome>;
	getLightAgentRunResult(runId: string): AgentLoopRunOutcome | null;
	runVaultAction(
		runId: string,
		action: DashboardAction,
		input: string,
		executionConfig?: ExecutionConfig | null,
	): Promise<DashboardProcessResult>;
}

interface ResumeEntry {
	title: string;
	position: string;
	time: number;
	open(): Promise<unknown>;
}

export class DashboardView extends ItemView {
	private reading?: ReadingWorkspaceService;
	private unsubscribeTasks?: () => void;
	private unsubscribeReading?: () => void;
	private readonly stoppingRunIds = new Set<string>();
	private resume?: HTMLButtonElement;
	private resumeTitle?: HTMLElement;
	private resumePosition?: HTMLElement;
	private heatmap?: ReadingHeatmap;
	private failure?: HTMLElement;
	private openedAt = 0;
	private seenFailure = "";
	private progress?: HTMLElement;
	private history?: HTMLDetailsElement;
	private historyRows?: HTMLElement;

	constructor(leaf: WorkspaceLeaf, private readonly plugin: DashboardHost) { super(leaf); }

	getViewType(): string { return VIEW_TYPE; }
	getDisplayText(): string { return "研究工作台"; }
	getIcon(): string { return "layout-dashboard"; }

	async onOpen(): Promise<void> {
		this.openedAt = Date.now();
		this.renderDashboard();
		this.unsubscribeTasks = this.plugin.subscribeTaskRuns?.(progressOnly => {
			if (progressOnly) this.refreshIngestProgress();
			else this.refreshTasks();
		});
		this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.refreshResume()));
		const mount = this.resume;
		try {
			const reading = this.plugin.getReadingWorkspace?.();
			if (!reading) return;
			await reading.ready();
			if (Object.keys(this.plugin.settings.clipperProgress).length || [...reading.repository.sessions.values()].some(s => s.source.path.startsWith("@paper-clipper/"))) {
				await clipperDirectory(this.app)?.ensureIndex();
			}
			if (!this.resume || this.resume !== mount) return;
			this.reading = reading;
			this.unsubscribeReading = reading.repository.subscribe(() => this.refreshResume());
			this.refreshResume();
		} catch {
			// Library navigation and saved file positions remain available during session recovery.
		}
	}

	async onClose(): Promise<void> {
		this.unsubscribeTasks?.();
		this.unsubscribeReading?.();
		this.unsubscribeTasks = undefined;
		this.unsubscribeReading = undefined;
		this.reading = undefined;
		this.resume = undefined;
		this.resumeTitle = undefined;
		this.resumePosition = undefined;
		this.heatmap = undefined;
		this.failure = undefined;
		this.progress = undefined;
		this.history = undefined;
		this.historyRows = undefined;
		this.contentEl.empty();
	}

	renderDashboard(): void {
		this.contentEl.empty();
		this.contentEl.addClass("agent-dashboard-view");
		const shell = this.contentEl.createDiv("agent-dashboard-shell");
		const header = shell.createEl("header", { cls: "agent-dashboard-header" });
		const title = header.createDiv("agent-dashboard-title-block");
		title.createEl("h1", { text: this.getDisplayText() });
		header.createSpan({ cls: "agent-dashboard-vault-chip", text: this.app.vault.getName() });

		const main = shell.createEl("main", { cls: "agent-dashboard-home" });
		this.resume = main.createEl("button", { cls: "agent-dashboard-resume", attr: { type: "button" } });
		this.resume.createSpan({ cls: "agent-dashboard-resume-label", text: "继续阅读" });
		this.resumeTitle = this.resume.createSpan("agent-dashboard-resume-title");
		this.resumePosition = this.resume.createSpan("rar-resume-position");
		this.refreshResume();
		const actions = main.createEl("nav", { cls: "agent-dashboard-primary-actions", attr: { "aria-label": "工作台入口" } });
		for (const [id, label, icon, open] of [
			["paper-library", "文献库", "library-big", () => this.plugin.activatePaperLibrary()],
			["topic-learning", "主题学习", "git-branch", () => this.plugin.activateLearningSpace({ kind: "topic" })],
		] as const) {
			const button = actions.createEl("button", { cls: "agent-dashboard-action-button is-primary", attr: { type: "button", "data-action-id": id } });
			setIcon(button.createSpan({ cls: "agent-dashboard-action-icon", attr: { "aria-hidden": "true" } }), icon);
			button.createSpan({ cls: "agent-dashboard-action-label", text: label });
			button.onclick = () => { void this.navigate(button, open); };
		}

		this.heatmap = new ReadingHeatmap(main);
		this.refreshReadingTime();
		this.progress = main.createDiv("ingest-progress");
		this.failure = main.createDiv("rar-task-failure");
		this.history = main.createEl("details", { cls: "agent-dashboard-history" });
		this.history.createEl("summary", { text: "任务记录" });
		this.historyRows = this.history.createDiv("agent-dashboard-table-list");
		this.history.ontoggle = () => this.refreshHistory();
		this.refreshTasks();
	}

	refreshReadingTime(): void {
		if (this.plugin.settings.readingTime) this.heatmap?.refresh(this.plugin.settings.readingTime);
	}

	private async navigate(button: HTMLButtonElement, open: () => Promise<unknown>): Promise<void> {
		if (button.disabled) return;
		button.disabled = true;
		try { await open(); }
		catch (error) { new Notice(error instanceof Error ? error.message : String(error)); }
		finally { button.disabled = false; }
	}

	private refreshResume(): void {
		const button = this.resume;
		if (!button || !this.resumeTitle) return;
		let latest: ResumeEntry | undefined;
		for (const [key, progress] of Object.entries(this.plugin.settings.clipperProgress || {})) {
			if (!hasCurrentReadingFile(this.app, "@paper-clipper/" + key + "/paper.md")) continue;
			const time = Date.parse(progress?.date);
			if (progress?.title && time > (latest?.time || 0)) {
				const layout = progress.layout === "bilingual" || (!progress.layout && progress.position) ? "中英对照"
					: progress.layout === "zh-CN" ? "中文 MD" : progress.layout === "en" ? "英文 MD" : "";
				const position = [layout, progress.section === "正文" ? "" : progress.section].filter(Boolean).join(" · ");
				latest = { title: progress.title, position, time, open: () => this.plugin.openClippedPaper(key) };
			}
		}
		for (const [path, place] of Object.entries(this.plugin.settings.paperReadingPlaces || {})) {
			if (!(place?.updated > (latest?.time || 0))) continue;
			const file = this.app.vault.getFileByPath(path);
			if (!file) continue;
			const cache = this.app.metadataCache.getFileCache(file);
			const metadataTitle = cache?.frontmatter?.title;
			const folder = file.parent?.name === "_extraction" ? file.parent.parent : file.parent;
			const fallback = /^(paper(?:\.zh-CN)?|article|source)$/i.test(file.basename) ? folder?.name || file.basename : file.basename;
			const title = typeof metadataTitle === "string" && metadataTitle.trim() || fallback;
			let position: string;
			const splitPosition = place.split?.entry === path ? splitEntryPosition(place.split) : undefined;
			if (canResumeSplit(place.split, path, p => !!this.app.vault.getFileByPath(p))) position = place.split.mode === "bilingual" ? "中英对照" : "MD 与 PDF 对照 · PDF 第 " + place.split.pdfPage + " 页";
			else if (place.reference) position = place.reference.bilingual ? "中英对照" : place.reference.mode === "visuals" ? "正文与配图" : "正文与 PDF 对照";
			else if (/\.pdf$/i.test(path)) {
				const page = splitPosition?.page ?? place.page;
				position = page ? "PDF · 第 " + page + " 页" : "PDF";
			} else {
				const lang = readingLanguageHint(path);
				const format = lang === "zh-CN" ? "中文 MD" : lang === "en" || path.endsWith("/paper.md") ? "英文 MD" : "Markdown";
				const line = splitPosition?.line ?? place.line;
				const heading = typeof line === "number" && cache?.headings?.filter(h => h.position.start.line <= line).pop();
				position = heading ? format + " · " + heading.heading : format;
			}
			latest = { title, position, time: place.updated, open: () => this.plugin.openSavedPaperFile(path) };
		}
		if (this.reading) {
			for (const session of recentReading(this.reading.repository.sessions.values(), "reading", false, "paper")) {
				if (!hasCurrentReadingFile(this.app, session.source.path)) continue;
				const time = Date.parse(session.lastOpenedAt || session.updatedAt);
				const node = readingResumeNode(session);
				if (time > (latest?.time || 0)) latest = {
					title: readingTitle(session), time,
					position: ["论文带读", node?.title].filter(Boolean).join(" · "),
					open: () => node ? this.plugin.openLearningRecord(session.id, node.id) : this.plugin.activateReadingWorkspace({ sessionId: session.id }),
				};
			}
		}
		button.hidden = !latest;
		button.parentElement?.classList.toggle("has-resume", Boolean(latest));
		const entry = latest;
		if (entry) {
			this.resumeTitle.setText(entry.title);
			if (this.resumePosition) { this.resumePosition.setText(entry.position); this.resumePosition.hidden = !entry.position; }
			button.title = entry.title;
		}
		button.onclick = entry ? () => { void this.navigate(button, entry.open); } : null;
	}

	private refreshIngestProgress(): void {
		if (!this.progress) return;
		const run = this.plugin.getRunningTaskRun("paper-ingest");
		renderIngestProgress(this.progress, run, {
			stop: () => { if (run) this.requestStopRun(run); },
			review: () => { if (run) this.focusIntakeConfirmation(run.id); },
			stopping: Boolean(run && this.stoppingRunIds.has(run.id)),
		});
	}

	private focusIntakeConfirmation(id: string): void {
		const docs = new Set<Document>([this.contentEl.ownerDocument, document]);
		this.app.workspace.iterateAllLeaves(leaf => docs.add(leaf.view.containerEl.ownerDocument));
		for (const doc of docs) {
			const panel = Array.from(doc.querySelectorAll<HTMLElement>("[data-ingest-confirmation]")).find(el => el.dataset.ingestConfirmation === id);
			if (!panel) continue;
			doc.defaultView?.focus();
			panel.querySelector<HTMLElement>("input, select, button:not(:disabled)")?.focus();
			return;
		}
		new Notice("正在准备文献核对窗口，就绪后会自动打开");
	}

	private refreshTasks(): void {
		if (!this.history) return;
		for (const id of this.stoppingRunIds) {
			const run = this.plugin.getTaskRun(id);
			if (!run || (run.status !== "running" && run.status !== "queued")) this.stoppingRunIds.delete(id);
		}
		this.refreshIngestProgress();
		const runs = this.plugin.getTaskRuns();
		const intake = runs.find(run => run.actionId === "paper-ingest");
		if (this.failure) {
			const box = this.failure;
			box.empty();
			box.hidden = !intake || intake.status !== "failed" || !(Date.parse(intake.finishedAt) >= this.openedAt) || intake.id === this.seenFailure;
			if (!box.hidden && intake) {
				box.createSpan({ text: "入库失败", attr: { role: "status" } });
				box.createEl("button", { text: "查看原因", attr: { type: "button" } }).onclick = () => {
					this.seenFailure = intake.id;
					box.hidden = true;
					this.openTaskResult(intake);
				};
			}
		}
		this.history.hidden = runs.length === 0;
		this.refreshHistory(runs);
	}

	private refreshHistory(runs?: TaskRun[]): void {
		if (!this.history || !this.historyRows) return;
		this.historyRows.empty();
		if (!this.history.open) return;
		for (const run of runs || this.plugin.getTaskRuns()) {
			const row = this.historyRows.createDiv("agent-dashboard-history-entry");
			const result = row.createEl("button", { cls: "agent-dashboard-run-row", attr: { type: "button", "data-run-id": run.id, title: run.summary || run.label } });
			const title = dashboardTaskTitle(run);
			const copy = result.createSpan("agent-dashboard-run-copy");
			copy.createSpan({ cls: "agent-dashboard-row-title", text: title === run.label ? title : run.label + " · " + title });
			const started = new Date(run.startedAt);
			if (Number.isFinite(started.getTime())) copy.createEl("small", { cls: "agent-dashboard-row-type", text: started.toLocaleString() });
			result.createSpan({ cls: "agent-dashboard-status-badge agent-dashboard-status-" + run.status, text: this.displayStatus(run.status) });
			result.onclick = () => {
				const current = this.plugin.getTaskRun(run.id);
				if (current) this.openTaskResult(current);
			};
			if ((run.status === "running" || run.status === "queued") && this.plugin.getRunningTaskRun(run.actionId)?.id === run.id) {
				const stop = row.createEl("button", { text: this.stoppingRunIds.has(run.id) ? "停止中" : "停止", attr: { type: "button", "aria-label": "停止" + run.label } });
				stop.disabled = this.stoppingRunIds.has(run.id);
				stop.onclick = () => this.requestStopRun(run);
			}
		}
	}

	requestStopRun(run: TaskRun): void {
		if (this.stoppingRunIds.has(run.id)) return;
		if (this.plugin.stopTaskRun(run.id)) {
			this.stoppingRunIds.add(run.id);
			new Notice("正在停止：" + run.label);
		} else {
			new Notice("任务进程已经结束");
		}
		this.refreshTasks();
	}

	openAction(
		action: DashboardAction,
		options: { initialInput?: string } = {},
	): void {
		if (!action.enabled) {
			new Notice(`${action.label}将在后续阶段接入`);
			return;
		}
		if (action.queryView) {
			void this.plugin.activateQueryWikiView(options.initialInput || "");
			return;
		}
		if (action.id === "fulltext-acquisition") { this.plugin.openFulltextAcquisition(); return; }
		if (action.id === "pdf-xray" || action.id === "code-analysis") {
			const code = action.id === "code-analysis";
			void this.plugin.activateReadingWorkspace({ domain: code ? "code" : "paper" }).catch(error => new Notice(String(error)));
			return;
		}
		if (this.plugin.isActionRunning(action.id)) {
			new Notice(`${action.label}正在运行`);
			return;
		}
		if (action.ai || action.requiresInput) {
			new ActionInputModal(this.app, this.plugin, action, ({ input, overrides, options: actionOptions, runner }) => {
				void this.executeAction(action, input, overrides, actionOptions, runner);
			}, options).open();
			return;
		}
		void this.executeAction(action, "");
	}

	async executeAction(
		action: DashboardAction,
		input: string,
		executionOverrides: ExecutionOverrides = {},
		actionOptions: DashboardActionOptions = {},
		runner: ActionRunnerKind = "cli-agent",
	): Promise<void> {
		if (action.id === "paper-ingest" && runner === "light-agent") {
			await this.executeLightPaperIngest(action, input, actionOptions);
			return;
		}
		const summary = input.trim().split(/\r?\n/)[0].slice(0, 160) || action.description;
		const requestPayload = serializeActionRequest(
			action,
			input,
			actionOptions,
			this.plugin.settings.mineruExecutable,
			this.plugin.settings.mineruBaseUrl,
		);
		const backendId = executionOverrides.backend === "claude-code"
			? "claude-code"
			: executionOverrides.backend === "opencode"
				? "opencode"
				: "codex-cli";
		const executionConfig = action.ai
			? this.plugin.resolveCliActionExecutionConfig(
				action,
				backendId,
				executionOverrides,
			)
			: null;
		let run: TaskRun | null = null;
		let completedRun;
		try {
			run = await this.plugin.startTaskRun(action, summary, executionConfig);

			const result = await this.plugin.runVaultAction(run.id, action, requestPayload, executionConfig);
			const output = this.formatProcessOutput(result);
			const lintCompletedWithFindings = action.id === "vault-lint"
				&& result.exitCode === 1
				&& result.stdout.includes("Vault lint: score");
			const repairCompletedWithFindings = action.id === "vault-lint-fix"
				&& result.exitCode === 1
				&& result.stdout.includes("Post-repair vault lint:");
			const interrupted = result.exitCode === 130
				|| (result.events || []).some((event) => event.type === "status" && event.stage === "stopped");
			const rollbackEvent = [...(result.events || [])]
				.reverse()
				.find((event) => event.type === "change-manifest");
			const rollbackCompleted = rollbackEvent?.status === "rolled-back";
			const rollbackIncomplete = rollbackEvent?.status === "rollback-incomplete";
			const status = interrupted
				? "interrupted"
				: result.exitCode === 0 || lintCompletedWithFindings || repairCompletedWithFindings
					? "done"
					: "failed";
			completedRun = await this.plugin.finishTaskRun(run.id, {
				status,
				exitCode: result.exitCode,
				output,
				error: status === "failed"
					? `进程退出码：${result.exitCode}`
					: status === "interrupted"
						? rollbackIncomplete
							? "任务已手动停止，但自动回滚不完整，请检查变更清单"
							: rollbackCompleted
								? "任务已手动停止，修改已自动回滚"
								: "任务已手动停止"
						: "",
			});
			const completionMessage = lintCompletedWithFindings
				? "知识库体检已完成，发现待处理项"
				: repairCompletedWithFindings
					? "体检修复已完成，仍有待处理项"
					: `${action.label}已完成`;
			new Notice(
				status === "done"
					? completionMessage
					: status === "interrupted"
						? rollbackIncomplete
							? `${action.label}已停止，但回滚不完整`
							: rollbackCompleted
								? `${action.label}已停止，修改已回滚`
								: `${action.label}已停止`
						: `${action.label}执行失败`,
			);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			completedRun = run ? await this.plugin.finishTaskRun(run.id, {
				status: "failed",
				exitCode: null,
				output: "",
				error: message,
			}) : null;
			new Notice(`${action.label}执行失败：${message}`);
		}

		if (completedRun) {
			this.openTaskResult(completedRun);
		}
	}

	/**
	 * 文献入库 through the in-plugin bounded agent loop: no CLI process, the
	 * Direct API profile is the brain and the loop only exposes allowlisted
	 * tools. Mirrors executeAction's TaskRun lifecycle.
	 */
	async executeLightPaperIngest(
		action: DashboardAction,
		input: string,
		actionOptions: DashboardActionOptions,
	): Promise<void> {
		const availability = this.plugin.lightPaperIngestAvailable();
		if (!availability.ready) {
			new Notice(`轻量 Agent 不可用：${availability.reason}`);
			return;
		}
		const profileId = this.plugin.settings.activeProviderId;
		const providerSummary = this.plugin.getActiveDirectProviderSummary();
		const summary = input.trim().split(/\r?\n/)[0].slice(0, 160) || "轻量 Agent 文献入库";
		// One authoritative parse at the input boundary: quotes stripped,
		// file:// URLs resolved, the path separated from the notes so local
		// directories never leak into the model prompt.
		const parsedInput = parsePaperIngestInput(input);
		const flowOptions: PaperIngestFlowOptions = {
			sourcePdfPath: parsedInput.sourcePdfPath,
			requestNotes: parsedInput.requestNotes,
			identityCandidateTitle: String(actionOptions.identityCandidateTitle || "").trim().slice(0, 500),
			identityCandidateDoi: String(actionOptions.identityCandidateDoi || "").trim().slice(0, 200),
			createArticleMarkdown: actionOptions.createArticleMarkdown !== false,
			createArticleWiki: actionOptions.createArticleWiki !== false,
			articleWikiSource: actionOptions.articleWikiSource === "pdf"
				? "pdf"
				: actionOptions.articleWikiSource === "article"
					? "article"
					: "auto",
			mineruModel: actionOptions.mineruModel === "pipeline" || actionOptions.mineruModel === "auto"
				? actionOptions.mineruModel
				: "vlm",
			mineruLanguage: actionOptions.mineruLanguage || "en",
			mineruOcr: actionOptions.mineruOcr === true,
			mineruFormula: actionOptions.mineruFormula !== false,
			mineruTable: actionOptions.mineruTable !== false,
			mineruPages: actionOptions.mineruPages || "",
			mineruTimeoutSeconds: Math.max(60, Math.min(1800, Math.round(Number(actionOptions.mineruTimeoutSeconds)) || 600)),
			mineruIncludeSourcePdf: actionOptions.mineruIncludeSourcePdf === true,
			remoteUploadConfirmed: actionOptions.mineruRemoteConfirmed === true,
		};
		if (flowOptions.createArticleMarkdown && !flowOptions.remoteUploadConfirmed) {
			new Notice("请先勾选「确认远程处理」：PDF 将发送至 MinerU 服务");
			return;
		}
		const executionConfig: ExecutionConfig = {
			backend: "direct-api",
			providerId: profileId,
			providerName: providerSummary?.name || "Direct API",
			model: providerSummary?.model || "",
			reasoningEffort: null,
			serviceTier: null,
		};
		let run: TaskRun | null = null;
		let completedRun: TaskRun | null = null;
		try {
			run = await this.plugin.startTaskRun(action, summary, executionConfig);

			const outcome = await this.plugin.runLightPaperIngest(run.id, flowOptions, profileId);
			const conflict = outcome.result?.status === "conflict";
			const duplicate = outcome.result?.status === "completed"
				&& outcome.exitCode === 0
				&& !outcome.result.wikiPath
				&& !outcome.result.articlePath
				&& (outcome.result.duplicates.length > 0 || outcome.result.notes.some((note) => note.includes("已存在完全相同文献")));
			const updates = ingestTaskResult(outcome);
			const status = updates.status;
			completedRun = await this.plugin.finishTaskRun(run.id, updates);
			new Notice(
				status === "done"
					? duplicate
						? "已存在完全相同文献，跳过生成（详见任务结果）"
						: conflict
							? "文献入库发现冲突，详见任务结果"
							: `${action.label}已完成（轻量 Agent）`
					: status === "interrupted"
						? `${action.label}已停止`
						: `${action.label}未完成（轻量 Agent）`,
			);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			completedRun = run ? await this.plugin.finishTaskRun(run.id, {
				status: "failed",
				exitCode: null,
				output: "",
				error: message,
			}) : null;
			new Notice(`${action.label}执行失败：${message}`);
		}

		if (completedRun) {
			this.openTaskResult(completedRun);
		}
	}

	openTaskResult(run: TaskRun): void {
		if (run.actionId === "fulltext-acquisition") { this.plugin.openFulltextAcquisition("production", run.id); return; }
		new TaskResultModal(this.app, this.plugin, run).open();
	}

	formatProcessOutput(result: DashboardProcessResult): string {
		const parts: string[] = [];
		if (result.stdout.trim()) {
			parts.push(result.stdout.trim());
		}
		if (result.stderr.trim()) {
			parts.push(`运行日志\n${result.stderr.trim()}`);
		}
		return parts.join("\n\n").slice(0, 120000) || "任务未返回文本输出。";
	}

	displayStatus(status: string): string {
		return {
			done: "已完成",
			failed: "失败",
			interrupted: "已中断",
			queued: "排队中",
			running: "运行中",
		}[status] || status;
	}
}
