import { resolvePaperProfileId } from "./reading/paper-agent";
import { gptAnnotationRequest, gptOptions, supportsGptAnnotations } from "./annotations/gpt-options";
import { KnowledgeFinder, KNOWLEDGE_FINDER } from "./views/knowledge-finder";
import { AnnotationHighlights } from "./annotations/annotation-highlights";
import {
	FileSystemAdapter,
	MarkdownView,
	Menu,
	Modal,
	Notice,
	Plugin,
	TFile,
	normalizePath,
	parseYaml,
	setIcon,
	type WorkspaceLeaf,
} from "obsidian";

import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { AcquisitionService } from "./fulltext/service";
import { readPaperLibrary } from "./library/reader";
import { topicPdfSources } from "./topic-learning/library-pdfs";
import { libraryNavigation } from "./library/browser";
import type { LibraryObjectSummary } from "./library/types";
import { PaperLibraryView, PAPER_LIBRARY_VIEW_TYPE } from "./views/paper-library";
import { ManualSplitReaderView, MANUAL_SPLIT_VIEW_TYPE } from "./views/manual-split-reader";
import { SplitOutlineView, SPLIT_OUTLINE_VIEW_TYPE } from "./views/split-outline";
import { ReadingModePicker, chooseReadingFile, chooseBilingualReadingFile, type ReadingChoice } from "./views/reading-mode-picker";
import { bilingualFileOrder } from "./reader/reading-file-tree";
import { canResumeSplit, normalizeManualSplit, splitEntryPosition, type ManualSplitState } from "./reader/manual-split";
import { choosePaperReadingFile, clipperVaultFile, paperReadingFiles, type PaperReadingPlace } from "./reader/paper-files";
import { documentLearningEntry, type LearningEntry, type TopicLearningEntry, type TopicPassage } from "./learning/entry";
import { TopicLearningService } from "./topic-learning/service";
import { TopicSessionStore } from "./topic-learning/store";
import { TopicLearningView, TOPIC_LEARNING_VIEW_TYPE } from "./views/topic-learning";
import { TopicStudyService } from "./topic-learning/study-service";
import { TopicStudyStore } from "./topic-learning/study-store";
import { TopicStudyExports } from "./topic-learning/export";
import { isTopicSessionExport } from "./topic-learning/export-path";
import { TopicStudyView, TOPIC_STUDY_VIEW_TYPE, type TopicModelOption } from "./views/topic-study";
import { libraryMineruVerifier } from "./library/mineru-verifier";
import { JournalPaperRecordStore, readPaperRecordIdentities } from "./library/record-store";
import { PaperRecordService, type PaperRecordEdit } from "./library/record-service";
import { MetadataIntakeService, type PaperIntakeContext, type MetadataSource } from "./library/metadata-intake";
import { savedPaperContext } from "./library/paper-continuation";
import type { LibraryPaper } from "./library/types";
import { loadSourcePackage } from "./sources/package";
import { MetadataIntakeModal } from "./views/metadata-intake";
import { LocalPdfIntakeService } from "./papers/local-pdf-intake";
import { LocalPdfIntakeModal } from "./views/local-pdf-intake";
import { IdentityResolver } from "./fulltext/identity-resolver";
import { AcquisitionRepository } from "./fulltext/repository";
import { FileAcquisitionStorage } from "./fulltext/file-storage";
import { DemoAcquisitionBackend } from "./fulltext/demo-backend";
import { FulltextAcquisitionModal } from "./fulltext/modal";
import { acquisitionTaskRun } from "./fulltext/task-run";
import { HttpsSourceTransport } from "./fulltext/transport";
import { PmcAcquisitionBackend } from "./fulltext/pmc-backend";
import { AcquiredPdfPreview } from "./fulltext/pdf-preview";
import { openAcquiredIntake, openSavedPdfIntake } from "./fulltext/intake-modal";
import { readSavedPdf as loadSavedPdf, decodeSavedPdfRef, type SavedPdfRef } from "./papers/saved-pdf";
import { TaskResultModal } from "./modals/task-result";
import { validateAcquiredIntake } from "./fulltext/intake-adapter";
import { decodeIntakeRef, type AcquisitionIntakeRef } from "./fulltext/contracts";
import { SourceIntakeService } from "./papers/source-intake";
import { createVaultCatalog, sourceIndexIO } from "./papers/vault-catalog";
import { FileSourceStorage } from "./sources/storage";
import { readDashboardCuration, type CurationNavigation } from "./services/dashboard-curation";
import { libraryCodeLinks, codeLinkStillPresent, type LibraryCodeLink } from "./library/code-links";
import { openSourceSave } from "./papers/source-save-modal";
import { readStandaloneBilingual, isTranslationPath } from "./annotations/bilingual";
import { ANNOTATION_COLORS, annotationColorLabel, hasPersonalAnnotation, normalizeAnnotationColorMeanings, type AnnotationColor, type AnnotationColorChoice } from "./annotations/colors";
import { JatsIntakeService } from "./jats/intake";
import { openJatsSave } from "./jats/modal";
import { JatsWikiService } from "./jats/wiki-service";
import { openJatsWiki } from "./jats/wiki-modal";
import { commitSourceNote } from "./agent/tools";
import { runBoundedAgentLoop } from "./agent/loop";
import { matchStructuredReference, validateStructuredReference, structuredLocationLabel } from "./reading/structured-reference";
import { renderAuthorizedPdfIdentityPage } from "./agent/pdf-identity";
import { catalogIntake, legacyCatalogAssociation } from "./papers/agent-intake";
import type { AcquisitionMode } from "./fulltext/contracts";
import { IngestRecords, validateIngestRequestForTask } from "./agent/ingest-records";
import { openIngestContinuation } from "./views/ingest-continuation";
import { IngestRegistrationController } from "./views/ingest-registration";
import { ingestSteps, normalizeIngestProgress, type IngestProgress } from "./agent/ingest-progress";

import { ACTION_BY_ID, ARCHIVE_ANNOTATION_ACTION, type DashboardAction } from "./actions";
import {
	DEFAULT_SETTINGS,
	describeCliExecutable,
	findPreferredClaudeExecutable,
	findPreferredCodexExecutable,
	findPreferredMineruExecutable,
	findPreferredObsidianCliExecutable,
	findPreferredOpenCodeExecutable,
	getClaudeDefaultModelLabel,
	getCodexDefaultModelLabel,
	getOpenCodeDefaultModelLabel,
	inferLegacyClaudeConfigSource,
	isManagedCodexExecutable,
	migrateLegacySettingsKeys,
	normalizeActionExecutionDefaults,
	normalizeReaderMarkdownFolders,
	normalizeReaderModeSettings,
} from "./runtime/settings";
import type { DashboardSettings } from "./runtime/settings";
import { reconcilePublishedVaultTree } from "./runtime/vault-tree-reconcile";
import {
	ObsidianCliService,
	type ObsidianCliConnectionResult,
	type ObsidianCliProbeState,
} from "./runtime/obsidian-cli";
import { DashboardLifecycleState } from "./runtime/lifecycle-state";
import {
	DashboardPersistence,
	desktopSettingsFile,
	hasPlaintextCredentialFields,
	normalizeTaskRunArtifacts,
	normalizeStoredTaskRuns,
	normalizeTopicDefaultProfileId,
	normalizeTopicReasoningEffort,
	sanitizeSettingsForStorage,
} from "./runtime/persistence";
import {
	cleanupTaskRunStorage,
	deleteQueryAnswerFiles,
	deleteTaskRunOutput as deletePersistedTaskRunOutput,
	listQueryAnswerFiles,
	readQueryAnswerFile,
	readTaskRunCompletion,
	readTaskRunOutput,
	writeQueryAnswerFile,
	writeTaskRunOutput,
} from "./runtime/task-output-persistence";
import { ProcessExecutionService } from "./runtime/process-execution";
import { runMineruProcessCommand } from "./runtime/mineru-process";
import { AgentLoopService, type AgentLoopRunOutcome } from "./agent/agent-loop-service";
import { ReadingAssistantService } from "./assistant/service";
import { probeReadingSchema } from "./assistant/probe";
import { structuredProfileKey, supportsReadingSchema } from "./providers/structured";
import { FileAssistantStorage } from "./assistant/store";
import { ReadingAssistantModal } from "./views/reading-assistant";
import { readReadingOutcomes } from "./reading/outcomes";
import { resolveAssistantAction, safeAssistantExportPath } from "./assistant/action-results";
import type { AssistantExecution } from "./assistant/types";
import { inKnowledgeScope, queryDois, contentHash as assistantHash } from "./retrieval/chunks";
import type { PaperIngestFlowOptions } from "./agent/paper-ingest-flow";
import { VaultLintService } from "./services/vault-lint";
import { makeVaultSourcePathResolver, readVaultEvidencePackets } from "./services/vault-evidence";
import { queryNoteFolder, saveQueryAnswerNote } from "./services/query-note";
import { chooseAnswerText, type AnswerText } from "./query/answer-text";
import { searchTavily, type WebSearchHttpDeps } from "./services/web-search";
import { AgentDashboardSettingTab } from "./settings/settings-tab";
import { requestHumanIdentityConfirmation } from "./modals/human-identity-confirmation";
import { CodePracticeView } from "./views/code-practice";
import { subscribeLibraryChanges } from "./library/clipper-changes";
import { clipperDirectory, hasCurrentReadingFile, isClipperPath, useVaultClippings } from "./library/clipper";
import { searchTopicMaterials } from "./topic-learning/vault-materials";
import { previewPlanPapers } from "./topic-learning/plan-materials";
import { paperRefs, parseTopicFileRef, type TopicCitation, type TopicMaterials } from "./topic-learning/materials";
import { readPdfBytes } from "./annotations/native-pdf-excerpt";
import { libraryDirectories, setLibraryDirectories, isAnnotationFile, isArticleAnnotationPath, noteDirectory, type LibraryDirectories } from "./runtime/library-directories";
import { LibraryManagementModal, ensureLibraryFolder } from "./views/library-management";
import { CLIPPER_READER, ClipperReaderView, type ClipLayout } from "./views/clipper-reader";
import { DashboardView } from "./views/dashboard";
import { normalizeReadingTime } from "./reader/reading-time";
import { trackForegroundReading } from "./reader/foreground-reading";
import { MineruReaderView } from "./views/mineru-reader";
import { QueryWikiView } from "./views/query-wiki";
import { LegacyQueryHistoryModal } from "./views/legacy-query-history";
import { QueryTaskService } from "./query/query-task-service";
import { ReadingWorkspaceView } from "./views/reading-workspace";
import { ReadingWorkspaceService } from "./reading/workspace";
import { ReadingEngine } from "./reading/engine";
import { readingHash } from "./reading/document";
import { CODEX_DEFAULT_MODEL_LABEL, DirectReadingBackend, CodexReadingBackend } from "./reading/backend";
import { READING_VIEW_TYPE, type ReadingBackend, type ReadingSession } from "./reading/types";
import { latestReading, readingResumeNode } from "./reading/catalog";
import { InlinePaperReading } from "./views/inline-paper-reading";
import type { BilingualReader } from "./views/bilingual-reader";
import { paperGuideEntry, readingEntryDomain } from "./reading/entry";
import { readingRecipient } from "./reading/question-status";
import { LearningLibrary } from "./curation/learning";
import { CurationService } from "./curation/service";
import { CurationWriter } from "./curation/writer";
import { FileCurationStore } from "./curation/store";
import { KnowledgeDraftStore } from "./curation/draft-store";
import { readDraftMaterial } from "./curation/draft";
import { KnowledgeDraftsModal } from "./views/knowledge-drafts";
import { KnowledgePages } from "./curation/page";
import { VaultPageFiles } from "./curation/page-files";
import { KnowledgePageModal } from "./views/knowledge-page";
import type { CurationContext, CurationReview } from "./curation/types";
import { KnowledgeCurationModal, KnowledgeMaintenanceModal } from "./views/knowledge-curation";
import { ExcerptCurationModal } from "./views/excerpt-curation";
import { serializeActionRequest } from "./runtime/action-request";
import type { DashboardActionOptions } from "./actions";
import { AnnotationPopover } from "./annotations/annotation-popover";
import { annotationDockTarget, type AnnotationDockTarget } from "./annotations/annotation-pane";
import { ExcerptBrowser } from "./annotations/excerpt-browser";
import { AnswerExcerptService } from "./learning/answer-excerpts";
import { readAnswerExcerptPending } from "./learning/answer-excerpt-pending";
import { readAnswerSnapshot, readingAnswerSnapshot, topicAnswerSnapshot, type AnswerSnapshot } from "./learning/answer-snapshot";
import { validAnswerExcerptPath } from "./learning/answer-excerpt-path";
import { AnswerExcerptModal } from "./views/answer-excerpt";
import { AnswerExcerptBrowser } from "./views/answer-excerpt-browser";
import { AnswerExcerptCurationModal } from "./views/answer-excerpt-curation";
import { excerptHistoryDestination, readExcerptHistory, type ExcerptHistoryEntry } from "./annotations/excerpt-history";
import { ExcerptLibraryService, type ExcerptRef } from "./annotations/excerpt-library";
import { readPendingCenter, pendingDestination, type PendingItem } from "./services/pending-center";
import { SavedContentModal } from "./views/saved-content";
import { savedNotice } from "./views/saved-notice";
import type { SavedScope } from "./services/saved-content";
import { readLocalPdfHistory } from "./papers/local-pdf-intake";
import type { SavedCurationPending } from "./services/dashboard-curation";
import { AnnotationService } from "./annotations/annotation-service";
import { openAnnotationDocument, readAnnotationDocument } from "./annotations/document-store";
import { LegacyAnnotationMigrationModal } from "./annotations/legacy-annotation-migration-modal";
import { AnnotationCliDiscoveryService, type AnnotationCliBackend, type AnnotationCliDiscovery } from "./runtime/annotation-cli-discovery";
import type { AnnotationRecord, AnnotationSelection } from "./annotations/types";
import {
	CODE_PRACTICE_VIEW_TYPE,
	MAX_QUERY_IMAGE_ATTACHMENTS,
	MAX_QUERY_IMAGE_TOTAL_BYTES,
	MAX_VAULT_IMAGE_BYTES,
	MINERU_READER_VIEW_TYPE,
	MODEL_OPTIONS,
	QUERY_WIKI_VIEW_TYPE,
	REASONING_OPTIONS,
	VAULT_IMAGE_MIME_TYPES,
	VIEW_TYPE,
	getCliBackendLabel,
	isCliBackendId,
	type ChatMessage,
	type CliBackendId,
} from "./config";
import {
	normalizeQueryCitationValidation,
	normalizeQueryRetrievalPath,
	normalizeQueryVaultSources,
	normalizeQueryWebSources,
	normalizeVaultImageAttachment,
	normalizeVaultImageAttachments,
	type VaultImageAttachment,
} from "./query/normalization";
import {
	AnthropicProvider,
	CodexCliProvider,
	LMStudioProvider,
	OllamaProvider,
	OpenAICompatibleProvider,
	OpenAIProvider,
	type LLMProvider,
} from "./providers/adapters";
import {
	detectNativeWebSearchProtocol,
	normalizeProviderProfile,
} from "./providers/profile";
import {
	ProviderConnectionError,
} from "./providers/shared";
import type { ProviderModel } from "./providers/shared";
import type { NativeWebSearchProtocol, ProviderProfile } from "./providers/profile";
import {
	ProviderHttpTransport,
	normalizeProviderError as normalizeHttpProviderError,
} from "./providers/http-transport";
import {
	DirectQueryService,
	type RetrievalTrace,
	type VaultEvidencePacket,
	type VaultImageData,
	type WebSearchBackendResolution,
} from "./query/direct-query-service";
import { LexicalVaultRetriever } from "./query/lexical-retrieval";
import { KnowledgeRetrievalService } from "./retrieval/service";
import { BgeModels } from "./retrieval/models";
import { FileVectorStorage } from "./retrieval/store";
import { currentPaperScope, readKnowledgeDocuments } from "./retrieval/vault";
import { knowledgeTrace } from "./retrieval/trace";
import { KNOWLEDGE_FOLDERS, type SearchOptions } from "./retrieval/types";
import type {
	CliModelDiscoveryResult,
	CodexExecutionConfig,
	DashboardProcessHooks,
	DashboardProcessResult,
	ExecutionConfig,
	ExecutionOverrides,
	DashboardProcessEvent,
	LintReport,
	LintStatus,
	NormalizedProviderError,
	OkfExportStatus,
	ProviderConnectionTestResult,
	ProviderHttpRequestOptions,
	ProviderHttpResponse,
	ProviderHttpStreamOptions,
	ProviderHttpStreamResponse,
	ProviderRuntimeEntry,
	QueryMessage,
	QueryMessageStatus,
	QueryRetrievalMode,
	QuerySession,
	TaskRun,
	TaskRunUpdate,
} from "./types/contracts";











type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord {
	return value !== null && typeof value === "object" ? value as UnknownRecord : {};
}

function normalizeQueryMessageStatus(value: unknown): QueryMessageStatus {
	const status = String(value || "");
	return status === "pending"
		|| status === "stopping"
		|| status === "done"
		|| status === "failed"
		|| status === "interrupted"
		? status
		: "done";
}

interface QuestionImageResolution {
	attachments: VaultImageAttachment[];
	notePaths: string[];
	discoveredCount: number;
	totalBytes: number;
}

interface VaultImageReference {
	title: string;
	path: string;
	count: number;
}

declare const RAR_DEVELOPMENT: boolean;
declare const RAR_BUILD_ID: string;

export default class AgentDashboardPlugin extends Plugin {
	settings: DashboardSettings = { ...DEFAULT_SETTINGS };
	taskRuns: TaskRun[] = [];
	querySessions: QuerySession[] = [];
	activeQuerySessionId = "";
	readonly queryTasks = new QueryTaskService(this);
	latestLintReport: LintReport | null = null;
	lastContextFile: TFile | null = null;

	private readonly lifecycleState = new DashboardLifecycleState();
	private readonly processExecution = new ProcessExecutionService(this.lifecycleState);
	private readonly obsidianCliService = new ObsidianCliService();
	private readonly providerTransport = new ProviderHttpTransport();
	private readonly directQueryService = new DirectQueryService({
		state: this.lifecycleState,
		processExecution: this.processExecution,
		getSettings: () => this.settings,
		getProviderProfile: (profileId) => this.getProviderProfile(profileId),
		createProvider: (profile) => this.createLLMProvider(profile),
		normalizeProviderError: (error) => this.normalizeProviderError(error),
		runRetrievalPreflight: (runId, question, expandedTerms, signal) => {
			return this.runVaultRetrievalPreflight(runId, question, expandedTerms, signal);
		},
		readEvidencePacket: (trace) => this.readVaultEvidencePacket(trace),
		readVaultImageData: (attachment) => this.readVaultImageData(attachment),
		resolveWebSearchBackend: (profile) => this.resolveWebSearchBackend(profile),
	}, this.queryTasks.shutdownSignal);
	private readonly agentLoopService = new AgentLoopService({
		app: this.app,
		getSettings: () => this.settings,
		getProvider: (profileId) => {
			const profile = this.getProviderProfile(profileId);
			if (!profile || profile.lastTest?.ok !== true) return null;
			return {
				provider: this.createLLMProvider(profile),
				profileName: profile.name,
				model: profile.model,
			};
		},
		providerHttpRequest: (options) => this.providerHttpRequest(options),
		getTavilySecret: () => this.getTavilySecretValue(),
		getLexicalRetriever: () => this.getLexicalRetriever(),
		getVaultRoot: () => this.getActiveVaultRoot(),
		runMineruCommand: (request) => this.runMineruProcess(request),
		confirmPaperIdentity: (request) => requestHumanIdentityConfirmation(this.app, request),
		prepareSourceIntake:(options,authorized,signal)=>catalogIntake(this.app,this.getSourceCatalog(),options.acquisitionSource?this.getAcquisitionService():undefined,options,authorized,signal,this.getActiveVaultRoot(),this.getRunningTaskRun("paper-ingest")?.id),
		verifySavedSource:(options,signal)=>this.validateSavedPdfIntake(options,signal),
		legacySourceAssociation:identity=>legacyCatalogAssociation(this.getSourceCatalog(),identity),
	});
	private readonly lightAgentResults = new Map<string, AgentLoopRunOutcome>();
	private annotationService?: AnnotationService;
	private annotationHighlights?: AnnotationHighlights;
	private readonly annotationCliDiscovery = new AnnotationCliDiscoveryService();
	private readingWorkspace?: ReadingWorkspaceService | null;
	private readingAssistant?: ReadingAssistantService;
	private assistantModal?: ReadingAssistantModal;
	private readingEngine?: ReadingEngine;
	private readingOpenings: Promise<void> = Promise.resolve();
	private libraryOpenings: Promise<void> = Promise.resolve();
	private topicOpenings: Promise<void> = Promise.resolve();
	private topicLearning?: TopicLearningService;
	private topicStudy?: TopicStudyService;
	private lexicalRetriever: LexicalVaultRetriever | null = null;
	private knowledgeService: KnowledgeRetrievalService | null = null;
	private knowledgeModels: BgeModels | null = null;
	private learningLibrary?: LearningLibrary;
	private curationService?: CurationService;
	private curationWriter?: CurationWriter;
	private curationModals = new Set<Modal>();
	private knowledgeDrafts?: KnowledgeDraftStore;
	private knowledgePages?: KnowledgePages;
	private annotationPopover: AnnotationPopover | null = null;
	private excerptBrowser?: ExcerptBrowser;
	private answerExcerptService?: AnswerExcerptService;
	private answerExcerptBrowser?: AnswerExcerptBrowser;
	private readonly inlineReaders = new Map<InlinePaperReading, Promise<void>>();
	private annotationChip: HTMLElement | null = null;
	private persistence?: DashboardPersistence;
	private readonly cliModelDiscoveryCache = new Map<
		CliBackendId,
		{ expiresAt: number; signature: string; result: CliModelDiscoveryResult }
	>();
	private readonly cliModelDiscoveryInFlight = new Map<
		CliBackendId,
		Promise<CliModelDiscoveryResult>
	>();
	private mineruReaderActivationQueue: Promise<void> = Promise.resolve();
	private readonly readerAutoOpenBypass = new Set<string>();
	private readonly finishingTaskRunIds = new Set<string>();
	private readonly taskRunListeners = new Set<(progressOnly?: boolean) => void>();
	private readonly acquisitionServices = new Map<AcquisitionMode, AcquisitionService>();
	private readonly acquisitionModals = new Set<FulltextAcquisitionModal>();
	private readonly fulltextPreviews = new Set<Modal>();
	private acquisitionClosing = false;
	private readonly acquisitionDialogs=new Set<Modal>();
	trackAcquisitionDialog(modal:Modal):boolean { if(this.acquisitionClosing)return false;this.acquisitionDialogs.add(modal);const close=modal.onClose.bind(modal);modal.onClose=()=>{this.acquisitionDialogs.delete(modal);close();};return true; }
	private taskRunMutationQueue: Promise<void> = Promise.resolve();
	obsidianCliProbeState: ObsidianCliProbeState = { status: "idle" };

	get providerRuntimeState(): Map<string, ProviderRuntimeEntry> {
		return this.lifecycleState.providerRuntimeState;
	}

	get providerEditorProfileId(): string {
		return this.lifecycleState.providerEditorProfileId;
	}

	set providerEditorProfileId(value: string) {
		this.lifecycleState.providerEditorProfileId = value;
	}

	private getPersistence(): DashboardPersistence {
		if (this.persistence) return this.persistence;
		const storage = this.manifest?.dir && this.app?.vault?.adapter instanceof FileSystemAdapter
			? desktopSettingsFile(this.readingPluginDirectory())
			: { load: () => this.loadData(), save: (data: unknown) => this.saveData(data) };
		this.persistence = new DashboardPersistence({
			...storage,
			getState: () => ({
				settings: this.settings,
				taskRuns: this.taskRuns,
				querySessions: this.querySessions,
				activeQuerySessionId: this.activeQuerySessionId,
				latestLintReport: this.latestLintReport,
			}),
		});
		return this.persistence;
	}

	private withTaskRunMutation<T>(operation: () => Promise<T>): Promise<T> {
		const result = this.taskRunMutationQueue.then(operation, operation);
		this.taskRunMutationQueue = result.then(() => undefined, () => undefined);
		return result;
	}

	private async persistTaskRunRetention(
		candidates: TaskRun[],
		limit: number,
	): Promise<void> {
		const kept = candidates.slice(0, limit);
		const overflow = candidates.slice(limit);
		const evictable = overflow.filter((oldRun) => (
			oldRun.status !== "running"
			&& oldRun.status !== "queued"
			&& !oldRun.cleanupPending
			&& !oldRun.acquisitionSource
			&& !oldRun.savedPdfSource
		));
		const protectedOverflow = overflow.filter((oldRun) => !evictable.includes(oldRun));
		if (!evictable.length) {
			this.taskRuns = [...kept, ...protectedOverflow];
			await this.saveSettings();
			return;
		}

		// Phase 1: keep every to-be-deleted run discoverable with a durable
		// cleanup marker. A crash before/during unlink can resume safely on load.
		const evictableIds = new Set(evictable.map((run) => run.id));
		this.taskRuns = candidates.map((run) => (
			evictableIds.has(run.id) ? { ...run, cleanupPending: true } : run
		));
		await this.saveSettings();

		const cleanupFailures: TaskRun[] = [];
		for (const oldRun of evictable) {
			try {
				await this.deleteTaskRunOutput(oldRun.id, oldRun.outputPath);
			} catch (error) {
				cleanupFailures.push({ ...oldRun, cleanupPending: true });
				console.warn(`Could not reclaim Dashboard task output for ${oldRun.id}`, error);
			}
		}
		const protectedIds = new Set([...kept, ...protectedOverflow].map((run) => run.id));
		const failedById = new Map(cleanupFailures.map((item) => [item.id, item]));
		this.taskRuns = candidates
			.filter((item) => protectedIds.has(item.id) || failedById.has(item.id))
			.map((item) => failedById.get(item.id) || item);
		try {
			await this.saveSettings();
		} catch (error) {
			// Disk still has phase-1 markers, so startup can converge even though
			// this final reference-removal save failed.
			console.warn("Could not finalize Dashboard task-output cleanup markers", error);
		}
	}

	async onload(): Promise<void> {
		this.getPersistence();
		this.annotationService = new AnnotationService(this.app, this);
		this.annotationHighlights = this.addChild(new AnnotationHighlights(this.app, path => this.annotationService!.sourceText(path), (record, rect, origin) => this.openAnnotationPopover({record, anchorRect: rect, origin})));
		this.registerEditorExtension(this.annotationHighlights.editor.extension);
		this.lastContextFile = this.app.workspace.getActiveFile();
		const rawSessions = await this.loadSettings();
		setLibraryDirectories(this.app, this.settings.libraryDirectories);
		useVaultClippings(this.app);
		if (Array.isArray(rawSessions) && rawSessions.length) {
			await this.cleanupQueryAnswerFiles(rawSessions);
		}
		this.registerObsidianProtocolHandler("rar-paper-evidence",params=>{ void this.openFinderCitation(params).catch(e=>new Notice(String(e))); });
		this.registerView(KNOWLEDGE_FINDER, leaf => new KnowledgeFinder(leaf, this));
		this.registerView(CLIPPER_READER, leaf => new ClipperReaderView(leaf, this));
		this.registerView(VIEW_TYPE, (leaf) => new DashboardView(leaf, this));
		this.registerView(CODE_PRACTICE_VIEW_TYPE, (leaf) => new CodePracticeView(leaf));
		this.registerView(QUERY_WIKI_VIEW_TYPE, (leaf) => new QueryWikiView(leaf, this));
		this.registerView(READING_VIEW_TYPE, (leaf) => new ReadingWorkspaceView(leaf, this));
		this.registerView(PAPER_LIBRARY_VIEW_TYPE, (leaf) => new PaperLibraryView(leaf, this));
		this.registerView(TOPIC_LEARNING_VIEW_TYPE, (leaf) => new TopicLearningView(leaf, this));
		this.registerView(TOPIC_STUDY_VIEW_TYPE, (leaf) => new TopicStudyView(leaf, this));
		this.addCommand({ id: "open-topic-planning", name: "打开主题学习", callback: () => { void this.activateLearningSpace({ kind: "topic" }).catch(error => new Notice(String(error))); } });
		this.addCommand({ id: "open-paper-library", name: "打开文献库", callback: () => { void this.activatePaperLibrary().catch(error => new Notice(String(error))); } });
		this.addCommand({ id: "open-excerpts", name: "打开摘录（原句与个人备注）", callback: () => this.openExcerptBrowser() });
		this.addCommand({ id: "group-legacy-annotations", name: "归集旧批注到文章目录", callback: () => { if (this.annotationService) new LegacyAnnotationMigrationModal(this.app, this.annotationService).open(); } });
		this.addCommand({ id: "open-answer-excerpts", name: "打开学习回答摘录（AI 内容）", callback: () => this.openAnswerExcerptBrowser() });
		this.registerPaperIntakeCommands();
		this.addCommand({ id: "open-interactive-reading", name: "打开 PDF 交互深读", callback: () => { void this.activateReadingWorkspace(); } });
		this.addCommand({ id: "open-code-reading", name: "打开代码交互阅读", callback: () => { void this.activateReadingWorkspace({ domain: "code" }); } });
		this.addCommand({ id: "open-knowledge-maintenance", name: "打开知识库维护", callback: () => this.openKnowledgeMaintenance() });
		this.addCommand({ id: "open-knowledge-drafts", name: "打开新知识页草稿", callback: () => this.openKnowledgeDrafts() });
		void Promise.resolve().then(() => this.getAcquisitionService().ready()).catch(() => new Notice("全文获取记录读取失败，其他功能仍可使用"));
		void Promise.resolve().then(() => this.getJatsWikiService().ready()).catch(() => new Notice("JATS Wiki 草稿记录读取失败，原记录保留"));
		this.registerEvent(this.app.vault.on("modify", file => this.curationService?.noteChange(file.path)));
		this.registerEvent(this.app.vault.on("delete", file => this.curationService?.noteChange(file.path)));
		this.registerEvent(this.app.vault.on("rename", (file, oldPath) => { this.curationService?.noteChange(oldPath); this.curationService?.noteChange(file.path); }));
		this.registerView(MINERU_READER_VIEW_TYPE, (leaf) => new MineruReaderView(leaf, this));
		this.registerView(MANUAL_SPLIT_VIEW_TYPE, leaf => new ManualSplitReaderView(leaf, this));
		this.stopReadingClock = trackForegroundReading(this.app, this.settings.readingTime!, leaf => this.isTimedReadingLeaf(leaf),
			() => this.saveSettings(), () => {
				for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) {
					if (leaf.view instanceof DashboardView) leaf.view.refreshReadingTime();
				}
			});
		this.registerDomEvent(document, "scroll", event => this.captureNativePaperPosition(event), { capture: true, passive: true });
		this.registerView(SPLIT_OUTLINE_VIEW_TYPE, leaf => new SplitOutlineView(leaf));
		this.app.workspace.onLayoutReady(() => {
			void this.reconcileMissingPublishedPackages();
		});
		this.registerEvent(this.app.workspace.on("file-open", (file) => {
			if (file?.extension === "md") this.lastContextFile = file;
		}));
		this.registerEvent(this.app.workspace.on("file-menu", (menu, file, _source, leaf) => {
			if (file instanceof TFile && ["md", "pdf"].includes(file.extension.toLowerCase())) this.addReadingModeMenu(menu, file.path, leaf);
			if (!this.isReaderDocumentFile(file)) return;
			menu.addItem((item) => {
				item
					.setTitle("在文献阅读器中打开")
					.setIcon("book-open-text")
					.onClick(() => {
						void this.activateMineruReaderView(file.path);
					});
			});
		}));
		this.registerMarkdownPostProcessor((element, context) => {
			this.annotationService?.decorateMarkdownSection(element, context);
			this.annotationHighlights?.observe(element.ownerDocument);
		});
		this.registerDomEvent(document, "click", (event) => {
			void this.handleAnnotationLinkClick(event);
		}, { capture: true });
		this.registerDomEvent(document, "mouseover", (event) => {
			const link = event.target instanceof Element
				? event.target.closest<HTMLAnchorElement>(
					'a.internal-link[data-href*="#^ann-"]',
				)
				: null;
			if (link && isAnnotationFile(this.app, (link.dataset.href || "").split("#^")[0].replace(/\.md$/i, "") + ".md")) event.stopPropagation();
		}, { capture: true });
		this.registerDomEvent(document, "mouseup", (event) => {
			if (event.target instanceof Element && (this.annotationChip?.contains(event.target) || event.target.closest(".agent-annotation-popover"))) return;
			window.setTimeout(() => this.showAnnotationChip(), 0);
		}, { capture: true });
		this.registerDomEvent(document, "keyup", event => {
			if (event.shiftKey && /^(Arrow.+|Home|End)$/.test(event.key) && !(event.target as Element | null)?.closest?.("input, textarea, button, .agent-annotation-popover")) this.showAnnotationChip();
		});
		this.registerDomEvent(document, "scroll", () => this.hideAnnotationChip(), { capture: true });
		this.registerDomEvent(document, "mousedown", (event) => {
			const insideChip = event.target instanceof Node
				&& this.annotationChip?.contains(event.target) === true;
			if (!insideChip) this.hideAnnotationChip();
		}, { capture: true });
		this.addRibbonIcon("layout-dashboard", "打开研究工作台", () => {
			this.activateDashboardView();
		});
		this.addCommand({
			id: "open-research-dashboard",
			name: "打开研究工作台",
			callback: () => {
				this.activateDashboardView();
			},
		});
		this.addCommand({
			id: "open-query-wiki",
			name: "打开知识库对话",
			callback: () => {
				this.activateQueryWikiView();
			},
		});
		this.addCommand({
			id: "open-legacy-query-history",
			name: "查看和导出旧版问答历史",
			callback: () => this.openLegacyQueryHistory(),
		});
		this.addCommand({
			id: "open-mineru-reader",
			name: "打开文献阅读器",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile() || this.lastContextFile;
				if (!this.isReaderDocumentFile(file)) return false;
				if (!checking) void this.activateMineruReaderView(file.path);
				return true;
			},
		});
		this.addCommand({
			id: "annotate-selected-text",
			name: "批注所选文字",
			checkCallback: (checking) => {
				if (!this.annotationService?.canCaptureSelection()) return false;
				if (!checking) void this.openSelectionAnnotation();
				return true;
			},
		});
		this.readerSettingsTab = new AgentDashboardSettingTab(this.app, this);
		this.addSettingTab(this.readerSettingsTab);
	}

	async onunload(): Promise<void> {
		this.stopReadingClock?.();
		const readingWorkspace = this.readingWorkspace;
		this.readingWorkspace = null;
		readingWorkspace?.close();
		const queryCompletion = this.queryTasks.shutdown();
		await this.annotationCliDiscovery.dispose();
		this.answerExcerptBrowser?.dispose();
		this.topicLearning?.dispose();
		await this.topicStudy?.dispose();
		this.acquisitionClosing = true; for (const modal of this.fulltextPreviews) modal.close();
		for(const modal of [...this.acquisitionDialogs])modal.close();
		await this.metadataIntake?.dispose();
		await this.localPdfIntake?.dispose();
		await this.sourceIntakeService?.dispose();
		await this.jatsIntakeService?.dispose();
		await this.jatsWikiService?.dispose();
		for (const modal of [...this.acquisitionModals]) modal.close();
		await Promise.all([...this.acquisitionServices.values()].map(service => service.dispose()));
		for (const modal of [...this.curationModals]) { if (modal instanceof KnowledgeDraftsModal) modal.dispose(); else modal.close(); }
		await this.readingAssistant?.dispose();
		await this.curationService?.dispose();
		this.learningLibrary?.dispose();
		this.knowledgeService?.dispose();
		await readingWorkspace?.dispose();
		this.annotationPopover?.close();
		await this.annotationService?.dispose();
		this.excerptBrowser?.dispose();
		this.hideAnnotationChip();
		await this.flushScheduledSettingsSave();
		await this.agentLoopService.shutdown().catch((error) => {
			console.error("Light-agent shutdown barrier failed", error);
		});
		this.processExecution.shutdown();
		await queryCompletion;
	}

	getDashboardAction(actionId: string): DashboardAction | null {
		return ACTION_BY_ID.get(actionId) || null;
	}

	async openSelectionAnnotation(explanation = false): Promise<void> {
		if (!this.annotationService) return;
		try {
			const dockTarget = annotationDockTarget(this.selectionOrigin());
			const selection = await this.annotationService.captureSelection();
			const [record, ...historical] = await this.annotationService.findAnnotationsForSelection(selection);
			this.openAnnotationPopover({
				anchorRect: selection.anchorRect,
				selection, explanation, record, historical, dockTarget,
			});
		} catch (error) {
			new Notice(error instanceof Error ? error.message : String(error));
		}
	}

	/**
	 * Floating 批注 chip inside Markdown views and native PDF text layers.
	 * Markdown supports the reader, reading and editor modes. Editor-mode
	 * selections have no native DOM selection, so their anchor rectangle comes
	 * from the editor coordinates.
	 */
	mountPaperDiscussions(reader: BilingualReader, toolbar: HTMLElement): void {
		if (!this.annotationService) return;
		const pane = new InlinePaperReading(reader, toolbar, this.annotationService, this.getReadingWorkspace(), async () => {
			const source = reader.options.document.files.en.path;
			const dir = clipperDirectory(this.app);
			const root = this.getActiveVaultRoot();
			const key = isClipperPath(source) ? source : await dir?.sourceForFile(path.resolve(root, source)) || source;
			const aliases: string[] = [];
			if (dir && isClipperPath(key)) {
				const paper = await dir.paper(key.split("/")[1]);
				aliases.push(path.posix.join(paper.folder, "paper.md"), path.posix.join(paper.folder, "paper.zh-CN.md"));
			}
			return { key, aliases };
		}, (record,anchorRect,origin)=>this.openAnnotationPopover({record,anchorRect,origin}), { profiles:()=>this.getVerifiedProviderProfiles(), resolve:id=>this.paperProfileId(id), configure:refresh=>this.openModelSettings("reading",refresh) });
		this.inlineReaders.set(pane,pane.start().catch(e=>{ if(!reader.stale)new Notice(String(e)); }));
		reader.options.signal.addEventListener("abort",()=>this.inlineReaders.delete(pane),{once:true});
	}

	private selectionOrigin(): HTMLElement | undefined {
		const node = window.getSelection()?.anchorNode;
		return (node instanceof HTMLElement ? node : node?.parentElement) || this.app.workspace.getActiveViewOfType(MarkdownView)?.contentEl;
	}

	private showAnnotationChip(): void {
		this.hideAnnotationChip();
		if (!this.annotationService?.canCaptureSelection()) return;
		const selection = window.getSelection();
		const origin = this.selectionOrigin();
		if (origin?.closest(".rar-inline-thread, .agent-annotation-popover, input, textarea, button, pre, code")) return;
		const range = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
		const rect = range ? range.getBoundingClientRect() : this.editorSelectionRect();
		if (!rect) return;
		// Keyboard focus on a palette button can collapse a rendered Markdown or PDF selection.
		// The editor keeps its own selection. PDF bytes are only read once an action is chosen.
		const restoreSelection = () => {
			if (!range || !selection || origin?.closest(".cm-content")) return true;
			if (range.collapsed || !range.commonAncestorContainer.isConnected) {
				new Notice("选区已变化，请重新划选");
				return false;
			}
			selection.removeAllRanges();
			selection.addRange(range);
			return true;
		};
		const chip = document.body.createDiv({ cls: "agent-dashboard-mineru-annotate-chip" });
		const note = chip.createEl("button", { cls: "agent-dashboard-mineru-annotate-chip-button", text: "批注", attr: { type: "button" } });
		chip.addEventListener("mousedown", event => event.preventDefault());
		note.onclick = () => { this.hideAnnotationChip(); if (restoreSelection()) void this.openSelectionAnnotation(); };
		const explain = chip.createEl("button", { cls: "agent-dashboard-mineru-annotate-chip-button", text: "解释这一段", attr: { type: "button" } });
		explain.onclick = () => { this.hideAnnotationChip(); if (restoreSelection()) void this.openSelectionAnnotation(true); };
		const excerpt = chip.createDiv({ cls: "rar-excerpt-tools" });
		const dot = excerpt.createEl("button", { cls: "rar-excerpt-dot", attr: { type: "button" } });
		dot.createSpan({ text: "摘", attr: { "aria-hidden": "true" } });
		dot.createSpan({ cls: "reading-sr-only", text: "摘录，选择颜色" });
		const palette = excerpt.createDiv({ cls: "rar-excerpt-fan", attr: { role: "group", "aria-label": "摘录颜色" } });
		const choices: AnnotationColorChoice[] = [...Object.keys(ANNOTATION_COLORS) as AnnotationColor[], "none"];
		for (const [index, color] of choices.entries()) {
			const label = color === "none" ? "去除颜色" : annotationColorLabel(color, this.settings.annotationColorMeanings);
			const swatch = palette.createEl("button", { attr: { type: "button", "data-color": color, title: label, "aria-label": label } });
			swatch.style.setProperty("--sector-angle", (-90 + index * 36) + "deg");
			if (color === "none") setIcon(swatch.createSpan({ cls: "rar-excerpt-eraser" }), "eraser");
			swatch.onclick = async () => {
				const service = this.annotationService;
				this.hideAnnotationChip();
				if (!service || !restoreSelection()) return;
				try {
					if (color === "none") {
						const count = await service.clearExcerptColor(await service.captureSelection());
						new Notice(count ? "已去除选区的摘录颜色" : "选区中没有摘录颜色");
					} else {
						const record = await service.markCurrentExcerpt(color);
						savedNotice("原句摘录", record.annotationPath, () => this.openExcerptBrowser({ annotationPath: record.annotationPath, id: record.id }));
					}
				} catch (error) { new Notice(error instanceof Error ? error.message : String(error)); }
			};
		}
		const buttons = [...palette.querySelectorAll("button")];
		dot.onclick = event => { if (event.detail === 0) buttons[0].focus(); };
		excerpt.addEventListener("keydown", event => {
			const step = ["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 0;
			if (!step) return;
			event.preventDefault();
			const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
			buttons[index < 0 && step < 0 ? buttons.length - 1 : (index + step + buttons.length) % buttons.length].focus();
		});
		const focusBefore = document.activeElement;
		chip.addEventListener("keydown", event => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			this.hideAnnotationChip();
			if (focusBefore instanceof HTMLElement && focusBefore.isConnected) focusBefore.focus({ preventScroll: true });
		});
		const radius = palette.offsetWidth / 2;
		const rightExtra = radius - dot.offsetWidth / 2;
		const verticalInset = Math.max(8, radius - chip.offsetHeight / 2 + 8);
		chip.style.left = Math.max(8, Math.min(rect.right + 8, window.innerWidth - chip.offsetWidth - rightExtra - 8)) + "px";
		chip.style.top = Math.max(verticalInset, Math.min(rect.bottom + 6, window.innerHeight - chip.offsetHeight - verticalInset)) + "px";
		this.annotationChip = chip;
	}

	private editorSelectionRect(): DOMRect | null {
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const editor = view?.editor;
		const ranges = editor?.listSelections?.() ?? [];
		if (!editor || !ranges.length) return null;
		const range = ranges[0];
		const headOffset = editor.posToOffset(range.head);
		const anchorOffset = editor.posToOffset(range.anchor);
		// CM6 coordinates through the structurally typed underlying view.
		const cmView = (
			editor as unknown as {
				cm?: {
					coordsAtPos?: (offset: number) => {
						left: number;
						right: number;
						top: number;
						bottom: number;
					} | null;
				};
			}
		).cm;
		const coords = typeof cmView?.coordsAtPos === "function"
			? cmView.coordsAtPos(Math.max(headOffset, anchorOffset))
			: null;
		if (!coords) return null;
		return new DOMRect(
			coords.left,
			coords.top,
			1,
			Math.max(1, coords.bottom - coords.top),
		);
	}

	private hideAnnotationChip(): void {
		this.annotationChip?.remove();
		this.annotationChip = null;
	}

	inspectPendingCenter(signal: AbortSignal) {
		const directory = this.readingPluginDirectory(), io = new FileSourceStorage(directory);
		const deviceId = createHash("sha256").update(hostname() + "\n" + path.resolve(directory).toLowerCase()).digest("hex");
		return readPendingCenter({
			library: s => this.inspectPaperLibrary(s), acquisitions: new FileAcquisitionStorage(directory, "production"),
			local: s => readLocalPdfHistory(io, deviceId, undefined, s), excerpts: s => new ExcerptLibraryService(this.app).list(s),
			answerExcerpts: s => readAnswerExcerptPending(this.getAnswerExcerpts(), s),
			drafts: s => this.getKnowledgePages().summaries(s),
			curation: async s => { const entries: SavedCurationPending[] = []; const summary = await readDashboardCuration(io, row => entries.push(row), s); return { entries, issues: summary.issues }; },
			tasks: () => this.getTaskRuns(),
			findings: () => this.getLintStatus().latest?.findings || [],
		}, signal, true);
	}
	async openPendingItem(item: PendingItem, signal: AbortSignal): Promise<void> {
		const expected = structuredClone(item); signal.throwIfAborted();
		const target = pendingDestination(expected, await this.inspectPendingCenter(signal)); signal.throwIfAborted();
		if (target.kind === "library") { await this.activatePaperLibrary(undefined, target.object, signal); return; }
		if (target.kind === "note") {
			const file = this.app.vault.getAbstractFileByPath(target.path);
			if (!(file instanceof TFile)) throw new Error("报告中的笔记已移动，请重新运行体检");
			await this.app.workspace.getLeaf(false).openFile(file); return;
		}
		if (target.kind === "excerpt") { if (this.excerptBrowser) throw new Error("请先完成已打开摘录窗口中的操作"); this.openExcerptBrowser(target.ref); return; }
		if (target.kind === "answer-excerpt") { if (this.answerExcerptBrowser) throw new Error("请先完成已打开学习摘录窗口中的操作"); this.openAnswerExcerptBrowser(target.path); return; }
		if (target.kind === "draft") { this.openKnowledgeDrafts(target.id); return; }
		if (target.kind === "acquisition") { this.showFulltextAcquisition("production", target.id); return; }
		if (target.kind === "local") { this.showLocalPdfIntake(undefined, target.id); return; }
		if (target.kind === "review") { this.openKnowledgeMaintenance({ tab: "activity", reviewId: target.id }); return; }
		if (target.kind === "revision") { this.openKnowledgeMaintenance({ tab: "history", revisionId: target.id }); return; }
		const run = this.getTaskRun(target.id); if (!run) throw new Error("入库任务已缺失，请刷新");
		new TaskResultModal(this.app, this, run).open();
	}

	private async openBilingualRecord(record: AnnotationRecord, signal?: AbortSignal): Promise<void> {
		signal?.throwIfAborted();
		if (isClipperPath(record.sourcePath)) { const view = await this.openClippedPaper(record.sourcePath.split("/")[1]); signal?.throwIfAborted(); await view.reveal(record); return; }
		if (record.bilingual?.files) {
			const files = record.bilingual.files;
			const view = await this.openManualSplit({ mode: "bilingual", left: files.en, right: files.zh, entry: record.sourcePath, ratio: this.settings.mineruReaderBilingualSplitRatio, linked: false, markdownProgress: 0, pdfPage: 1, pdfProgress: 0 });
			signal?.throwIfAborted(); await view.revealExcerpt(record); return;
		}
		await this.activateMineruReaderView(record.sourcePath); signal?.throwIfAborted(); const view = this.mineruReaderLeaf(record.sourcePath)?.view; if (!(view instanceof MineruReaderView)) throw new Error("双语阅读器未打开"); await view.openBilingualExcerpt(record, signal);
	}
	openSavedContent(scope: SavedScope): void {
		this.showCurationModal(new SavedContentModal(this.app, this, scope));
	}
	openExcerptBrowser(ref?: ExcerptRef): void {
		if (this.excerptBrowser) { new Notice("摘录窗口已打开，请先完成当前操作"); return; }
		const modal = new ExcerptBrowser(this.app, ref, () => { if (this.excerptBrowser === modal) this.excerptBrowser = undefined; }, (file, mode) => this.openSourceMarkdownFile(file, mode), ref => this.showCurationModal(new ExcerptCurationModal(this.app, this, ref)), {
			read: (ref, signal) => this.readExcerptHistory(ref, signal), open: (ref, entry, signal) => this.openExcerptHistoryTarget(ref, entry, signal),
		}, () => this.openAnswerExcerptBrowser(), ref => { void this.openDraftFromExcerpt({ kind: "excerpt", ref, includeNote: false }); }, (record, signal) => this.openBilingualRecord(record, signal), record => this.annotationService!.openEnglishPassage(record));
		this.excerptBrowser = modal; modal.open();
	}
	readExcerptHistory(ref: ExcerptRef, signal: AbortSignal) { return readExcerptHistory(new FileSourceStorage(this.readingPluginDirectory()), ref, signal); }
	getAnswerExcerpts(): AnswerExcerptService { return this.answerExcerptService ||= new AnswerExcerptService(this.app, (ref, signal) => readAnswerSnapshot(new FileSourceStorage(this.readingPluginDirectory()), ref, signal)); }
	openAnswerExcerpt(answer: AnswerSnapshot, range?: { start: number; end: number }): void { this.showCurationModal(new AnswerExcerptModal(this.app, this.getAnswerExcerpts(), answer, path => this.openAnswerExcerptBrowser(path), range)); }
	openAnswerExcerptBrowser(path?: string): void {
		if (this.answerExcerptBrowser) { new Notice("学习回答摘录已打开，请先完成当前操作"); return; }
		const modal = new AnswerExcerptBrowser(this.app, this.getAnswerExcerpts(), async path => {
			if (!validAnswerExcerptPath(path, noteDirectory(this.app))) throw new Error("学习摘录路径无效"); const file = this.app.vault.getAbstractFileByPath(path); if (!(file instanceof TFile)) throw new Error("学习摘录文档缺失"); await this.openSourceMarkdownFile(file, true);
		}, (answer, signal) => this.openAnswerExcerptSource(answer, signal), path, () => { if (this.answerExcerptBrowser === modal) this.answerExcerptBrowser = undefined; }, path => this.openAnswerExcerptCuration(path), path => { void this.openDraftFromExcerpt({ kind: "answer", path, roles: ["ai"] }); });
		this.answerExcerptBrowser = modal; modal.open();
	}
	async openAnswerExcerptSource(answer: AnswerSnapshot, signal: AbortSignal): Promise<void> {
		const expected = structuredClone(answer); await this.getAnswerExcerpts().verify(expected, signal); const ref = expected.ref;
		if (ref.kind === "topic") {
			await this.activateLearningSpace({ kind: "topic", screen: "map", sessionId: ref.topicId, route: ref.route }); signal.throwIfAborted();
			const view = this.app.workspace.getLeavesOfType(TOPIC_LEARNING_VIEW_TYPE)[0]?.view;
			if (!(view instanceof TopicLearningView) || view.getState().screen !== "map") throw new Error("主题学习页面无法打开");
			const controller = view.studyController, study = controller.study;
			if (!study || controller.busy || controller.topicId !== ref.topicId || controller.route !== ref.route || topicAnswerSnapshot(study, ref.nodeId).digest !== expected.digest) throw new Error("页面中的回答版本已变化，未选择其他节点");
			await this.getAnswerExcerpts().verify(expected, signal); view.revealStudyNode(ref.topicId, ref.route, ref.nodeId);
		} else {
			await this.activateReadingWorkspace({ sessionId: ref.sessionId }); signal.throwIfAborted();
			const current = readingAnswerSnapshot(this.getReadingWorkspace().repository.get(ref.sessionId), ref.nodeId);
			if (current.digest !== expected.digest) throw new Error("页面中的回答版本已变化，未选择其他节点");
			await this.getAnswerExcerpts().verify(expected, signal);
			const view = this.app.workspace.getLeavesOfType(READING_VIEW_TYPE).map(leaf => leaf.view).find(v => v instanceof ReadingWorkspaceView && v.getState().sessionId === ref.sessionId);
			if (!(view instanceof ReadingWorkspaceView)) throw new Error("阅读回答页面无法打开"); view.revealLearningNode(ref.nodeId);
		}
	}
	async openExcerptHistoryTarget(ref: ExcerptRef, entry: ExcerptHistoryEntry, signal: AbortSignal): Promise<void> {
		const expected = structuredClone(entry), stable = { ...ref };
		await new ExcerptLibraryService(this.app).load(stable, signal);
		const target = excerptHistoryDestination(expected, await this.readExcerptHistory(stable, signal)); signal.throwIfAborted();
		const file = this.app.vault.getAbstractFileByPath(target);
		if (!(file instanceof TFile)) throw new Error("整理目标已移动或缺失，保留历史记录；未选择同名笔记");
		await this.openSourceMarkdownFile(file, true); signal.throwIfAborted();
	}

	private openAnnotationPopover(options: {
		origin?: HTMLElement;
		dockTarget?: AnnotationDockTarget;
		anchorRect: DOMRect;
		selection?: AnnotationSelection;
		record?: AnnotationRecord;
		historical?: AnnotationRecord[];
		explanation?: boolean;
	}): void {
		if (!this.annotationService || (this.annotationPopover && !this.annotationPopover.requestClose())) return;
		const popover = new AnnotationPopover({
			app: this.app,
			service: this.annotationService,
			...options,
			dockTarget: options.dockTarget ?? annotationDockTarget(options.origin),
			onArchive: (record) => this.archiveAnnotation(record),
			onStudyTopic: (origin, passage) => { void this.startTopicFromPassage(origin, passage).catch(error => new Notice(String(error))); },
			onOpenExcerpt: (record) => this.openExcerptBrowser(record),
			onClose: () => {
				if (this.annotationPopover === popover) this.annotationPopover = null;
			},
		});
		this.annotationPopover = popover;
		popover.open(options.explanation);
	}

	private async handleAnnotationLinkClick(event: MouseEvent): Promise<void> {
		if (!this.annotationService || event.button !== 0) return;
		const target = event.target instanceof Element
			? event.target.closest<HTMLAnchorElement>("a.internal-link")
			: null;
		if (!target) return;
		const rawHref = String(target.dataset.href || target.getAttribute("href") || "");
		let href = rawHref;
		try {
			href = decodeURIComponent(rawHref);
		} catch {
			href = rawHref;
		}
		href = href.replace(/^app:\/\/obsidian\.md\//, "").replace(/^\/+/, "");
		const match = /^([^#]+?)(?:\.md)?#\^(ann-[a-z0-9-]+)$/i.exec(href);
		if (!match || !isAnnotationFile(this.app, match[1] + ".md")) return;
		event.preventDefault();
		event.stopPropagation();
		const record = await this.annotationService.loadAnnotation(match[1], match[2]);
		if (!record) {
			new Notice("未找到对应的批注记录");
			return;
		}
		if (event.ctrlKey || event.metaKey) {
			if (!record.archiveTargets.length) {
				new Notice("该批注尚未关联正式知识节点");
				return;
			}
			if (record.archiveTargets.length === 1) {
				await this.annotationService.openArchiveTarget(record, record.archiveTargets[0]);
				return;
			}
			const menu = new Menu();
			record.archiveTargets.forEach((archiveTarget) => {
				menu.addItem((item) => {
					item
						.setTitle(archiveTarget.split("/").pop() || archiveTarget)
						.setIcon("file-text")
						.onClick(() => {
							void this.annotationService?.openArchiveTarget(record, archiveTarget);
						});
				});
			});
			menu.showAtMouseEvent(event);
			return;
		}
		if (event.shiftKey) {
			await this.annotationService.openAnnotationDocument(record);
			return;
		}
		const sourceRoot = target.closest<HTMLElement>("[data-agent-annotation-source]");
		const view = this.app.workspace.getActiveViewOfType(MarkdownView);
		const linkInSource = sourceRoot ? sourceRoot.dataset.agentAnnotationSource === record.sourcePath
			: view?.file?.path === record.sourcePath && view.contentEl.contains(target);
		if (linkInSource && !hasPersonalAnnotation(record)) return;
		this.openAnnotationPopover({
			anchorRect: target.getBoundingClientRect(), origin: linkInSource ? target : undefined,
			record,
		});
	}

	private async archiveAnnotation(record: AnnotationRecord): Promise<void> {
		if (!this.annotationService) return;
		if (record.bilingual || isTranslationPath(record.sourcePath)) { new Notice("双语内容请保存摘录后，通过草稿或整理预览核对来源；本入口未归档"); return; }
		const action = ARCHIVE_ANNOTATION_ACTION;
		let run: TaskRun | undefined;
		let exitCode: number | null = null, output = "";
		try {
			if (this.isActionRunning(action.id)) {
				await this.annotationService.updateArchiveState(record, {
					archiveStatus: "failed",
					archiveError: "批注归档正在运行，请稍后重试",
				});
				new Notice("批注归档正在运行，批注已保留但尚未归档");
				return;
			}
			const executionConfig = this.resolveActionExecutionConfig(action);
			run = await this.startTaskRun(
				action,
				`归档批注：${record.selectedText.slice(0, 80)}`,
				executionConfig,
			);
			record = await this.annotationService.updateArchiveState(record, {
				archiveStatus: "pending",
				archiveRunId: run.id,
				archiveError: "",
			});
			new Notice("批注已保留，正在归档本条批注");
			const request = [
				"处理一条由 Research Agent Reader 批注功能提交的正式知识归档请求。",
				`批注文档：${record.annotationPath}#^${record.id}`,
				`来源文档：${record.sourcePath}`,
				record.section ? `所在章节：${record.section}` : "",
				`选中文字：${record.selectedText}`,
				"",
				"初步解释：",
				record.aiText,
				"",
				"请检查来源文档、现有 source note、method、concept、dataset、entity、代码笔记和索引。",
				"判断该内容适合归入哪类正式知识节点；优先更新已有规范节点，只有不存在合适节点时才创建新节点。",
				"区分来源文档证据、一般背景和未解决问题，并按 research-vault-synthesis 的规则更新拥有的索引与日志。",
				"不要修改批注文档，Dashboard 会在任务完成后写回关联。",
				"",
				"最终回答最后一行必须严格使用以下格式，列出本次创建或更新的知识节点路径（相对 Obsidian vault 根目录、不带 .md）：",
				'ANNOTATION_ARCHIVE_TARGETS: ["wiki/methods/example"]',
			].filter(Boolean).join("\n");
			let archiveTargets: string[] = [], failure = "";
			try {
				const result = await this.runVaultAction(run.id, action, request, executionConfig);
				exitCode = result.exitCode;
				output = [
					result.stdout.trim(),
					result.stderr.trim() ? `运行日志\n${result.stderr.trim()}` : "",
				].filter(Boolean).join("\n\n").slice(0, 120000);
				if (exitCode === 0) {
					archiveTargets = this.parseAnnotationArchiveTargets(result.stdout);
					if (!archiveTargets.length) failure = "批注归档已完成，但没有返回可关联的知识节点路径";
				} else {
					failure = result.stderr.trim() || `批注归档退出码：${exitCode}`;
				}
			} catch (error) {
				failure = error instanceof Error ? error.message : String(error);
			}
			const success = archiveTargets.length > 0;
			await this.annotationService.updateArchiveState(record, success
				? { archiveStatus: "completed", archiveTargets, archiveError: "" }
				: { archiveStatus: "failed", archiveError: failure.slice(0, 500) });
			await this.finishTaskRun(run.id, {
				status: success ? "done" : exitCode === 130 ? "interrupted" : "failed",
				exitCode, output, error: exitCode ? `进程退出码：${exitCode}` : failure,
			});
			new Notice(success ? `批注归档完成，已关联 ${archiveTargets.length} 个知识节点` : `批注已保留，但归档失败：${failure}`);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			new Notice(message);
			if (run && this.getTaskRun(run.id)?.status === "running") {
				await this.finishTaskRun(run.id, { status: "failed", exitCode, output, error: message });
			}
		}
	}

	private parseAnnotationArchiveTargets(output: string): string[] {
		const match = /ANNOTATION_ARCHIVE_TARGETS:\s*(\[[^\r\n]*\])/i.exec(output);
		if (!match) return [];
		try {
			const values = JSON.parse(match[1]) as unknown;
			if (!Array.isArray(values)) return [];
			return [...new Set(values
				.map((value) => String(value || "")
					.trim()
					.replace(/^\[\[/, "")
					.replace(/\]\]$/, "")
					.split("|", 1)[0]
					.replace(/^knowledge-base\//, "")
					.replace(/\.md$/i, "")
					.replace(/^\/+/, ""))
				.filter((value) => /^wiki\/(methods|concepts|datasets|entities|projects|mocs|synthesis)\//.test(value))
			)];
		} catch {
			return [];
		}
	}

	async ensureVaultFolder(folderPath: string): Promise<void> {
		let current = "";
		for (const segment of normalizePath(folderPath).split("/")) {
			current = current ? `${current}/${segment}` : segment;
			if (!this.app.vault.getAbstractFileByPath(current)) await this.app.vault.createFolder(current);
		}
	}

	async loadSettings(): Promise<unknown[] | undefined> {
		const stored = await this.getPersistence().load();
		const rawStoredSettings = stored.settings && typeof stored.settings === "object" ? stored.settings : stored;
		const { settings: storedSettings, changed: migratedLegacyKeys } = migrateLegacySettingsKeys(
			asRecord(rawStoredSettings),
		);
		this.settings = Object.assign({}, DEFAULT_SETTINGS, storedSettings) as DashboardSettings;
		this.settings.clipperProgress = storedSettings.clipperProgress && typeof storedSettings.clipperProgress === "object" && !Array.isArray(storedSettings.clipperProgress) ? storedSettings.clipperProgress as DashboardSettings["clipperProgress"] : {};
		this.settings.paperReadingPlaces = storedSettings.paperReadingPlaces && typeof storedSettings.paperReadingPlaces === "object" && !Array.isArray(storedSettings.paperReadingPlaces)
			? storedSettings.paperReadingPlaces as DashboardSettings["paperReadingPlaces"] : {};
		this.settings.readingTime = normalizeReadingTime(storedSettings.readingTime);
		try { this.settings.libraryDirectories = libraryDirectories(storedSettings.libraryDirectories); }
		catch { this.settings.libraryDirectories = undefined; }
		this.settings.annotationColorMeanings = normalizeAnnotationColorMeanings(storedSettings.annotationColorMeanings);
		this.settings.fulltextUnpaywallEnabled=storedSettings.fulltextUnpaywallEnabled===true;
		this.settings.fulltextUnpaywallEmail=typeof storedSettings.fulltextUnpaywallEmail==="string"?storedSettings.fulltextUnpaywallEmail.slice(0,254):"";
		this.settings.knowledgeRetrievalMode = storedSettings.knowledgeRetrievalMode === "hybrid" || storedSettings.knowledgeRetrievalMode === "rerank" ? storedSettings.knowledgeRetrievalMode : "lexical";
		this.settings.knowledgeSecretId = String(storedSettings.knowledgeSecretId || "siliconflow").trim().slice(0, 200);
		const normalizedProfiles = Array.isArray(storedSettings.providerProfiles)
			? storedSettings.providerProfiles.slice(0, 20).map((profile) => normalizeProviderProfile(profile))
			: [];
		this.settings.providerProfiles = normalizedProfiles;
		this.settings.sceneProfiles = {};
		const previousAnnotation = asRecord(storedSettings.sceneProfiles).annotation;
		if (typeof previousAnnotation === "string" && previousAnnotation) this.settings.annotationBackendId = previousAnnotation;
		for (const scene of ["reading", "query"] as const) {
			const id = asRecord(storedSettings.sceneProfiles)[scene];
			if (typeof id === "string" && id) this.settings.sceneProfiles[scene] = id;
		}
		this.settings.activeProviderId = String(storedSettings.activeProviderId || "");
		const providerTimeout = Number.parseInt(String(storedSettings.providerTimeoutSeconds || ""), 10);
		this.settings.providerTimeoutSeconds = Number.isFinite(providerTimeout)
			? Math.max(3, Math.min(120, providerTimeout))
			: DEFAULT_SETTINGS.providerTimeoutSeconds;
		const taskHistoryLimit = Number.parseInt(String(storedSettings.taskHistoryLimit || ""), 10);
		this.settings.taskHistoryLimit = Number.isFinite(taskHistoryLimit)
			? Math.max(5, Math.min(100, taskHistoryLimit))
			: DEFAULT_SETTINGS.taskHistoryLimit;
		const querySessionLimit = Number.parseInt(String(storedSettings.querySessionLimit || ""), 10);
		this.settings.querySessionLimit = Number.isFinite(querySessionLimit)
			? Math.max(1, Math.min(30, querySessionLimit))
			: DEFAULT_SETTINGS.querySessionLimit;
		const queryMessageLimit = Number.parseInt(String(storedSettings.queryMessageLimit || ""), 10);
		this.settings.queryMessageLimit = Number.isFinite(queryMessageLimit)
			? Math.max(10, Math.min(100, queryMessageLimit))
			: DEFAULT_SETTINGS.queryMessageLimit;
		const storedTaskRunRecords = new Map<string, Record<string, unknown>>(
			(Array.isArray(stored.taskRuns) ? stored.taskRuns.slice(0, 300) : [])
				.map((item) => asRecord(item))
				.map((record) => [String(record.id || ""), record]),
		);
		this.taskRuns = normalizeStoredTaskRuns(stored.taskRuns, this.settings.taskHistoryLimit);
		this.querySessions = Array.isArray(stored.querySessions)
			? stored.querySessions
				.slice(0, this.settings.querySessionLimit)
				.map((session) => this.normalizeQuerySession(session))
			: [];
		this.activeQuerySessionId = typeof stored.activeQuerySessionId === "string"
			? stored.activeQuerySessionId
			: "";
		this.latestLintReport = this.normalizeLintReport(stored.latestLintReport);
		if (!this.settings.toolkitRoot) {
			this.settings.toolkitRoot = this.inferToolkitRoot();
		}
		let changed = migratedLegacyKeys || typeof previousAnnotation === "string"
			|| asRecord(storedSettings.readingTime).since !== this.settings.readingTime.since;
		// Resume only explicitly journaled cleanup. A canonical sidecar without a
		// matching marker remains recovery data and is never swept merely because
		// data.json is temporarily incomplete or restored from an older copy.
		const retainedTaskRuns: TaskRun[] = [];
		for (const run of this.taskRuns) {
			if (!run.cleanupPending) {
				retainedTaskRuns.push(run);
				continue;
			}
			try {
				await this.deleteTaskRunOutput(run.id, run.outputPath);
				changed = true;
			} catch (error) {
				retainedTaskRuns.push(run);
				console.warn(`Could not resume Dashboard task-output cleanup for ${run.id}`, error);
			}
		}
		this.taskRuns = retainedTaskRuns;
		const pluginDirectory = this.taskOutputPluginDirectory();
		try {
			const cleanup = await cleanupTaskRunStorage(pluginDirectory);
			if (cleanup.failures.length) {
				console.warn("Could not reclaim some Dashboard task-output files", cleanup.failures);
			}
		} catch (error) {
			console.warn("Could not inspect Dashboard task-output storage", error);
		}
		// A terminal output sidecar is committed before data.json. Reconcile it
		// before the generic running→interrupted recovery so a failed final
		// settings save cannot erase a real completion or its artifacts.
		for (const run of this.taskRuns) {
			if (run.cleanupPending) continue;
			if (run.completionPending) {
				run.completionPending = undefined;
				changed = true;
			}
			const completion = readTaskRunCompletion(pluginDirectory, run.id);
			const activeRun = run.status === "running" || run.status === "queued";
			if (
				!completion
				|| completion.actionId !== run.actionId
				|| completion.startedAt !== run.startedAt
				|| (!activeRun && (
					run.finishedAt !== completion.finishedAt
					|| run.status !== completion.status
					|| run.exitCode !== completion.exitCode
				))
			) continue;
			const recoveredArtifacts = normalizeTaskRunArtifacts(completion.artifacts);
			const recoveredOutput = completion.output.slice(0, 12000);
			const recoveredError = completion.error.slice(0, 4000);
			const recoveredSummary = completion.summary.slice(0, 4000);
			const recoveredProgress = completion.ingestProgress || run.ingestProgress;
			const differs = run.status !== completion.status
				|| run.exitCode !== completion.exitCode
				|| run.finishedAt !== completion.finishedAt
				|| run.output !== recoveredOutput
				|| run.outputPath !== completion.relativePath
				|| run.error !== recoveredError
				|| run.summary !== recoveredSummary
				|| JSON.stringify(run.artifacts) !== JSON.stringify(recoveredArtifacts)
				|| JSON.stringify(run.ingestProgress) !== JSON.stringify(recoveredProgress);
			if (differs) {
				run.status = completion.status;
				run.exitCode = completion.exitCode;
				run.finishedAt = completion.finishedAt;
				run.output = recoveredOutput;
				run.outputPath = completion.relativePath;
				run.error = recoveredError;
				run.summary = recoveredSummary;
				run.artifacts = recoveredArtifacts;
				run.ingestProgress = recoveredProgress;
				changed = true;
			}
		}
		const normalizedReaderFolders = normalizeReaderMarkdownFolders(
			storedSettings.readerMarkdownFolders ?? DEFAULT_SETTINGS.readerMarkdownFolders,
		);
		if (
			JSON.stringify(storedSettings.readerMarkdownFolders ?? DEFAULT_SETTINGS.readerMarkdownFolders)
			!== JSON.stringify(normalizedReaderFolders)
		) changed = true;
		this.settings.readerMarkdownFolders = normalizedReaderFolders;
		if (
			JSON.stringify(storedSettings.providerProfiles || []) !== JSON.stringify(normalizedProfiles)
			|| this.hasPlaintextCredentialFields(storedSettings)
		) {
			changed = true;
		}
		if (
			this.settings.activeProviderId
			&& !normalizedProfiles.some(
				(profile) => profile.id === this.settings.activeProviderId && profile.lastTest?.ok,
			)
		) {
			this.settings.activeProviderId = "";
			changed = true;
		}
		if (!this.querySessions.length) {
			const session = this.makeQuerySession();
			this.querySessions = [session];
			this.activeQuerySessionId = session.id;
			changed = true;
		}
		if (!this.querySessions.some((session) => session.id === this.activeQuerySessionId)) {
			this.activeQuerySessionId = this.querySessions[0].id;
			changed = true;
		}
		this.querySessions = this.querySessions.map((session) => {
			const queryBackendId = this.resolveQueryBackendId(session.queryBackendId);
			const retrievalMode = (
				queryBackendId === "codex-cli"
				|| queryBackendId === "claude-code"
				|| queryBackendId === "opencode"
			)
				? session.retrievalMode
				: "vault";
			if (queryBackendId !== session.queryBackendId || retrievalMode !== session.retrievalMode) {
				changed = true;
			}
			const messages: QueryMessage[] = session.messages.map((message) => {
				if (!["pending", "stopping"].includes(message.status)) return message;
				changed = true;
				return {
					...message,
					status: "interrupted" as const,
					progress: "",
					error: "Obsidian 或插件在回答完成前关闭，本轮查询已标记为中断。",
				};
			});
			return { ...session, queryBackendId, retrievalMode, messages };
		});
		const preferredCodexExecutable = findPreferredCodexExecutable();
		const preferredObsidianCliExecutable = findPreferredObsidianCliExecutable();
		const configuredObsidianCliExecutable = String(storedSettings.obsidianCliExecutable || "").trim();
		if (configuredObsidianCliExecutable) {
			this.settings.obsidianCliExecutable = configuredObsidianCliExecutable;
		} else if (preferredObsidianCliExecutable) {
			this.settings.obsidianCliExecutable = preferredObsidianCliExecutable;
			changed = true;
		}
		const configuredCodexExecutable = String(this.settings.codexExecutable || "").trim();
		if (
			!configuredCodexExecutable
			|| isManagedCodexExecutable(configuredCodexExecutable)
		) {
			if (
				preferredCodexExecutable
				&& configuredCodexExecutable !== preferredCodexExecutable
			) {
				this.settings.codexExecutable = preferredCodexExecutable;
				changed = true;
			}
		}
		if (!["official", "cc-switch"].includes(String(storedSettings.codexConfigSource || ""))) {
			this.settings.codexConfigSource = "official";
			changed = true;
		}
		const preferredClaudeExecutable = findPreferredClaudeExecutable();
		const configuredClaudeExecutable = String(this.settings.claudeExecutable || "").trim();
		if (!configuredClaudeExecutable && preferredClaudeExecutable) {
			this.settings.claudeExecutable = preferredClaudeExecutable;
			changed = true;
		}
		if (!["official", "cc-switch"].includes(String(storedSettings.claudeConfigSource || ""))) {
			this.settings.claudeConfigSource = inferLegacyClaudeConfigSource();
			changed = true;
		}
		const preferredOpenCodeExecutable = findPreferredOpenCodeExecutable();
		const configuredOpenCodeExecutable = String(this.settings.openCodeExecutable || "").trim();
		if (!configuredOpenCodeExecutable && preferredOpenCodeExecutable) {
			this.settings.openCodeExecutable = preferredOpenCodeExecutable;
			changed = true;
		}
		const preferredMineruExecutable = findPreferredMineruExecutable();
		const configuredMineruExecutable = String(this.settings.mineruExecutable || "").trim();
		if (!configuredMineruExecutable && preferredMineruExecutable) {
			this.settings.mineruExecutable = preferredMineruExecutable;
			changed = true;
		}
		this.settings.mineruSecretId = String(storedSettings.mineruSecretId || "").trim().slice(0, 160);
		this.settings.mineruServiceMode = storedSettings.mineruServiceMode === "private"
			|| (!storedSettings.mineruServiceMode && Boolean(String(storedSettings.mineruBaseUrl || "").trim()))
			? "private"
			: "official";
		if (this.settings.mineruServiceMode === "official" && this.settings.mineruBaseUrl) {
			this.settings.mineruBaseUrl = "";
			changed = true;
		}
		this.settings.mineruDefaultModel = storedSettings.mineruDefaultModel === "pipeline"
			|| storedSettings.mineruDefaultModel === "auto"
			? storedSettings.mineruDefaultModel
			: "vlm";
		const mineruLanguages = [
			"en", "ch", "ch_server", "japan", "korean", "latin", "arabic", "cyrillic", "devanagari",
		];
		this.settings.mineruDefaultLanguage = mineruLanguages.includes(
			String(storedSettings.mineruDefaultLanguage || ""),
		)
			? String(storedSettings.mineruDefaultLanguage)
			: DEFAULT_SETTINGS.mineruDefaultLanguage;
		this.settings.mineruDefaultOcr = storedSettings.mineruDefaultOcr === true;
		this.settings.mineruDefaultFormula = storedSettings.mineruDefaultFormula !== false;
		this.settings.mineruDefaultTable = storedSettings.mineruDefaultTable !== false;
		const mineruTimeout = Number.parseInt(String(storedSettings.mineruDefaultTimeoutSeconds || ""), 10);
		this.settings.mineruDefaultTimeoutSeconds = Number.isFinite(mineruTimeout)
			? Math.max(60, Math.min(1800, mineruTimeout))
			: DEFAULT_SETTINGS.mineruDefaultTimeoutSeconds;
		this.settings.mineruDefaultIncludeSourcePdf = storedSettings.mineruDefaultIncludeSourcePdf !== false;
		this.settings.mineruDefaultArticleWikiSource = storedSettings.mineruDefaultArticleWikiSource === "pdf"
			|| storedSettings.mineruDefaultArticleWikiSource === "article"
			? storedSettings.mineruDefaultArticleWikiSource
			: "auto";
		this.settings.mineruConfirmRemoteUpload = storedSettings.mineruConfirmRemoteUpload === true;
		Object.assign(this.settings, normalizeReaderModeSettings(storedSettings));
		this.settings.mineruReaderFollowPdfReading = storedSettings.mineruReaderFollowPdfReading !== false;
		this.settings.mineruReaderFollowVisualReading = storedSettings.mineruReaderFollowVisualReading !== false;
		this.settings.mineruReaderShowLayoutBoxes = storedSettings.mineruReaderShowLayoutBoxes !== false;
		const readerZoom = Number(storedSettings.mineruReaderPdfZoom);
		this.settings.mineruReaderPdfZoom = Number.isFinite(readerZoom)
			? Math.max(0.4, Math.min(4, readerZoom))
			: DEFAULT_SETTINGS.mineruReaderPdfZoom;
		const splitRatio = Number(storedSettings.mineruReaderSplitRatio);
		this.settings.mineruReaderSplitRatio = Number.isFinite(splitRatio)
			? Math.max(0.42, Math.min(0.78, splitRatio))
			: DEFAULT_SETTINGS.mineruReaderSplitRatio;
		this.settings.mineruReaderRenderQuality = storedSettings.mineruReaderRenderQuality === "high"
			? "high"
			: "standard";
		this.settings.actionExecutionDefaults = normalizeActionExecutionDefaults(
			storedSettings.actionExecutionDefaults,
		);
		this.settings.queryDefaultRetrievalMode = storedSettings.queryDefaultRetrievalMode === "vault"
			? "vault"
			: "web";
		this.settings.queryDefaultBackendId = String(
			storedSettings.queryDefaultBackendId || "codex-cli",
		).slice(0, 160);
		const normalizedQueryDefaultBackend = this.resolveQueryBackendId(
			this.settings.queryDefaultBackendId,
		);
		if (normalizedQueryDefaultBackend !== this.settings.queryDefaultBackendId) {
			this.settings.queryDefaultBackendId = normalizedQueryDefaultBackend;
			changed = true;
		}
		const legacySettings = this.settings as unknown as Record<string, unknown>;
		if ("paper2mdRoot" in legacySettings) {
			delete legacySettings.paper2mdRoot;
			changed = true;
		}
		if (!["official", "cc-switch"].includes(String(storedSettings.openCodeConfigSource || ""))) {
			this.settings.openCodeConfigSource = "official";
			changed = true;
		}
		// Existing Reader overrides stay available if the user opts back in.
		this.settings.codexFollowDefaults = storedSettings.codexFollowDefaults !== false;
		if (!REASONING_OPTIONS.some((option) => option.id === this.settings.codexReasoningEffort)) {
			this.settings.codexReasoningEffort = DEFAULT_SETTINGS.codexReasoningEffort;
			changed = true;
		}
		if (!REASONING_OPTIONS.some((option) => option.id === this.settings.claudeReasoningEffort)) {
			this.settings.claudeReasoningEffort = DEFAULT_SETTINGS.claudeReasoningEffort;
			changed = true;
		}
		if (!REASONING_OPTIONS.some((option) => option.id === this.settings.openCodeReasoningEffort)) {
			this.settings.openCodeReasoningEffort = DEFAULT_SETTINGS.openCodeReasoningEffort;
			changed = true;
		}
		if (!REASONING_OPTIONS.some((option) => option.id === this.settings.annotationCodexReasoningEffort)) {
			this.settings.annotationCodexReasoningEffort = DEFAULT_SETTINGS.annotationCodexReasoningEffort;
			changed = true;
		}
		if (!REASONING_OPTIONS.some((option) => option.id === this.settings.annotationClaudeReasoningEffort)) {
			this.settings.annotationClaudeReasoningEffort = DEFAULT_SETTINGS.annotationClaudeReasoningEffort;
			changed = true;
		}
		if (!REASONING_OPTIONS.some((option) => option.id === this.settings.annotationOpenCodeReasoningEffort)) {
			this.settings.annotationOpenCodeReasoningEffort = DEFAULT_SETTINGS.annotationOpenCodeReasoningEffort;
			changed = true;
		}
		if (!["default", "fast"].includes(this.settings.annotationCodexServiceTier)) {
			this.settings.annotationCodexServiceTier = "default";
			changed = true;
		}
		const annotationMaxTokens = Number.parseInt(
			String(this.settings.annotationMaxTokens || ""),
			10,
		);
		this.settings.annotationMaxTokens = Number.isFinite(annotationMaxTokens)
			? Math.max(128, Math.min(4096, annotationMaxTokens))
			: DEFAULT_SETTINGS.annotationMaxTokens;
		this.taskRuns = this.taskRuns.map((run) => {
			if (
				run.actionId === "vault-lint"
				&& run.status === "failed"
				&& run.exitCode === 1
				&& String(run.output || "").includes("Vault lint: score")
			) {
				changed = true;
				return { ...run, status: "done", error: "" };
			}
			if (run.status !== "running" && run.status !== "queued") return run;
			changed = true;
			return {
				...run,
				status: "interrupted",
				finishedAt: new Date().toISOString(),
				error: "Obsidian 或插件在任务完成前关闭，运行状态已标记为中断。",
			};
		});
		// Migrate legacy inline outputs only after every TaskRun state migration.
		// Schema-v2 sidecars bind status/timestamps, so writing them earlier would
		// make a subsequently interrupted/normalized run unreadable on reload.
		for (const run of this.taskRuns) {
			if (run.cleanupPending) continue;
			const legacyFullOutput = String(storedTaskRunRecords.get(run.id)?.output || "");
			if (!run.outputPath && legacyFullOutput.length > 12000) {
				try {
					const outputPath = await this.persistTaskRunOutput({
						...run,
						output: legacyFullOutput,
					});
					if (!outputPath) throw new Error("插件本地任务输出目录不可用");
					run.outputPath = outputPath;
					changed = true;
				} catch (error) {
					console.warn("Could not migrate Dashboard run output", error);
					throw new Error(
						`无法安全迁移旧版完整任务输出（${run.id}）；为避免截断原 data.json，本次加载已停止。`,
					);
				}
			}
		}
		if (this.taskRuns.length > this.settings.taskHistoryLimit) {
			await this.persistTaskRunRetention(
				[...this.taskRuns],
				this.settings.taskHistoryLimit,
			);
		}
		if (changed || !stored.settings) {
			await this.saveSettings();
		}
		return stored.querySessions;
	}

	async saveSettings(): Promise<void> {
		await this.getPersistence().save();
	}

	scheduleSettingsSave(delayMs = 400): Promise<void> {
		return this.getPersistence().schedule(delayMs);
	}

	async flushScheduledSettingsSave(): Promise<void> {
		await this.getPersistence().flush();
	}

	hasPlaintextCredentialFields(value: unknown): boolean {
		return hasPlaintextCredentialFields(value);
	}

	sanitizeSettingsForStorage(): DashboardSettings {
		return sanitizeSettingsForStorage(this.settings);
	}

	getProviderProfile(profileId: string): ProviderProfile | null {
		return this.settings.providerProfiles.find((profile) => profile.id === profileId) || null;
	}

	getVerifiedProviderProfiles(): ProviderProfile[] {
		return this.settings.providerProfiles.filter((profile) => {
			return profile.lastTest?.ok === true
				&& Boolean(profile.model)
				&& Boolean(profile.baseUrl);
		});
	}

	resolveQueryBackendId(backendId?: string): string {
		const normalized = String(backendId || "codex-cli");
		if (normalized === "codex-cli") return "codex-cli";
		if (normalized === "claude-code") {
			return this.isCliBackendAvailable("claude-code")
				? "claude-code"
				: "codex-cli";
		}
		if (normalized === "opencode") {
			return this.isCliBackendAvailable("opencode")
				? "opencode"
				: "codex-cli";
		}
		return this.getVerifiedProviderProfiles().some((profile) => profile.id === normalized)
			? normalized
			: "codex-cli";
	}

	isCliBackendAvailable(backendId: CliBackendId): boolean {
		const executable = backendId === "claude-code"
			? this.settings.claudeExecutable
			: backendId === "opencode"
				? this.settings.openCodeExecutable
				: this.settings.codexExecutable;
		return Boolean(executable && fs.existsSync(executable));
	}

	resolveDirectQueryExecutionConfig(profile: ProviderProfile): ExecutionConfig {
		return {
			backend: "direct-api",
			providerId: profile.id,
			providerName: profile.name,
			providerType: profile.type,
			model: profile.model,
			reasoningEffort: null,
			serviceTier: null,
		};
	}

	createLLMProvider(profileOrId: ProviderProfile | string): LLMProvider {
		if (profileOrId === "codex-cli") {
			return new CodexCliProvider(this, {
				id: "codex-cli",
				name: "Codex CLI",
				model: this.settings.codexFollowDefaults ? "" : this.settings.codexModel,
				timeoutSeconds: Math.min(30, this.settings.providerTimeoutSeconds || 20),
			});
		}
		const profile = typeof profileOrId === "string"
			? this.getProviderProfile(profileOrId)
			: normalizeProviderProfile(profileOrId);
		if (!profile) throw new ProviderConnectionError("configuration", "供应商配置不存在");
		switch (profile.type) {
			case "openai":
				return new OpenAIProvider(this, profile);
			case "anthropic":
				return new AnthropicProvider(this, profile);
			case "openai-compatible":
				return new OpenAICompatibleProvider(this, profile);
			case "ollama":
				return new OllamaProvider(this, profile);
			case "lm-studio":
				return new LMStudioProvider(this, profile);
			default:
				throw new ProviderConnectionError("unsupported", `不支持的供应商类型：${profile.type}`);
		}
	}

	async listProviderModels(profileId: string): Promise<ProviderModel[]> {
		const provider = this.createLLMProvider(profileId);
		return provider.listModels();
	}

	getCliModelDiscovery(backendId: CliBackendId): CliModelDiscoveryResult | null {
		return this.cliModelDiscoveryCache.get(backendId)?.result || null;
	}

	getAnnotationCliDiscovery(backend: AnnotationCliBackend): AnnotationCliDiscovery | null {
		return this.annotationCliDiscovery.get(backend, this.annotationCliExecutable(backend));
	}
	refreshAnnotationCliDiscovery(backend: AnnotationCliBackend): Promise<AnnotationCliDiscovery> {
		return this.annotationCliDiscovery.refresh(backend, this.annotationCliExecutable(backend));
	}
	private annotationCliExecutable(backend: AnnotationCliBackend): string {
		return backend === "codebuddy" ? this.settings.annotationCodeBuddyExecutable : backend === "qoderclicn" ? this.settings.annotationQoderExecutable : this.settings.openCodeExecutable;
	}

	async discoverCliModels(
		backendId: CliBackendId,
		force = false,
	): Promise<CliModelDiscoveryResult> {
		const executable = backendId === "claude-code"
			? this.settings.claudeExecutable
			: backendId === "opencode"
				? this.settings.openCodeExecutable
				: this.settings.codexExecutable;
		const configuredModel = backendId === "claude-code"
			? this.settings.claudeModel
			: backendId === "opencode"
				? this.settings.openCodeModel
				: this.settings.codexFollowDefaults ? "" : this.settings.codexModel;
		const signature = `${executable}\u0000${configuredModel}`;
		const sourceSignature = backendId === "claude-code"
			? this.settings.claudeConfigSource
			: backendId === "opencode"
				? this.settings.openCodeConfigSource
				: this.settings.codexConfigSource;
		const signatureWithSource = `${signature}\u0000${sourceSignature}`;
		const cached = this.cliModelDiscoveryCache.get(backendId);
		if (
			!force
			&& cached
			&& cached.signature === signatureWithSource
			&& cached.expiresAt > Date.now()
		) {
			return cached.result;
		}
		const existing = this.cliModelDiscoveryInFlight.get(backendId);
		if (existing) return existing;
		const pending = this.processExecution.discoverCliModels(this.settings, backendId)
			.then((result) => {
				this.cliModelDiscoveryCache.set(backendId, {
					signature: signatureWithSource,
					expiresAt: Date.now() + (backendId === "claude-code" ? 5000 : 300000),
					result,
				});
				return result;
			})
			.finally(() => {
				this.cliModelDiscoveryInFlight.delete(backendId);
			});
		this.cliModelDiscoveryInFlight.set(backendId, pending);
		return pending;
	}

	invalidateCliModelDiscovery(backendId: CliBackendId): void {
		this.cliModelDiscoveryCache.delete(backendId);
	}

	async testProviderConnection(profileId: string): Promise<ProviderConnectionTestResult> {
		if (profileId === "claude-code") {
			const result = await this.processExecution.probeClaudeCode(this.settings);
			this.providerRuntimeState.set("claude-code", { status: "done", result });
			this.invalidateCliModelDiscovery("claude-code");
			return result;
		}
		if (profileId === "opencode") {
			const result = await this.processExecution.probeOpenCode(this.settings);
			this.providerRuntimeState.set("opencode", { status: "done", result });
			this.invalidateCliModelDiscovery("opencode");
			return result;
		}
		const provider = this.createLLMProvider(profileId);
		const result = await provider.testConnection();
		if (profileId !== "codex-cli") {
			const profile = this.getProviderProfile(profileId);
			if (profile) {
				profile.lastTest = {
					ok: result.ok === true,
					type: String(result.type || ""),
					model: String(result.model || profile.model),
					modelExists: result.modelExists === true
						? true
						: result.modelExists === false
							? false
							: null,
					endpoint: String(result.endpoint || profile.baseUrl).slice(0, 500),
					message: String(result.message || "").slice(0, 500),
					responseTimeMs: Number(result.responseTimeMs || 0),
					streamingVerified: result.streaming?.verified === true,
					testedAt: String(result.testedAt || new Date().toISOString()),
				};
				profile.updatedAt = new Date().toISOString();
				if (result.ok && !this.settings.activeProviderId) {
					this.settings.activeProviderId = profile.id;
				}
				if (!result.ok && this.settings.activeProviderId === profile.id) {
					this.settings.activeProviderId = "";
				}
				await this.saveSettings();
			}
		}
		return result;
	}

	async providerHttpRequest(
		options: ProviderHttpRequestOptions,
	): Promise<ProviderHttpResponse> {
		return this.providerTransport.request(options);
	}

	providerHttpStream(
		options: ProviderHttpStreamOptions,
	): Promise<ProviderHttpStreamResponse> {
		return this.providerTransport.stream(options);
	}

	normalizeProviderError(error: unknown): NormalizedProviderError {
		return normalizeHttpProviderError(error);
	}

	getProviderErrorLabel(type: string): string {
		const labels: Record<string, string> = {
			configuration: "配置不完整",
			"missing-secret": "缺少凭据",
			"secret-storage-unavailable": "SecretStorage 不可用",
			authentication: "认证失败",
			"model-not-found": "模型不存在",
			"endpoint-not-found": "Endpoint 不存在",
			"local-service-offline": "本地服务未启动",
			timeout: "请求超时",
			"connect-timeout": "连接超时",
			"read-timeout": "读取超时",
			"response-too-large": "响应体过大",
			"rate-limit": "请求限流",
			server: "供应商服务错误",
			dns: "域名解析失败",
			network: "网络错误",
			protocol: "响应格式错误",
			cancelled: "请求已停止",
			attachment: "图片附件无效",
			unsupported: "尚未支持",
			"http-unavailable": "HTTP API 不可用",
			unknown: "未知错误",
		};
		return labels[type] || type || "未知错误";
	}

	probeCodexCliConnection(): Promise<ProviderConnectionTestResult> {
		return this.processExecution.probeCodexCli(this.settings);
	}

	probeMineruCliConnection(): Promise<ProviderConnectionTestResult> {
		return this.processExecution.probeMineruCli(this.settings);
	}

	private getMineruToken(): string {
		const secretId = String(this.settings.mineruSecretId || "").trim();
		if (!secretId) return "";
		return String(this.app.secretStorage?.getSecret?.(secretId) || "").trim();
	}

	async probeObsidianCliConnection(): Promise<ObsidianCliConnectionResult> {
		const result = await this.obsidianCliService.probe({
			executable: this.settings.obsidianCliExecutable,
			vaultName: this.app.vault.getName(),
			pluginId: this.manifest.id,
			cwd: this.settings.toolkitRoot && fs.existsSync(this.settings.toolkitRoot)
				? this.settings.toolkitRoot
				: process.cwd(),
		});
		this.obsidianCliProbeState = { status: "done", result };
		return result;
	}

	async clearCompletedTaskHistory(): Promise<number> {
		return this.withTaskRunMutation(async () => {
			const originalRuns = [...this.taskRuns];
			const removable = originalRuns.filter((run) => (
				run.status !== "running"
				&& run.status !== "queued"
				&& !this.finishingTaskRunIds.has(run.id)
			));
			const removableIds = new Set(removable.map((run) => run.id));
			// Phase 1 marker: never remove the only discoverable reference before
			// its sidecar unlink has completed.
			this.taskRuns = originalRuns.map((run) => (
				removableIds.has(run.id) ? { ...run, cleanupPending: true } : run
			));
			try {
				await this.saveSettings();
			} catch (error) {
				this.taskRuns = originalRuns;
				throw error;
			}

			const cleanupFailures: TaskRun[] = [];
			let removed = 0;
			for (const run of removable) {
				try {
					await this.deleteTaskRunOutput(run.id, run.outputPath);
					removed += 1;
				} catch (error) {
					cleanupFailures.push({ ...run, cleanupPending: true });
					console.warn(`Could not delete Dashboard task output for ${run.id}`, error);
				}
			}
			const failedById = new Map(cleanupFailures.map((run) => [run.id, run]));
			this.taskRuns = originalRuns
				.filter((run) => !removableIds.has(run.id) || failedById.has(run.id))
				.map((run) => failedById.get(run.id) || run);
			let finalizeError: unknown = null;
			try {
				await this.saveSettings();
			} catch (error) {
				finalizeError = error;
			}
			if (cleanupFailures.length) {
				throw new Error(
					`已清理 ${removed} 条；另有 ${cleanupFailures.length} 条输出文件删除失败，记录已保留以便重试。`,
				);
			}
			if (finalizeError) {
				console.warn("Could not finalize cleared Dashboard task history", finalizeError);
				throw new Error("输出文件已清理，但历史收尾保存失败；下次启动会继续完成对账。");
			}
			return removed;
		});
	}

	openLegacyQueryHistory(): void {
		new LegacyQueryHistoryModal(this.app, this).open();
	}

	async resetQueryHistory(): Promise<void> {
		if (this.querySessions.some(session => this.queryTasks?.forSession(session.id))) {
			throw new Error("旧版问答正在运行，请等待完成或停止后再清理。");
		}
		const previous = this.querySessions;
		const active = this.activeQuerySessionId;
		const removedIds = new Set(this.querySessions.map(session => session.id));
		const session = this.makeQuerySession();
		this.querySessions = [session];
		this.activeQuerySessionId = session.id;
		try { await this.saveSettings(); }
		catch (error) {
			this.querySessions = previous;
			this.activeQuerySessionId = active;
			throw error;
		}
		for (const leaf of this.app?.workspace?.getLeavesOfType?.(QUERY_WIKI_VIEW_TYPE) ?? []) {
			if (leaf.view instanceof QueryWikiView) void leaf.view.render();
		}
		await this.cleanupQueryAnswerFiles([], removedIds);
	}

	getBuildIdentity(): string {
		return typeof RAR_BUILD_ID === "string" ? RAR_BUILD_ID : `Research Agent Reader ${this.manifest?.version || "未知版本"} · 未标记构建`;
	}

	buildDiagnosticsSummary(): string {
		const describe = (label: string, kind: "codex" | "claude" | "opencode" | "mineru" | "obsidian", executable: string) => {
			const detection = describeCliExecutable(kind, executable);
			return `${label}: ${detection.found ? "可用" : "不可用"} · ${detection.sourceLabel}`;
		};
		return [
			this.getBuildIdentity(),
			`平台: ${process.platform} ${process.arch}`,
			`工具包根目录: ${this.settings.toolkitRoot && fs.existsSync(this.settings.toolkitRoot) ? "可用" : "不可用"}`,
			describe("Codex CLI", "codex", this.settings.codexExecutable),
			describe("Claude Code", "claude", this.settings.claudeExecutable),
			describe("OpenCode", "opencode", this.settings.openCodeExecutable),
			describe("MinerU CLI", "mineru", this.settings.mineruExecutable),
			describe("Obsidian CLI", "obsidian", this.settings.obsidianCliExecutable),
			`MinerU 服务: ${this.settings.mineruServiceMode === "private" ? "私有部署" : "官方服务"}`,
			`Python: ${this.settings.pythonExecutable && fs.existsSync(this.settings.pythonExecutable) ? "可用" : "不可用"}`,
			`Direct API 配置数: ${this.settings.providerProfiles.length}`,
			"体检范围: wiki/ 与 Vault 顶层 Markdown；排除 papers/、Clippings/（仅检查跨根链接边界）",
			"凭据、endpoint、正文和对话内容: 已排除",
		].join("\n");
	}

	makeQuerySession(title = "新对话"): QuerySession {
		const now = new Date().toISOString();
		const queryBackendId = this.resolveQueryBackendId(this.settings.sceneProfiles?.query || this.settings.activeProviderId || this.settings.queryDefaultBackendId);
		const directApi = !isCliBackendId(queryBackendId);
		const defaultRetrievalMode = this.settings.queryDefaultRetrievalMode === "vault"
			? "vault"
			: "web";
		return {
			id: `query-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
			title,
			retrievalMode: directApi ? "vault" : defaultRetrievalMode,
			queryBackendId,
			createdAt: now,
			updatedAt: now,
			messages: [],
		};
	}

	normalizeQuerySession(session: unknown): QuerySession {
		const source = asRecord(session);
		const fallback = this.makeQuerySession();
		const messages: QueryMessage[] = Array.isArray(source.messages)
			? source.messages.slice(-(this.settings.queryMessageLimit || DEFAULT_SETTINGS.queryMessageLimit)).map((value) => {
				const message = asRecord(value);
				const role = message.role === "user" ? "user" : "assistant";
				const text = String(message.content || "");
				const content = text.slice(0, 20000);
				const declaredLength = message.contentLength;
				const contentLength = typeof declaredLength === "number" && Number.isInteger(declaredLength) && declaredLength > text.length
					? declaredLength : text.length;
				return {
				id: String(message.id || this.createQueryMessageId()),
					role,
					content,
					...(role === "assistant" && contentLength > content.length ? { contentLength } : {}),
					...(message.outputLimitReached === true ? { outputLimitReached: true as const } : {}),
				attachments: normalizeVaultImageAttachments(message.attachments),
				status: normalizeQueryMessageStatus(message.status),
				progress: String(message.progress || ""),
				createdAt: String(message.createdAt || new Date().toISOString()),
				runId: String(message.runId || ""),
				retrievalTrace: message.retrievalTrace && typeof message.retrievalTrace === "object"
					? message.retrievalTrace as Record<string, unknown>
					: null,
				vaultSources: normalizeQueryVaultSources(message.vaultSources, {
					resolveVaultPath: makeVaultSourcePathResolver(this.app),
				}),
				webSources: normalizeQueryWebSources(message.webSources),
				citationValidation: normalizeQueryCitationValidation(message.citationValidation),
				retrievalPath: normalizeQueryRetrievalPath(message.retrievalPath),
				retrievalMode: message.retrievalMode === "vault" ? "vault" : "web",
				queryBackendId: String(message.queryBackendId || "codex-cli").slice(0, 100),
				providerName: String(message.providerName || "").slice(0, 80),
				model: String(message.model || "").slice(0, 160),
				error: String(message.error || "").slice(0, 12000),
			};
			})
			: [];
		return {
			id: String(source.id || fallback.id),
			title: String(source.title || "新对话").slice(0, 80),
			retrievalMode: source.retrievalMode === "vault" ? "vault" : "web",
			queryBackendId: String(source.queryBackendId || "codex-cli").slice(0, 100),
			createdAt: String(source.createdAt || fallback.createdAt),
			updatedAt: String(source.updatedAt || fallback.updatedAt),
			messages,
		};
	}

	createQueryMessageId(): string {
		return `message-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
	}

	getQuerySessions(): QuerySession[] {
		return [...this.querySessions].sort((a, b) => {
			return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
		});
	}

	getActiveQuerySession(): QuerySession {
		const active = this.querySessions.find(
			(session) => session.id === this.activeQuerySessionId,
		) || this.querySessions[0];
		if (active) return active;
		const fallback = this.makeQuerySession();
		this.querySessions = [fallback];
		this.activeQuerySessionId = fallback.id;
		return fallback;
	}

	async createQuerySession(): Promise<QuerySession> {
		const activeSession = this.getActiveQuerySession();
		if (activeSession && activeSession.messages.length === 0) {
			return activeSession;
		}
		const session = this.makeQuerySession();
		this.querySessions = [session, ...this.querySessions].slice(
			0,
			this.settings.querySessionLimit || DEFAULT_SETTINGS.querySessionLimit,
		);
		this.activeQuerySessionId = session.id;
		await this.saveSettings();
		return session;
	}

	async setActiveQuerySession(sessionId: string): Promise<void> {
		if (!this.querySessions.some((session) => session.id === sessionId)) return;
		this.activeQuerySessionId = sessionId;
		await this.saveSettings();
	}

	async clearActiveQuerySession(): Promise<void> {
		const session = this.getActiveQuerySession();
		session.messages = [];
		session.title = "新对话";
		session.updatedAt = new Date().toISOString();
		await this.saveSettings();
		await this.cleanupQueryAnswerFiles([], new Set([session.id]));
	}

	async deleteActiveQuerySession(): Promise<QuerySession | null> {
		const session = this.getActiveQuerySession();
		if (!session) return null;
		if (this.querySessions.length <= 1) {
			await this.clearActiveQuerySession();
			return this.getActiveQuerySession();
		}
		this.querySessions = this.querySessions.filter((item) => item.id !== session.id);
		const nextSession = this.getQuerySessions()[0] || this.querySessions[0];
		this.activeQuerySessionId = nextSession.id;
		await this.saveSettings();
		await this.cleanupQueryAnswerFiles([], new Set([session.id]));
		return nextSession;
	}

	private async cleanupQueryAnswerFiles(rawSessions: unknown[], removedIds?: ReadonlySet<string>): Promise<void> {
		try {
			const root = this.readingPluginDirectory();
			const files = await listQueryAnswerFiles(root, removedIds);
			const keep = new Map<string, Set<string>>();
			for (const value of [...rawSessions, ...this.querySessions]) {
				const session = asRecord(value);
				if (typeof session.id !== "string") continue;
				const ids = keep.get(session.id) ?? new Set<string>();
				keep.set(session.id, ids);
				if (!Array.isArray(session.messages)) continue;
				for (const message of session.messages) {
					const id = asRecord(message).id;
					if (typeof id === "string") ids.add(id);
				}
			}
			for (const [id, messages] of files) {
				const referenced = keep.get(id);
				const obsolete = messages.filter(message => !referenced?.has(message));
				await deleteQueryAnswerFiles(root, id, obsolete, Boolean(removedIds) || !referenced);
			}
		} catch (error) {
			new Notice(`完整回答文件清理失败：${error instanceof Error ? error.message : String(error)}`);
		}
	}

	async setActiveQueryMode(mode: QueryRetrievalMode | string): Promise<void> {
		const session = this.getActiveQuerySession();
		session.retrievalMode = mode === "vault" ? "vault" : "web";
		session.updatedAt = new Date().toISOString();
		await this.saveSettings();
	}

	async setActiveQueryBackend(backendId: string): Promise<void> {
		const session = this.getActiveQuerySession();
		session.queryBackendId = this.resolveQueryBackendId(backendId);
		session.updatedAt = new Date().toISOString();
		await this.saveSettings();
	}

	async appendQueryMessages(
		sessionId: string,
		messages: QueryMessage[],
		firstQuestion = "",
	): Promise<void> {
		const session = this.querySessions.find((item) => item.id === sessionId);
		if (!session) throw new Error("查询会话不存在");
		session.messages = [...session.messages, ...messages].slice(
			-(this.settings.queryMessageLimit || DEFAULT_SETTINGS.queryMessageLimit),
		);
		if (session.title === "新对话" && firstQuestion) {
			session.title = firstQuestion.replace(/\s+/g, " ").slice(0, 36);
		}
		session.updatedAt = new Date().toISOString();
		await this.saveSettings();
	}

	async saveFullAnswer(sessionId: string, messageId: string, text: string): Promise<void> {
		await writeQueryAnswerFile(this.readingPluginDirectory(), sessionId, messageId, text);
	}

	async updateQueryMessage(
		sessionId: string,
		messageId: string,
		updates: Partial<QueryMessage>,
		saveMode: "immediate" | "debounced" = "immediate",
	): Promise<QueryMessage | null> {
		const session = this.querySessions.find((item) => item.id === sessionId);
		if (!session) return null;
		const index = session.messages.findIndex((message) => message.id === messageId);
		if (index === -1) return null;
		session.messages[index] = {
			...session.messages[index],
			...updates,
		};
		if (updates.status === "done" && !updates.outputLimitReached) {
			delete session.messages[index].outputLimitReached;
		}
		if (typeof session.messages[index].content === "string") {
			session.messages[index].content = session.messages[index].content.slice(0, 20000);
		}
		if (typeof session.messages[index].error === "string") {
			session.messages[index].error = session.messages[index].error.slice(0, 12000);
		}
		session.updatedAt = new Date().toISOString();
		if (saveMode === "debounced") {
			await this.scheduleSettingsSave();
		} else {
			await this.flushScheduledSettingsSave();
			await this.saveSettings();
		}
		return session.messages[index];
	}

	buildQueryActionInput(
		question: string,
		priorMessages: QueryMessage[],
		mode: QueryRetrievalMode = "web",
		attachments: VaultImageAttachment[] = [],
	): string {
		const completed = Array.isArray(priorMessages)
			? priorMessages.filter((message) => message.status === "done" && message.content)
			: [];
		const recent = completed.slice(-8).map((message) => ({
			role: message.role,
			content: String(message.content).slice(0, 3000),
		}));
		const olderUsers = completed
			.slice(0, Math.max(0, completed.length - 8))
			.filter((message) => message.role === "user")
			.slice(-6)
			.map((message) => String(message.content).replace(/\s+/g, " ").slice(0, 240));
		const firstQuestion = completed.find((message) => message.role === "user")?.content || "";
		const summaryParts = [];
		if (firstQuestion) summaryParts.push(`对话起点：${String(firstQuestion).replace(/\s+/g, " ").slice(0, 400)}`);
		if (olderUsers.length) summaryParts.push(`较早追问：${olderUsers.join("；")}`);
		return JSON.stringify({
			kind: "query-session",
			schema_version: 1,
			mode: mode === "vault" ? "vault" : "web",
			question,
			conversation_summary: summaryParts.join("\n"),
			recent_turns: recent,
			attachments: normalizeVaultImageAttachments(attachments),
		});
	}

	inferToolkitRoot(): string {
		const adapter = this.app.vault.adapter;
		if (!(adapter instanceof FileSystemAdapter)) return "";
		const vaultRoot = adapter.getBasePath();
		const parent = path.dirname(vaultRoot);
		const isToolkitRoot = (candidate: string): boolean => (
			fs.existsSync(path.join(candidate, "AGENTS.md"))
			&& fs.existsSync(path.join(candidate, "tool-library", "scripts", "run_vault_action.py"))
		);
		if (path.relative(path.join(parent, "knowledge-base"), vaultRoot) === "" && isToolkitRoot(parent)) return parent;
		if (isToolkitRoot(vaultRoot)) return vaultRoot;
		return "";
	}

	getTaskRuns(): TaskRun[] {
		const acquisitionRuns = this.acquisitionServices.get("production")?.list().map(acquisitionTaskRun) || [];
		return [...this.taskRuns, ...acquisitionRuns, ...(this.jatsWikiService?.taskRuns() || [])].sort((a, b) => {
			return new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime();
		});
	}

	subscribeTaskRuns(listener: (progressOnly?: boolean) => void): () => void {
		this.taskRunListeners.add(listener);
		return () => { this.taskRunListeners.delete(listener); };
	}

	private notifyTaskRuns(progressOnly = false): void {
		for (const listener of [...this.taskRunListeners]) {
			try { listener(progressOnly); } catch (error) { console.warn("Could not refresh Dashboard tasks", error); }
		}
	}

	updateIngestProgress(runId: string, value: unknown): void {
		const run = this.getTaskRun(runId), progress = normalizeIngestProgress(value);
		if (!run || run.actionId !== "paper-ingest" || !["running", "queued"].includes(run.status) || !progress) return;
		const before = run.ingestProgress;
		if (before && JSON.stringify(before.steps) === JSON.stringify(progress.steps) && before.steps.indexOf(before.stage) > progress.steps.indexOf(progress.stage)) return;
		if (JSON.stringify(before) === JSON.stringify(progress)) return;
		run.ingestProgress = progress;
		this.notifyTaskRuns(true);
		// Persist stage transitions only; tool updates stay in memory until the
		// next stage/completion. No extra model requests or per-token disk writes.
		if (!before || before.stage !== progress.stage || before.waiting !== progress.waiting) {
			void this.withTaskRunMutation(() => this.saveSettings()).catch(error => console.warn("Could not save intake progress", error));
		}
	}

	getTaskRun(runId: string): TaskRun | null {
		const wiki = this.jatsWikiService?.taskRuns().find(r => r.id === runId); if (wiki) return wiki;
		const acquisition = this.acquisitionServices.get("production")?.get(runId);
		return acquisition ? acquisitionTaskRun(acquisition) : this.taskRuns.find((run) => run.id === runId) || null;
	}

	getAcquisitionService(mode: AcquisitionMode = "production"): AcquisitionService {
		let service = this.acquisitionServices.get(mode);
		if (!service) {
			const directory = this.readingPluginDirectory();
			const deviceId = createHash("sha256").update(hostname() + "\n" + path.resolve(directory).toLowerCase()).digest("hex");
			const storage = new FileAcquisitionStorage(directory, mode);
			service = new AcquisitionService(new AcquisitionRepository(storage, mode), deviceId, mode === "demo" ? new DemoAcquisitionBackend() : new PmcAcquisitionBackend(new HttpsSourceTransport(), storage,undefined,()=>({enabled:this.settings.fulltextUnpaywallEnabled,email:this.settings.fulltextUnpaywallEmail}),new FileSourceStorage(directory)));
			if (mode === "production") service.subscribe(progressOnly => { if (!progressOnly) this.notifyTaskRuns(); });
			this.acquisitionServices.set(mode, service);
		}
		return service;
	}

	openFulltextAcquisition(mode: AcquisitionMode = "production", jobId?: string): void {
		try {
			this.showFulltextAcquisition(mode, jobId);
		} catch { new Notice("全文获取需要可读写的桌面插件目录"); }
	}
	private showFulltextAcquisition(mode: AcquisitionMode, jobId?: string, identity?: PaperIntakeContext["identity"]): void {
		if (this.acquisitionClosing) throw new Error("插件已关闭");
		const modal = new FulltextAcquisitionModal(this.app, this.getAcquisitionService(mode), jobId, () => this.acquisitionModals.delete(modal), id => this.openAcquiredPdf(id), {open:id=>openAcquiredIntake(this,id),save:id=>openSourceSave(this,id),jats:id=>openJatsSave(this,id),runs:()=>this.getTaskRuns(),subscribe:listener=>this.subscribeTaskRuns(listener),openRun:run=>new TaskResultModal(this.app,this,run).open()}, identity);
		this.acquisitionModals.add(modal); modal.open();
	}
	private sourceIntakeService?:SourceIntakeService;
	private jatsIntakeService?:JatsIntakeService;
	private jatsWikiService?: JatsWikiService;
	getJatsWikiService(): JatsWikiService {
		if (this.acquisitionClosing) throw new Error("插件已关闭");
		if (!this.jatsWikiService) {
			const storage = new FileSourceStorage(this.getActiveVaultRoot());
			this.jatsWikiService = new JatsWikiService({ catalog: this.getSourceCatalog(), journal: new FileSourceStorage(this.readingPluginDirectory()),
				readNote: async p => { const bytes = await storage.read(p, 4 * 1024 * 1024); return bytes ? Buffer.from(bytes).toString("utf8") : null; },
				commit: async (citekey, fields, content, created, verify) => {
					await commitSourceNote({ app: this.app }, citekey, fields, "", { created, expectedContent: content, beforeCreate: verify });
					const adapter = this.app.vault.adapter as typeof this.app.vault.adapter & { reconcileInternalFile?(path: string): void | Promise<void> };
					await adapter.reconcileInternalFile?.(`wiki/sources/${citekey}.md`);
				},
				run: async request => {
					const profile = this.getVerifiedProviderProfiles().find(p => p.id === request.profileId); if (!profile) throw new Error("请选择已通过连接测试的 Direct API 模型");
					const provider = this.createLLMProvider({ ...profile, timeoutSeconds: Math.max(60, Math.min(120, profile.timeoutSeconds)) });
					return runBoundedAgentLoop({ system: request.system, user: request.user, tools: request.tools, signal: request.signal, provider, model: profile.model,
						maxSteps: Math.max(3, Math.min(8, this.settings.lightAgentMaxSteps || 8)), maxTokens: Math.max(512, Math.min(8192, this.settings.lightAgentMaxOutputTokens || 4096)),
						timeoutMs: Math.max(60_000, Math.min(600_000, this.settings.taskTimeoutMinutes * 60_000 || 300_000)), providerTimeoutMs: 120_000, maxToolOutputChars: 60000, maxToolResultChars: 24000,
						onStep: step => request.progress(step.title + (step.detail ? " · " + step.detail : "")) });
				} });
			this.jatsWikiService.subscribe(() => this.notifyTaskRuns());
		}
		return this.jatsWikiService;
	}
	async openJatsWiki(key: string, requestId?: string): Promise<void> { await openJatsWiki(this, key, requestId); }
	async openJatsWikiTask(runId: string): Promise<void> {
		const service = this.getJatsWikiService(); await service.ready(); const record = service.get(runId);
		if (!record) throw new Error("JATS Wiki 草稿记录不存在"); await this.openJatsWiki(record.request.packageKey, runId);
	}
	getJatsIntakeService():JatsIntakeService {
		if(this.acquisitionClosing)throw new Error("插件已关闭");return this.jatsIntakeService ||= new JatsIntakeService({deviceId:this.getAcquisitionService().deviceId,catalog:this.getSourceCatalog(),journal:new FileSourceStorage(this.readingPluginDirectory()),index:sourceIndexIO(this.app,this.getActiveVaultRoot()),read:id=>this.getAcquisitionService().previewJats(id),link:async(id,key)=>{await this.getAcquisitionService().linkSourcePackage(id,key);const adapter=this.app.vault.adapter as typeof this.app.vault.adapter&{reconcileInternalFile?(path:string):void|Promise<void>};await adapter.reconcileInternalFile?.(`papers/${key}/article.md`);}});
	}
	getSourceCatalog() { return createVaultCatalog(this.app,this.getActiveVaultRoot(),()=>readPaperRecordIdentities(new FileSourceStorage(this.readingPluginDirectory()))); }
	getSourceIntakeService():SourceIntakeService {
		if(this.acquisitionClosing)throw new Error("插件已关闭");
		return this.sourceIntakeService ||= new SourceIntakeService({deviceId:this.getAcquisitionService().deviceId,catalog:this.getSourceCatalog(),journal:new FileSourceStorage(this.readingPluginDirectory()),index:sourceIndexIO(this.app,this.getActiveVaultRoot()),
			readSource:async id=>{const service=this.getAcquisitionService(),source=await service.intakeSource(id),preview=await service.preview(id);return {...source,bytes:preview.bytes};},
			render:(source,page,signal)=>renderAuthorizedPdfIdentityPage({path:source.path,directory:path.dirname(source.path),originalFileName:path.basename(source.path),size:source.snapshot.artifact.byteLength,sha256:source.snapshot.artifact.sha256,retainFiles:true},page,{signal,bytes:source.bytes}),
			link:async(id,key)=>{await this.getAcquisitionService().linkSourcePackage(id,key);const adapter=this.app.vault.adapter as typeof this.app.vault.adapter&{reconcileInternalFile?(path:string):void|Promise<void>};await adapter.reconcileInternalFile?.("papers/"+key+"/source.pdf");},
		});
	}

	async openAcquiredPdf(jobId: string): Promise<void> {
		const { snapshot, bytes } = await this.getAcquisitionService().preview(jobId);
		if (this.acquisitionClosing) return;
		const modal = new AcquiredPdfPreview(this.app, bytes, snapshot, () => this.fulltextPreviews.delete(modal));
		this.fulltextPreviews.add(modal); modal.open();
	}

	getRunningTaskRun(actionId: string): TaskRun | null {
		const actionIds = ["vault-lint", "vault-lint-fix"].includes(actionId)
			? new Set(["vault-lint", "vault-lint-fix"])
			: new Set([actionId]);
		return this.getTaskRuns().find((run) => (
			actionIds.has(run.actionId)
			&& (run.status === "running" || run.status === "queued")
			&& (run.actionId !== "fulltext-acquisition" || this.acquisitionServices.get("production")?.owned(this.acquisitionServices.get("production")!.get(run.id)!))
		)) || null;
	}

	private taskOutputPluginDirectory(): string {
		return this.app?.vault?.adapter instanceof FileSystemAdapter ? this.readingPluginDirectory() : "";
	}

	getTaskRunOutput(run: TaskRun): string {
		if (run?.outputPath) {
			const output = readTaskRunOutput(
				this.taskOutputPluginDirectory(),
				this.settings.toolkitRoot,
				run,
				String(run.outputPath),
			);
			if (output !== null) return output;
		}
		return String(run?.output || "");
	}

	async deleteTaskRunOutput(runId: string, storedRelativePath = ""): Promise<boolean> {
		return deletePersistedTaskRunOutput(this.taskOutputPluginDirectory(), this.settings.toolkitRoot, runId, storedRelativePath);
	}

	async persistTaskRunOutput(run: TaskRun): Promise<string> {
		return writeTaskRunOutput(this.taskOutputPluginDirectory(), run);
	}

	isActionRunning(actionId: string): boolean {
		return this.getRunningTaskRun(actionId) !== null;
	}

	getModelLabel(model: string): string {
		for (const cached of this.cliModelDiscoveryCache.values()) {
			const discovered = cached.result.models.find((option) => option.id === model);
			if (discovered) return discovered.label;
		}
		return MODEL_OPTIONS.find((option) => option.id === model)?.label || model;
	}

	getReasoningLabel(reasoningEffort: string): string {
		return REASONING_OPTIONS.find((option) => option.id === reasoningEffort)?.label || reasoningEffort;
	}

	supportsFast(model: string): boolean {
		if (!model) return true; // An explicit speed choice applies to the CLI-selected model.
		const discovered = this.cliModelDiscoveryCache
			.get("codex-cli")
			?.result.models.find((option) => option.id === model);
		if (discovered) return discovered.supportsFast;
		return MODEL_OPTIONS.find((option) => option.id === model)?.supportsFast === true;
	}

	resolveActionExecutionConfig(
		action: DashboardAction,
		overrides: ExecutionOverrides = {},
	): CodexExecutionConfig {
		const inherit = this.settings.codexFollowDefaults || this.settings.codexConfigSource === "cc-switch";
		const saved = this.settings.actionExecutionDefaults?.[action.id];
		const configured = !inherit && saved?.backend === "codex-cli" ? saved : undefined;
		const requestedModel = overrides.model?.trim() || "";
		const requestedEffort = overrides.reasoningEffort?.trim() || "";
		const explicitEffort = REASONING_OPTIONS.some(option => option.id === requestedEffort);
		const model = requestedModel || configured?.model || (inherit ? "" : this.settings.codexModel);
		const reasoningEffort = explicitEffort ? requestedEffort
			: configured?.reasoningEffort || (inherit ? "" : this.settings.codexReasoningEffort);
		const tier = overrides.serviceTier || configured?.serviceTier || "inherit";
		return {
			backend: "codex-cli",
			model,
			reasoningEffort,
			serviceTier: tier === "fast" && !this.supportsFast(model) ? "inherit" : tier,
			modelSource: requestedModel ? "本次覆盖" : configured?.model ? "任务设置"
				: model ? "插件设置" : getCodexDefaultModelLabel(this.settings.codexConfigSource),
			reasoningSource: explicitEffort ? "本次覆盖" : configured?.reasoningEffort ? "任务设置"
				: inherit ? "Codex CLI 配置" : "插件设置",
		};
	}

	resolveCliActionExecutionConfig(
		action: DashboardAction,
		backendId: CliBackendId,
		overrides: ExecutionOverrides = {},
	): CodexExecutionConfig {
		if (backendId === "codex-cli") {
			return this.resolveActionExecutionConfig(action, overrides);
		}
		const isOpenCode = backendId === "opencode";
		const configuredDefault = this.settings.actionExecutionDefaults?.[action.id];
		const configuredForBackend = configuredDefault?.backend === backendId
			? configuredDefault
			: null;
		const requestedModel = typeof overrides.model === "string"
			? overrides.model.trim()
			: "";
		const requestedReasoning = typeof overrides.reasoningEffort === "string"
			? overrides.reasoningEffort.trim()
			: "";
		const defaultReasoning = REASONING_OPTIONS.some(
			(option) => option.id === (
				isOpenCode
					? this.settings.openCodeReasoningEffort
					: this.settings.claudeReasoningEffort
			),
		)
			? (
				isOpenCode
					? this.settings.openCodeReasoningEffort
					: this.settings.claudeReasoningEffort
			)
			: isOpenCode
				? DEFAULT_SETTINGS.openCodeReasoningEffort
				: DEFAULT_SETTINGS.claudeReasoningEffort;
		const configuredModel = configuredForBackend?.model || (isOpenCode
			? this.settings.openCodeModel.trim()
			: this.settings.claudeModel.trim());
		const configSource = isOpenCode
			? this.settings.openCodeConfigSource
			: this.settings.claudeConfigSource;
		return {
			backend: backendId,
			model: requestedModel || configuredModel,
			reasoningEffort: REASONING_OPTIONS.some(
				(option) => option.id === requestedReasoning,
			)
				? requestedReasoning
				: configuredForBackend?.reasoningEffort || defaultReasoning,
			serviceTier: "default",
			modelSource: requestedModel
				? "本次覆盖"
				: configuredForBackend?.model
					? "任务设置"
				: configuredModel
					? `${getCliBackendLabel(backendId)} 默认`
					: isOpenCode
						? getOpenCodeDefaultModelLabel(configSource)
						: getClaudeDefaultModelLabel(configSource),
			reasoningSource: requestedReasoning
				? "本次覆盖"
				: configuredForBackend?.reasoningEffort
					? "任务设置"
					: `${getCliBackendLabel(backendId)} 默认`,
		};
	}

	async startTaskRun(
		action: DashboardAction,
		summary: string,
		executionConfig: ExecutionConfig | null = null,
		acquisitionSource?: AcquisitionIntakeRef,
		savedPdfSource?: SavedPdfRef,
	): Promise<TaskRun> {
		return this.withTaskRunMutation(async () => {
			if (acquisitionSource && action.id !== "paper-ingest") throw new Error("获取快照只能绑定文献入库任务");
			if (savedPdfSource && (action.id !== "paper-ingest" || acquisitionSource)) throw new Error("已保存原文只能单独绑定文献入库任务");
			// Check inside the save queue: two open intake dialogs must not both start.
			if (action.id === "paper-ingest" && this.isActionRunning(action.id)) {
				throw new Error("文献入库正在运行，请在控制台查看或停止当前任务");
			}
			const now = new Date().toISOString();
			const run: TaskRun = {
				...(acquisitionSource?{acquisitionSource:decodeIntakeRef(acquisitionSource)}:{}),
				...(savedPdfSource?{savedPdfSource:decodeSavedPdfRef(savedPdfSource)}:{}),
				id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
				actionId: action.id,
				label: action.label,
				agent: action.agent,
				summary,
				executionConfig,
				status: "running",
				startedAt: now,
				finishedAt: "",
				exitCode: null,
				output: "",
				error: "",
				...(action.id === "paper-ingest" ? { ingestProgress: executionConfig?.backend === "direct-api" || savedPdfSource || acquisitionSource
					? { steps: ["prepare"], stage: "prepare", detail: "正在准备入库请求", waiting: false } as IngestProgress
					: { steps: ["cli"], stage: "cli", detail: "正在执行，等待 CLI 阶段回报", waiting: false } as IngestProgress } : {}),
			};
			const originalRuns = [...this.taskRuns];
			const limit = this.settings.taskHistoryLimit || DEFAULT_SETTINGS.taskHistoryLimit;
			const candidates = [run, ...originalRuns];
			// Commit the new history before reclaiming any old sidecar. A failed
			// start save restores the previous history and leaves every old output.
			try {
				await this.persistTaskRunRetention(candidates, acquisitionSource||savedPdfSource?Math.max(limit,candidates.length):limit);
			} catch (error) {
				this.taskRuns = originalRuns;
				throw error;
			}
			this.notifyTaskRuns();
			return run;
		});
	}

	async setTaskHistoryLimit(value: number): Promise<void> {
		return this.withTaskRunMutation(async () => {
			const nextLimit = Math.max(5, Math.min(100, Math.round(value) || 30));
			const previousLimit = this.settings.taskHistoryLimit;
			const previousRuns = [...this.taskRuns];
			this.settings.taskHistoryLimit = nextLimit;
			try {
				await this.persistTaskRunRetention(previousRuns, nextLimit);
			} catch (error) {
				this.settings.taskHistoryLimit = previousLimit;
				this.taskRuns = previousRuns;
				throw error;
			}
		});
	}

	async finishTaskRun(
		runId: string,
		updates: TaskRunUpdate,
	): Promise<TaskRun | null> {
		return this.withTaskRunMutation(async () => {
			const index = this.taskRuns.findIndex((run) => run.id === runId);
			if (index === -1) return null;
			const existingRun = this.taskRuns[index];
			if (["done", "failed", "interrupted"].includes(existingRun.status)) {
				return existingRun;
			}
			let completedRun: TaskRun = {
				...existingRun,
				...updates,
				finishedAt: new Date().toISOString(),
				completionPending: true,
			};
			// A newly supplied inline result supersedes any older external file.
			// Restore outputPath only after the new full-output write succeeds.
			if (updates.output !== undefined) completedRun.outputPath = undefined;
			this.taskRuns[index] = completedRun;
			this.finishingTaskRunIds.add(runId);
			try {
				const terminalStatus = ["done", "failed", "interrupted"].includes(completedRun.status);
				if (terminalStatus) {
					try {
						const outputPath = await this.persistTaskRunOutput(completedRun);
						if (outputPath) completedRun = { ...completedRun, outputPath };
					} catch (error) {
						// Keep the real in-memory outcome and bounded inline snapshot if the
						// completion journal cannot be written. data.json is still attempted.
						console.warn("Could not persist Dashboard completion journal; using inline snapshot", error);
					}
				}

				// Never write through a stale array index after an awaited sidecar
				// operation. Another task may have been prepended in the meantime.
				completedRun = { ...completedRun, completionPending: undefined };
				const liveIndex = this.taskRuns.findIndex((run) => (
					run.id === completedRun.id
						&& run.startedAt === completedRun.startedAt
						&& run.finishedAt === completedRun.finishedAt
				));
				if (liveIndex !== -1) this.taskRuns[liveIndex] = completedRun;
				const beforeRetention = [...this.taskRuns];
				try {
					await this.persistTaskRunRetention(
						beforeRetention,
						completedRun.acquisitionSource||completedRun.savedPdfSource?Math.max(this.settings.taskHistoryLimit,beforeRetention.length):this.settings.taskHistoryLimit || DEFAULT_SETTINGS.taskHistoryLimit,
					);
				} catch (error) {
					// The sidecar is already durable. Restore the in-memory completion;
					// stale on-disk running state can recover from that journal next load.
					this.taskRuns = beforeRetention;
					console.warn("Could not persist completed Dashboard task history", error);
				}
				return this.taskRuns.find((run) => run.id === completedRun.id) || completedRun;
			} finally {
				this.finishingTaskRunIds.delete(runId);
				this.notifyTaskRuns();
			}
		});
	}

	getOkfExportStatus(): OkfExportStatus {
		const projectRoot = this.activeToolkitRoot();
		if (!projectRoot) return { exporterAvailable: false, latest: null, error: "" };
		const exporter = path.join(projectRoot, "tool-library", "scripts", "export_okf.py");
		const latestPath = path.join(projectRoot, "tool-library", "output", "okf", "latest.json");
		let latest = null;
		let error = "";
		if (fs.existsSync(latestPath)) {
			try {
				latest = JSON.parse(fs.readFileSync(latestPath, "utf8"));
			} catch (readError) {
				error = readError instanceof Error ? readError.message : String(readError);
			}
		}
		return {
			exporterAvailable: fs.existsSync(exporter),
			latest,
			error,
		};
	}

	getLintStatus(): LintStatus {
		if (this.latestLintReport) {
			return { latest: this.latestLintReport, error: "" };
		}
		const projectRoot = this.activeToolkitRoot();
		if (!projectRoot) return { latest: null, error: "" };
		const latestPath = path.join(projectRoot, "tool-library", "output", "lint", "latest.json");
		let latest = null;
		let error = "";
		if (fs.existsSync(latestPath)) {
			try {
				latest = JSON.parse(fs.readFileSync(latestPath, "utf8"));
			} catch (readError) {
				error = readError instanceof Error ? readError.message : String(readError);
			}
		}
		return { latest, error };
	}

	normalizeLintReport(value: unknown): LintReport | null {
		if (!value || typeof value !== "object") return null;
		const source = value as Record<string, unknown>;
		const generatedAt = String(source.generated_at || "").trim();
		if (!generatedAt || Number.isNaN(new Date(generatedAt).getTime())) return null;
		const summarySource = source.summary && typeof source.summary === "object"
			? source.summary as Record<string, unknown>
			: {};
		const numberValue = (key: string): number | undefined => {
			const parsed = Number(summarySource[key]);
			return Number.isFinite(parsed) ? parsed : undefined;
		};
		return {
			...source,
			generated_at: generatedAt,
			summary: {
				score: numberValue("score"),
				errors: numberValue("errors"),
				warnings: numberValue("warnings"),
				info: numberValue("info"),
			},
			findings: Array.isArray(source.findings)
				? source.findings.filter((finding) => finding && typeof finding === "object") as LintReport["findings"]
				: [],
		} as LintReport;
	}

	checkRuntime(
		action: DashboardAction | null = null,
		backendId: CliBackendId = "codex-cli",
	): { ready: boolean; message: string } {
		if (action?.id === "vault-lint") {
			return {
				ready: true,
				message: "内置知识库体检可用；不需要 Research Vault Toolkit、Python 或 Agent CLI。",
			};
		}
		const projectRoot = this.activeToolkitRoot();
		const withinRoot = (...segments: string[]): string => (
			projectRoot ? path.join(projectRoot, ...segments) : ""
		);
		const runner = withinRoot("tool-library", "scripts", "run_vault_action.py");
		const exporter = withinRoot("tool-library", "scripts", "export_okf.py");
		const lintScript = withinRoot("tool-library", "scripts", "lint_vault.py");
		const checks: Array<[string, boolean]> = [
			["工具包项目目录", Boolean(projectRoot) && fs.existsSync(projectRoot)],
			["AGENTS.md", Boolean(projectRoot) && fs.existsSync(withinRoot("AGENTS.md"))],
			["Dashboard runner", Boolean(runner) && fs.existsSync(runner)],
			["Python", Boolean(this.settings.pythonExecutable) && fs.existsSync(this.settings.pythonExecutable)],
		];
		if (!action) {
			checks.push(["MinerU CLI", Boolean(this.settings.mineruExecutable) && fs.existsSync(this.settings.mineruExecutable)]);
		}
		if (!action || action.id === "okf-export") {
			checks.push(["OKF exporter", fs.existsSync(exporter)]);
		}
		if (
			!action
			|| ["vault-lint", "vault-lint-fix"].includes(action.id)
			|| (
				backendId !== "codex-cli"
				&& action.writes
				&& ["code-analysis", "synthesis"].includes(action.id)
			)
		) {
			checks.push(["Vault lint", fs.existsSync(lintScript)]);
		}
		if (!action || !["vault-lint", "okf-export"].includes(action.id)) {
			const executable = backendId === "claude-code"
				? this.settings.claudeExecutable
				: backendId === "opencode"
					? this.settings.openCodeExecutable
					: this.settings.codexExecutable;
			checks.push([getCliBackendLabel(backendId), fs.existsSync(executable)]);
		}
		const missing = checks.filter(([, ready]) => !ready).map(([label]) => label);
		const feature = action ? `“${action.label}”` : "可选 Research Vault Toolkit 工作流";
		return {
			ready: missing.length === 0,
			message: missing.length === 0
				? `${feature}运行环境检查通过。内置阅读器、批注和知识库体检始终独立可用。`
				: `${feature}尚未就绪：${missing.join("、")}。请在“设置 → Research Agent Reader → 运行环境”配置可选工具包；内置阅读器、批注和知识库体检不受影响。`,
		};
	}

	async runDirectVaultQuery(
		runId: string,
		providerId: string,
		question: string,
		priorMessages: QueryMessage[],
		mode: QueryRetrievalMode = "vault",
		hooks: DashboardProcessHooks = {},
		attachments: VaultImageAttachment[] = [],
	): Promise<DashboardProcessResult> {
		return this.directQueryService.run(
			runId,
			providerId,
			question,
			priorMessages,
			mode,
			hooks,
			attachments,
		);
	}

	buildDirectRetrievalResult(
		text: string,
		evidence: VaultEvidencePacket[],
		trace: RetrievalTrace,
		profile: ProviderProfile,
	): UnknownRecord {
		return this.directQueryService.buildRetrievalResult(
			text,
			evidence,
			trace,
			profile,
		);
	}

	async generateDirectQueryKeywords(
		provider: LLMProvider,
		profile: ProviderProfile,
		question: string,
	): Promise<string[]> {
		return this.directQueryService.generateKeywords(provider, profile, question);
	}

	async runVaultRetrievalPreflight(
		runId: string,
		question: string,
		expandedTerms: string[] = [],
		signal?: AbortSignal,
	): Promise<Record<string, unknown>> {
		if (this.settings.knowledgeRetrievalMode !== "lexical") return knowledgeTrace(await this.searchKnowledge([question, ...expandedTerms].join(" "), { identityQuery: question, signal }));
		const toolkit = this.resolveToolkitRetrieval();
		if (toolkit.available) {
			try {
				return await this.directQueryService.runRetrievalPreflight(runId, question, expandedTerms);
			} catch (error) {
				const trace = await this.getLexicalRetriever().retrieve(question, expandedTerms);
				trace.retriever_fallback = {
					used: true,
					from: "toolkit",
					to: "in-plugin-lexical",
					reason: `工具链检索失败，已改用内置词法检索：${error instanceof Error ? error.message : String(error)}`,
				};
				return trace;
			}
		}
		const trace = await this.getLexicalRetriever().retrieve(question, expandedTerms);
		if (toolkit.configured) {
			trace.retriever = {
				selected: "in-plugin-lexical",
				reason: `工具链检索不可用：${toolkit.reason}`,
			};
		}
		return trace;
	}

	private resolveToolkitRetrieval(): { available: boolean; configured: boolean; reason: string } {
		const toolkitRoot = this.activeToolkitRoot();
		if (!toolkitRoot) return { available: false, configured: Boolean(this.settings.toolkitRoot), reason: "当前库使用内置检索" };
		const script = path.join(toolkitRoot, "tool-library", "scripts", "retrieve_vault.py");
		if (!fs.existsSync(script)) {
			return { available: false, configured: true, reason: `检索脚本不存在：${script}` };
		}
		const python = String(this.settings.pythonExecutable || "").trim();
		if (!python || !fs.existsSync(python)) {
			return { available: false, configured: true, reason: "Python 不可用" };
		}
		return { available: true, configured: true, reason: "" };
	}

	/** The optional toolkit reads its own knowledge-base directory. Only use it for the vault that owns it. */
	private activeToolkitRoot(): string {
		const root = String(this.settings.toolkitRoot || "").trim(), vault = this.getActiveVaultRoot();
		if (!root || !vault || !path.isAbsolute(root)) return "";
		return path.relative(root, vault) === "" || path.relative(path.join(root, "knowledge-base"), vault) === "" ? root : "";
	}

	private getLexicalRetriever(): LexicalVaultRetriever {
		if (!this.lexicalRetriever) this.lexicalRetriever = new LexicalVaultRetriever(this.app);
		return this.lexicalRetriever;
	}
	getKnowledgeService(): KnowledgeRetrievalService {
		if (!this.knowledgeService) {
			const adapter = this.app.vault.adapter; if (!(adapter instanceof FileSystemAdapter)) throw new Error("向量检索需要桌面文件系统");
			this.knowledgeModels = new BgeModels(() => String(this.app.secretStorage?.getSecret(this.settings.knowledgeSecretId) || "").trim());
			this.knowledgeService = new KnowledgeRetrievalService((signal, options) => readKnowledgeDocuments(this.app, signal, options), new FileVectorStorage(this.readingPluginDirectory()), this.knowledgeModels, () => this.settings.knowledgeRetrievalMode);
		}
		return this.knowledgeService;
	}
	searchKnowledge(query: string, options: SearchOptions = {}) { return this.getKnowledgeService().search(query, options); }
	private readingPluginDirectory(): string {
		const adapter = this.app.vault.adapter; if (!(adapter instanceof FileSystemAdapter)) throw new Error("知识整理需要桌面文件系统");
		const location = this.manifest.dir || path.join(this.app.vault.configDir, "plugins", this.manifest.id);
		return path.join(adapter.getBasePath(), location);
	}
	subscribeClipperChanges(listener: () => boolean): () => void {
		return subscribeLibraryChanges(this.app.vault, listener);
	}
	async openClippedPaper(key: string, layout?: ClipLayout): Promise<ClipperReaderView> {
		const existing = this.app.workspace.getLeavesOfType(CLIPPER_READER).find(leaf => leaf.view instanceof ClipperReaderView && leaf.view.key === key);
		const leaf = existing || this.app.workspace.getLeaf("tab");
		if (!existing) await leaf.setViewState({type: CLIPPER_READER, active: true, state: { key, layout }});
		await this.app.workspace.revealLeaf(leaf);
		this.app.workspace.setActiveLeaf(leaf, { focus: true });
		if (!(leaf.view instanceof ClipperReaderView)) throw new Error("阅读器未就绪");
		if (existing && layout) await leaf.view.showLayout(layout);
		return leaf.view;
	}
	private async openPaperBody(source: string): Promise<boolean> {
		if (isClipperPath(source)) {
			const paper = await clipperDirectory(this.app)?.paper(source.split("/")[1]);
			if (!paper?.bilingual) return false;
			await this.openClippedPaper(paper.key, "bilingual"); return true;
		}
		const doc = await readStandaloneBilingual(this.app,source) || (source.endsWith("/paper.md") ? await readStandaloneBilingual(this.app,source.replace(/paper\.md$/,"paper.zh-CN.md")) : undefined);
		if (!doc) return false;
		await this.openManualSplit({mode:"bilingual",left:doc.files.en.path,right:doc.files["zh-CN"].path,entry:doc.files["zh-CN"].path,
			linked:this.settings.mineruReaderBilingualLinked,ratio:this.settings.mineruReaderBilingualSplitRatio,markdownProgress:0,pdfPage:1,pdfProgress:0});
		return true;
	}
	async startClippedReading(path: string, expectedKey?: string): Promise<void> {
		if (await this.openPaperBody(path)) {
			for (const [pane, ready] of this.inlineReaders) {
				if (pane.reader.options.outlineLeaf !== this.app.workspace.activeLeaf || pane.doc.files.en.path !== path) continue;
				await ready;
				await pane.openGuide(expectedKey);
				return;
			}
		}
		const workspace = this.getReadingWorkspace();
		const recipient = () => {
			const profileId = this.paperProfileId();
			return readingRecipient(this.getVerifiedProviderProfiles().find(p => p.id === profileId));
		};
		const model = recipient();
		if (expectedKey !== undefined && (model?.key ?? "") !== expectedKey) throw new Error("带读模型已变化，请确认后再开始");
		const { id, created } = await workspace.open("article", path, model?.id ?? "", "");
		await this.activateReadingWorkspace({ sessionId: id });
		if (!created || !model) return;
		if (model.key !== recipient()?.key) throw new Error("带读模型已变化，请确认后再开始");
		await workspace.advance(id);
	}
	async inspectPaperLibrary(signal?: AbortSignal, verifyPath?: string) {
		const result = await readPaperLibrary(new FileSourceStorage(this.getActiveVaultRoot()), new FileSourceStorage(this.readingPluginDirectory()), {
			clipper: clipperDirectory(this.app),
			paperDirectory: this.settings.libraryDirectories?.papers,
			noteDirectory: this.settings.libraryDirectories?.notes,
			articleAnnotationPaths: this.app.vault.getMarkdownFiles().map(file => file.path).filter(isArticleAnnotationPath),
			vaultRoot: this.getActiveVaultRoot(), parseYaml, signal,
			...(verifyPath && /\.pdf$/i.test(verifyPath) ? { verifyPdfPath: verifyPath }
				: verifyPath !== undefined ? { verifyMineruPath: verifyPath, verifyMineru: libraryMineruVerifier(this.app, signal) } : {}),
		});
		signal?.throwIfAborted();
		try {
			result.codeLinks = libraryCodeLinks(result.papers, this.app.vault.getMarkdownFiles().map(file => ({ path: file.path, codeExport: this.app.metadataCache.getFileCache(file)?.frontmatter?.reading_source_kind === "code" })), this.app.metadataCache.resolvedLinks);
		} catch (error) { result.codeLinks = { byPaper: {}, issues: ["代码关联读取失败：" + String(error)] }; }
		return result;
	}
	async openLibraryCodeLink(paperKey: string, link: LibraryCodeLink, signal: AbortSignal): Promise<void> {
		signal.throwIfAborted(); const fresh = await this.inspectPaperLibrary(signal); signal.throwIfAborted();
		if (!codeLinkStillPresent(link, fresh.codeLinks?.byPaper[paperKey] || [])) throw new Error("代码关联已变化或无法读取，请刷新后重新选择");
		const file = this.app.vault.getAbstractFileByPath(link.path);
		if (!(file instanceof TFile)) throw new Error("代码笔记已缺失，请刷新文献库");
		signal.throwIfAborted(); await this.app.workspace.getLeaf("tab").openFile(file);
	}
	private metadataIntake?: MetadataIntakeService;
	private localPdfIntake?: LocalPdfIntakeService;
	getLocalPdfIntake(): LocalPdfIntakeService {
		if (this.acquisitionClosing) throw new Error("插件已关闭");
		const directory = this.readingPluginDirectory();
		return this.localPdfIntake ||= new LocalPdfIntakeService({
			deviceId: createHash("sha256").update(hostname() + "\n" + path.resolve(directory).toLowerCase()).digest("hex"),
			resolver: new IdentityResolver(new HttpsSourceTransport()), catalog: this.getSourceCatalog(),
			journal: new FileSourceStorage(directory), index: sourceIndexIO(this.app, this.getActiveVaultRoot()),
			render: (source, page, signal) => renderAuthorizedPdfIdentityPage({ path: source.path, directory: path.dirname(source.path), originalFileName: path.basename(source.path), size: source.snapshot.artifact.byteLength, sha256: source.snapshot.artifact.sha256, retainFiles: true }, page, { signal, bytes: source.bytes }),
			link: async (_id, key) => { const adapter = this.app.vault.adapter as typeof this.app.vault.adapter & { reconcileInternalFile?(path: string): void | Promise<void> }; await adapter.reconcileInternalFile?.(`papers/${key}/source.pdf`); },
		});
	}
	openLocalPdfIntake(): void {
		try {
			this.showLocalPdfIntake();
		} catch (error) { new Notice(String(error)); }
	}
	private registerPaperIntakeCommands(): void {
		this.addCommand({ id: "add-paper", name: "添加文献", callback: () => this.openPaperIntake() });
		this.addCommand({ id: "add-paper-metadata", name: "仅添加文献信息（快捷入口）", callback: () => this.openMetadataIntake() });
		this.addCommand({ id: "add-local-pdf", name: "添加本地 PDF（快捷入口）", callback: () => this.openLocalPdfIntake() });
		this.addCommand({ id: "open-fulltext-acquisition", name: "按标识获取论文全文（快捷入口）", callback: () => this.openFulltextAcquisition() });
		if (typeof RAR_DEVELOPMENT !== "undefined" && RAR_DEVELOPMENT) {
			this.addCommand({ id: "demo-fulltext-acquisition", name: "全文获取流程演示（开发）", callback: () => this.openFulltextAcquisition("demo") });
		}
	}
	private showLocalPdfIntake(paper?: PaperIntakeContext, historyId?: string, initialPath?: string): void {
		const modal = new LocalPdfIntakeModal(this.app, this.getLocalPdfIntake(), this.getActiveVaultRoot(), id => this.activatePaperLibrary(id), undefined, paper, historyId, initialPath);
		if (!this.trackAcquisitionDialog(modal)) throw new Error("插件已关闭"); modal.open();
	}
	openPaperIntake(initial?: { title: string; reference: string }): void {
		try {
			const modal = new MetadataIntakeModal(this.app, this.getMetadataIntake(), id => this.activatePaperLibrary(id), {
				local: (context, initialPath) => this.showLocalPdfIntake(context, undefined, initialPath), fulltext: context => this.showFulltextAcquisition("production", undefined, context.identity),
				source: (source, signal) => this.openIntakeSource(source, signal),
			}, initial);
			if (this.trackAcquisitionDialog(modal)) modal.open();
		} catch (error) { new Notice(String(error)); }
	}
	async queryManualPaper(item: LibraryObjectSummary, signal: AbortSignal): Promise<void> {
		const initial = await this.getMetadataIntake().manualReference(item, signal); signal.throwIfAborted();
		this.openPaperIntake(initial);
	}
	async continuePaperIntake(paper: LibraryPaper, kind: "local" | "fulltext", signal: AbortSignal): Promise<void> {
		const expected = structuredClone(paper); signal.throwIfAborted();
		const fresh = await this.inspectPaperLibrary(signal); signal.throwIfAborted();
		const context = await this.getMetadataIntake().savedContext(savedPaperContext(expected, fresh), signal);
		signal.throwIfAborted();
		if (kind === "local") this.showLocalPdfIntake(context);
		else if (kind === "fulltext") this.showFulltextAcquisition("production", undefined, context.identity);
		else throw new Error("不支持的文献处理入口");
	}
	async readSavedPdf(ref: SavedPdfRef, signal: AbortSignal) {
		if (this.acquisitionClosing) throw new Error("插件已关闭");
		const source = await loadSavedPdf(this.getSourceCatalog(), this.getActiveVaultRoot(), ref, signal);
		if (this.acquisitionClosing) throw new Error("插件已关闭"); return source;
	}
	async validateSavedPdfIntake(options: PaperIngestFlowOptions, signal = new AbortController().signal): Promise<void> {
		if (!options.savedPdfSource) return;
		if (options.identityMode !== "source-v2" || options.acquisitionSource) throw new Error("所选 PDF 的处理凭据不一致");
		const source = await this.readSavedPdf(options.savedPdfSource, signal);
		if (path.resolve(options.sourcePdfPath) !== path.resolve(source.path)) throw new Error("处理路径与所选 PDF 原文包不一致");
	}
	async processLibrarySource(item: LibraryObjectSummary, signal: AbortSignal): Promise<void> {
		const expected = structuredClone(item); signal.throwIfAborted();
		const fresh = await this.inspectPaperLibrary(signal, expected.source?.format === "pdf" ? expected.source.path : undefined);
		libraryNavigation(expected, fresh); signal.throwIfAborted();
		const source = expected.source;
		if (!source?.packageKey || !source.manifestDigest) throw new Error("此原文没有可处理的来源凭据");
		const loaded = await loadSourcePackage(this.getSourceCatalog().storage, source.packageKey); signal.throwIfAborted();
		if (loaded.manifest.digest !== source.manifestDigest || loaded.manifest.paperId !== expected.paperId) throw new Error("所选原文清单或文献归属已变化，请刷新后重选");
		if (loaded.manifest.packageKind === "jats-source") { await openJatsWiki(this, source.packageKey, undefined, signal, source.manifestDigest); return; }
		const m = loaded.manifest;
		await openSavedPdfIntake(this, { packageKey: m.packageKey, manifestDigest: m.digest, paperId: m.paperId, sha256: m.files[0].sha256, byteLength: m.files[0].byteLength }, undefined, signal);
	}
	private async openIntakeSource(source: MetadataSource, signal: AbortSignal): Promise<void> {
		signal.throwIfAborted(); const scan = await this.inspectPaperLibrary(signal, /\.pdf$/i.test(source.path) ? source.path : undefined);
		const item = scan.papers.find(p => p.paperId === source.paperId)?.objects.find(o => o.kind === "source" && o.source?.path === source.path);
		if (!item) throw new Error("原文关联已变化，请重新查询");
		const loaded = await loadSourcePackage(this.getSourceCatalog().storage, source.packageKey); signal.throwIfAborted();
		if (loaded.manifest.digest !== source.manifestDigest || loaded.manifest.paperId !== source.paperId) throw new Error("原文版本已变化，请重新查询");
		await this.openLibraryObject(item, false, signal);
	}
	getMetadataIntake(): MetadataIntakeService {
		if (this.acquisitionClosing) throw new Error("插件已关闭");
		return this.metadataIntake ||= new MetadataIntakeService(new IdentityResolver(new HttpsSourceTransport()), this.getSourceCatalog(), new JournalPaperRecordStore(new FileSourceStorage(this.readingPluginDirectory())));
	}
	openMetadataIntake(): void {
		try {
			const modal = new MetadataIntakeModal(this.app, this.getMetadataIntake(), id => this.activatePaperLibrary(id));
			if (this.trackAcquisitionDialog(modal)) modal.open();
		} catch (error) { new Notice(String(error)); }
	}
	private async revealLibraryPage(leaf: WorkspaceLeaf): Promise<void> {
		const workspace = this.app.workspace;
		await workspace.revealLeaf(leaf);
		const dock = workspace.rightSplit;
		if (!dock.collapsed && leaf.getRoot() === workspace.rootSplit && leaf.view.containerEl.getBoundingClientRect().width < 360
			&& workspace.getLeavesOfType(VIEW_TYPE).some(item => item.getRoot() === dock)) dock.collapse();
	}
	activatePaperLibrary(paperId?: string, object?: import("./library/types").LibraryObjectRef, signal?: AbortSignal): Promise<void> {
		const operation = this.libraryOpenings.then(async () => {
			signal?.throwIfAborted();
			const existing = this.app.workspace.getLeavesOfType(PAPER_LIBRARY_VIEW_TYPE)[0];
			if (existing) await existing.loadIfDeferred();
			const leaf = existing || this.app.workspace.getLeaf("tab");
			if (!existing) await leaf.setViewState({ type: PAPER_LIBRARY_VIEW_TYPE, active: true });
			await this.revealLibraryPage(leaf);
			signal?.throwIfAborted();
			if (object && leaf.view instanceof PaperLibraryView) await leaf.view.revealObject(object, signal);
			if (paperId && leaf.view instanceof PaperLibraryView) await leaf.view.revealPaper(paperId);
		}); this.libraryOpenings = operation.catch(() => undefined); return operation;
	}
	activateLearningSpace(entry: LearningEntry = { kind: "document" }): Promise<void> {
		if (entry.kind === "topic") return this.activateTopicLearning(entry);
		const target = documentLearningEntry(entry) || {};
		if (target.domain === "code") return this.activateReadingWorkspace(target);
		return (async () => {
			const ws = this.getReadingWorkspace(); await ws.ready();
			let saved = target.sessionId ? ws.repository.get(target.sessionId) : undefined;
			if (!target.sessionId && !target.source) {
				await clipperDirectory(this.app)?.ensureIndex();
				saved = latestReading([...ws.repository.sessions.values()].filter(session => hasCurrentReadingFile(this.app, session.source.path)), "paper");
			}
			if (saved && !target.source) {
				const node = readingResumeNode(saved);
				if (node) return this.openLearningRecord(saved.id, node.id);
				if (target.sessionId) return this.activateReadingWorkspace(target);
			}
			const source = target.source || saved?.source;
			if (source?.kind === "article" && await this.openPaperBody(source.path)) return;
			if (!source) {
				const recent = Object.entries(this.settings.clipperProgress).sort((a,b)=>b[1].date.localeCompare(a[1].date))
					.find(([key]) => hasCurrentReadingFile(this.app, "@paper-clipper/" + key + "/paper.md"));
				if (recent && await this.openPaperBody("@paper-clipper/"+recent[0]+"/paper.md")) return;
				const last = this.app.workspace.getLastOpenFiles().find(p=>/(^|\/)paper(?:\.zh-CN)?\.md$/.test(p));
				if (last && await this.openPaperBody(last)) return;
				await this.activatePaperLibrary(); return;
			}
			await this.activateReadingWorkspace(target);
		})();
	}
	private activateTopicLearning(entry: TopicLearningEntry, confirmedRevision?: string): Promise<void> {
		const operation = this.topicOpenings.then(async () => {
			const existing = this.app.workspace.getLeavesOfType(TOPIC_LEARNING_VIEW_TYPE)[0];
			if (existing) await existing.loadIfDeferred();
			const leaf = existing || this.app.workspace.getLeaf("tab");
			// Let applyEntry load the requested screen. Direct map links do not need the home catalog.
			const newHome = !existing && !entry.sessionId && entry.route === undefined && (!entry.screen || entry.screen === "home");
			const directMap = entry.screen === "map" && !!entry.sessionId;
			if (!existing) await leaf.setViewState({ type: TOPIC_LEARNING_VIEW_TYPE, state: { screen: "home", deferHistory: newHome || directMap }, active: true });
			await this.revealLibraryPage(leaf);
			if (!(leaf.view instanceof TopicLearningView)) throw new Error("主题学习页面无法打开");
			await leaf.view.applyEntry(newHome ? { ...entry, screen: "home" } : entry, confirmedRevision);
		});
		this.topicOpenings = operation.catch(() => undefined);
		return operation;
	}
	private async topicSourceContext(source: string): Promise<Pick<TopicLearningEntry, "contextTitle" | "origin" | "materials">> {
		const original = source.replace(/\/paper\.zh-CN\.md$/, "/paper.md");
		const paper = (await this.inspectPaperLibrary()).papers.find(p => p.association !== "conflict" && p.objects.some(o =>
			o.source?.path === original || o.source?.path === source || o.kind === "note" && o.id === source));
		const ref = paper && paperRefs(paper)[0];
		if (paper && ref) return { contextTitle: paper.title, origin: source, materials: { mode: "selected", papers: [ref] } };
		const file = parseTopicFileRef("file:" + source) && !isAnnotationFile(this.app, source) ? this.app.vault.getFileByPath(source) : null;
		if (!(file instanceof TFile)) throw new Error("找不到可用于学习的 Markdown 或 PDF 原文");
		return { contextTitle: file.basename, origin: file.path, materials: { mode: "selected", papers: ["file:" + file.path] } };
	}
	async startTopicFromSource(source: string): Promise<void> {
		await this.activateLearningSpace({ kind: "topic", ...await this.topicSourceContext(source) });
	}
	private async startTopicFromPassage(source: string, selection: TopicPassage): Promise<void> {
		const origin = normalizePath(source), context = await this.topicSourceContext(origin);
		const passage = { ...selection, source: origin };
		if (!passage.digest) {
			if (passage.page !== undefined) passage.digest = readingHash(await readPdfBytes(this.app, origin));
			else {
				const file = this.app.vault.getFileByPath(origin);
				const raw = file ? await this.app.vault.read(file) : isClipperPath(origin) ? await clipperDirectory(this.app)?.text(origin) : undefined;
				if (raw !== undefined) {
				const anchor = Number(passage.at), match = raw.indexOf(passage.quote);
				const at = Number.isSafeInteger(anchor) && anchor >= 0 && raw.startsWith(passage.quote, anchor) ? anchor
					: match >= 0 && raw.lastIndexOf(passage.quote) === match ? match : undefined;
				passage.at = at === undefined ? undefined : String(at);
				passage.digest = readingHash(raw);
				}
			}
		}
		await this.activateLearningSpace({ kind: "topic", ...context, passage });
	}
	async startLibraryTopic(papers: LibraryPaper[], signal: AbortSignal): Promise<void> {
		signal.throwIfAborted();
		const refs = papers.flatMap(p => paperRefs(p).slice(0,1));
		const paper = papers.length === 1 ? papers[0] : undefined;
		await this.activateLearningSpace({ kind: "topic", contextTitle: paper?.title ?? `已选 ${papers.length} 篇文献`, origin: paper && paperReadingFiles(paper)[0]?.path, materials: { mode: "selected", papers: refs } });
	}
	private async topicLibrary(scope: TopicMaterials, signal: AbortSignal) {
		signal.throwIfAborted();
		const paths = scope.papers.map(parseTopicFileRef);
		if (scope.mode !== "selected" || paths.some(path => !path)) {
			const result = await this.inspectPaperLibrary(signal);
			return topicPdfSources(result, scope, () => new FileSourceStorage(this.getActiveVaultRoot()), signal);
		}
		// The file resolver handles note folders, frontmatter, translations and learning records.
		// Only managed source roots can add a package check or override that classification.
		const paperDirectory = this.settings.libraryDirectories?.papers ?? "papers";
		const roots = ["papers/", "Clippings/", paperDirectory + "/"];
		const sourcePaths = paths.filter((path): path is string => !!path && roots.some(root => path.startsWith(root)));
		if (!sourcePaths.length) return { papers: [], stats: { filesRead: 0 } };
		const vaultRoot = this.getActiveVaultRoot();
		return readPaperLibrary(new FileSourceStorage(vaultRoot), new FileSourceStorage(this.readingPluginDirectory()), {
			vaultRoot, paperDirectory, sourcePaths, parseYaml, signal,
		});
	}
	async previewTopicPapers(materials: TopicMaterials, signal: AbortSignal) {
		const { papers } = await this.topicLibrary(materials, signal);
		return previewPlanPapers(this.app, papers, materials, signal);
	}
	async topicPaperChoices() {
		const { papers } = await this.inspectPaperLibrary();
		const choices = papers.filter(p => paperRefs(p).length).map(p => ({ id: paperRefs(p)[0], title: p.title }));
		const known = new Set<string>();
		for (const paper of papers) for (const item of paper.objects) {
			if (item.source) {
				known.add(item.source.path);
				if (item.source.bilingual) known.add(item.source.path.replace(/paper\.md$/, "paper.zh-CN.md"));
			} else if (item.kind === "note") known.add(item.id);
		}
		for (const { path } of this.app.vault.getFiles()) {
			if (known.has(path) || !parseTopicFileRef("file:" + path) || isAnnotationFile(this.app, path)) continue;
			choices.push({ id: "file:" + path, title: "当前库内文件 · " + path });
		}
		return choices;
	}
	getTopicLayout() { return this.settings.topicAnswerLayout === "inline" ? "inline" as const : "side" as const; }
	async setTopicLayout(mode: "side" | "inline") { this.settings.topicAnswerLayout = mode; await this.saveSettings(); }
	getTopicDefaultProfileId(): string { return this.settings.topicDefaultProfileId ?? ""; }
	async setTopicDefaultProfileId(id: string): Promise<void> {
		const previous = this.settings.topicDefaultProfileId;
		this.settings.topicDefaultProfileId = normalizeTopicDefaultProfileId(id);
		try { await this.saveSettings(); }
		catch (error) {
			if (this.settings.topicDefaultProfileId === id) this.settings.topicDefaultProfileId = previous;
			throw error;
		}
	}
	getTopicReasoningEffort(): string { return normalizeTopicReasoningEffort(this.settings.topicReasoningEffort); }
	async setTopicReasoningEffort(effort: string): Promise<void> {
		this.settings.topicReasoningEffort = normalizeTopicReasoningEffort(effort);
		await this.saveSettings();
	}
	async topicFigureChoices(materials: TopicMaterials): Promise<{ path: string; label: string }[]> {
		const prefixes = new Set<string>(), sources = new Set<string>(), referenced = new Set<string>();
		if (materials.mode === "free") return [];
		if (materials.mode === "selected") {
			const refs = new Set(materials.papers);
			if (materials.papers.some(id => !id.startsWith("file:"))) {
				const { papers } = await this.inspectPaperLibrary();
				for (const p of papers) {
					if (!paperRefs(p).some(id => refs.has(id))) continue;
					for (const o of p.objects) {
						if (o.source?.path) sources.add(o.source.path);
						else if (o.kind === "note") sources.add(o.id);
					}
				}
			}
			for (const id of refs) {
				const file = parseTopicFileRef(id);
				if (file) sources.add(file);
			}
			for (const path of sources) {
				if (path.includes("/")) prefixes.add(path.slice(0, path.lastIndexOf("/") + 1));
				const file = this.app.vault.getFileByPath(path);
				if (!file || !/\.md$/i.test(path)) continue;
				const cache = this.app.metadataCache?.getFileCache(file);
				for (const item of [...(cache?.embeds || []), ...(cache?.links || [])]) {
					const dest = this.app.metadataCache.getFirstLinkpathDest(item.link, path);
					if (dest) referenced.add(dest.path);
				}
			}
		}
		const directories = [...prefixes];
		return this.app.vault.getFiles().filter(f => /\.(?:png|jpe?g|webp)$/i.test(f.path) && !f.path.split("/").some(seg => seg.startsWith("."))
			&& (materials.mode === "vault" || referenced.has(f.path) || directories.some(dir => f.path.startsWith(dir))))
			.sort((a,b) => Number(referenced.has(b.path)) - Number(referenced.has(a.path)) || a.path.localeCompare(b.path))
			.map(f => ({ path: f.path, label: (referenced.has(f.path) ? "正文引用 · " : "") + f.path }));
	}
	async readTopicFigure(vaultPath: string): Promise<{ label: string; dataUrl: string }> {
		const file = this.app.vault.getFileByPath(vaultPath);
		const match = file && /\.(png|jpe?g|webp)$/i.exec(file.path);
		if (!file || !match) throw new Error("未找到有效图像文件（支持 PNG / JPG / WEBP）");
		const bytes = await this.app.vault.readBinary(file);
		if (bytes.byteLength > 5 * 1024 * 1024) throw new Error("图像大小超过 5 MB 上限");
		const mime = match[1].toLowerCase() === "jpg" ? "jpeg" : match[1].toLowerCase();
		return { label: file.name, dataUrl: `data:image/${mime};base64,${Buffer.from(bytes).toString("base64")}` };
	}
	openExternalTopicUrl(url: string): void {
		if (!/^https?:\/\//i.test(url)) return;
		window.open(url, "_blank", "noopener,noreferrer");
	}
	async openTopicCitation(c: TopicCitation): Promise<void> {
		if (c.kind === "仅书目") { await this.activatePaperLibrary(c.source); return; }
		const temporary = c.source.startsWith("file:");
		const source = temporary ? parseTopicFileRef(c.source) : c.source;
		if (!source) throw new Error("引用路径无效");
		if (temporary || !isAnnotationFile(this.app, source)) {
			await this.openFinderCitation({ source, at: String(c.at), digest: c.digest, ...(c.page === undefined ? {} : { page: String(c.page) }) });
			return;
		}
		if (isClipperPath(source) && isArticleAnnotationPath(source)) {
			const raw = await readAnnotationDocument(this.app, source);
			if (raw === null || readingHash(raw) !== c.digest) throw new Error("引用来源已变化，请重新检索");
			const id = /^<!-- agent-dashboard:annotation-start ([\w-]+) -->/.exec(raw.slice(c.at))?.[1];
			const record = id && await this.annotationService?.loadAnnotation(source, id);
			if (!record) throw new Error("批注位置已变化，请重新检索");
			if (c.kind === "个人批注") await openAnnotationDocument(this.app, source, record.id, true);
			else { const view = await this.openClippedPaper(record.sourcePath.split("/")[1]); await view.reveal(record); }
			return;
		}
		const file = this.app.vault.getFileByPath(source);
		if (!file || file.extension.toLowerCase() !== "md" || /[\\:]/.test(source) || source.split("/").some(seg => !seg || seg.startsWith("."))) throw new Error("来源已移动或缺失");
		const raw = await this.app.vault.read(file);
		if (readingHash(raw) !== c.digest) throw new Error("引用来源已变化，请重新检索");
		if (c.kind === "原句摘录") {
			const id = /^<!-- agent-dashboard:annotation-start ([\w-]+) -->/.exec(raw.slice(c.at))?.[1];
			if (id) {
				const library = new ExcerptLibraryService(this.app, (f,mode) => this.openSourceMarkdownFile(f,mode), (record,signal) => this.openBilingualRecord(record,signal));
				await library.openSource({ id, annotationPath: source }); return;
			}
		}
		await this.app.workspace.getLeaf("tab").openFile(file,{eState:{line:raw.slice(0,c.at).split("\n").length-1}});
	}
	getTopicLearning(): TopicLearningService { return this.topicLearning ||= new TopicLearningService(new TopicSessionStore(new FileSourceStorage(this.readingPluginDirectory()))); }
	getTopicStudy(): TopicStudyService {
		return this.topicStudy ||= new TopicStudyService(new TopicStudyStore(new FileSourceStorage(this.readingPluginDirectory())), this.getTopicLearning(),
			async (scope, _question, signal, query, report) => {
				const { papers, stats } = await this.topicLibrary(scope, signal);
				const mode = this.settings.knowledgeRetrievalMode;
				const search = mode === "hybrid" || mode === "rerank" ? this.searchKnowledge.bind(this) : undefined;
				return searchTopicMaterials(this.app, papers, scope, query, signal, search, (coverage, scan) => {
					if (stats?.filesRead) {
						scan.libraryReads = stats.filesRead;
						scan.files += stats.filesRead;
					}
					report?.(coverage, scan);
				});
			});
	}
	getTopicExports(): TopicStudyExports { return new TopicStudyExports(this.getTopicStudy(), new FileSourceStorage(this.getActiveVaultRoot()), () => noteDirectory(this.app)); }
	async openTopicExport(exportPath: string): Promise<void> {
		if (!isTopicSessionExport(exportPath, noteDirectory(this.app))) throw new Error("主题学习导出路径无效");
		const adapter = this.app.vault.adapter as typeof this.app.vault.adapter & { reconcileInternalFile?(path: string): void | Promise<void> };
		await adapter.reconcileInternalFile?.(exportPath); await this.app.workspace.openLinkText(exportPath, "", true);
	}
	activateTopicStudy(topicId: string, confirmedRevision?: string, passage?: TopicPassage): Promise<void> {
		return this.activateTopicLearning({ kind: "topic", screen: "map", sessionId: topicId, route: confirmedRevision ? undefined : "", passage }, confirmedRevision);
	}
	getTopicModels(): TopicModelOption[] {
		const direct: TopicModelOption[] = this.getVerifiedProviderProfiles().map((profile) => {
			let vision = Boolean(profile.capabilities?.vision);
			if (!vision) try { vision = this.createLLMProvider(profile).capabilities.vision; } catch { vision = false; }
			const isGpt = profile.type === "openai" && supportsGptAnnotations(profile.model);
			const web = this.resolveWebSearchBackend(profile, isGpt ? "openai" : undefined);
			return {
				id: profile.id,
				name: profile.name,
				model: profile.model,
				targetKey: structuredProfileKey(profile),
				vision,
				webSearch: web.kind !== "unavailable",
				...(web.kind === "unavailable" ? { webReason: web.reason } : { webMode: web.kind }),
				...(isGpt ? { reasoningEfforts: [...gptOptions(profile.model).efforts] } : {}),
			};
		});
		if (this.isCliBackendAvailable("codex-cli")) {
			const inherit = this.settings.codexFollowDefaults || this.settings.codexConfigSource === "cc-switch";
			const cliModel = inherit ? "" : this.settings.codexModel.trim();
			direct.push({
				id: "codex-cli",
				name: "Codex CLI",
				model: cliModel || CODEX_DEFAULT_MODEL_LABEL,
				targetKey: readingHash(JSON.stringify([this.settings.codexExecutable, this.settings.codexConfigSource, inherit])),
				vision: true,
				webSearch: false,
				webReason: "Codex CLI 阅读沙箱禁用联网搜索",
				reasoningEfforts: ["low", "medium", "high", "xhigh"],
			});
		}
		return direct;
	}
	createTopicBackend(profileId: string, options?: { streaming?: boolean; reasoningEffort?: string; requestWeb?: boolean }): ReadingBackend {
		if (profileId === "codex-cli") {
			if (!this.isCliBackendAvailable("codex-cli")) throw new Error("未找到可用的 Codex CLI 可执行文件");
			if (options?.requestWeb) throw new Error("Codex CLI 阅读沙箱不支持联网检索，请切换 Direct API 模型或关闭联网");
			const inherit = this.settings.codexFollowDefaults || this.settings.codexConfigSource === "cc-switch";
			const cliModel = inherit ? "" : this.settings.codexModel.trim();
			const effort = options?.reasoningEffort && ["low", "medium", "high", "xhigh"].includes(options.reasoningEffort)
				? options.reasoningEffort
				: (inherit ? "" : (this.settings.codexReasoningEffort || ""));
			return new CodexReadingBackend(this.settings.codexExecutable, cliModel, this.readingPluginDirectory(), effort, Boolean(options?.streaming), cliModel || CODEX_DEFAULT_MODEL_LABEL);
		}
		const profile = this.getVerifiedProviderProfiles().find(p => p.id === profileId);
		if (!profile) throw new Error("请选择已通过连接测试的 Direct API 或已配置的 CLI 模型");
		const isGpt = profile.type === "openai" && supportsGptAnnotations(profile.model);
		const web = this.resolveWebSearchBackend(profile, isGpt ? "openai" : undefined);
		if (options?.requestWeb && web.kind === "unavailable") throw new Error("联网补充不可用。" + web.reason);
		const allowedEfforts = isGpt ? gptOptions(profile.model).efforts : [];
		const chosenEffort = options?.reasoningEffort && allowedEfforts.includes(options.reasoningEffort) ? options.reasoningEffort : undefined;
		const gpt = isGpt ? gptAnnotationRequest(profile.model, "context", {
			effort: chosenEffort, search: Boolean(options?.requestWeb && web.kind === "native"),
		}) : undefined;
		const streaming = Boolean(options?.streaming) && profile.lastTest?.streamingVerified === true;
		const structured = !options?.streaming && supportsReadingSchema(profile);
		return new DirectReadingBackend(this.createLLMProvider({ ...profile, timeoutSeconds: 120 }), profile.name, profile.model, streaming, structured, () => web, profile.id, gpt, Boolean(options?.streaming));
	}
	private stopReadingClock?: () => void;
	private isTimedReadingLeaf(leaf: WorkspaceLeaf): boolean {
		const view = leaf.view;
		if (view instanceof ClipperReaderView || view instanceof ManualSplitReaderView ||
			view instanceof MineruReaderView || view instanceof ReadingWorkspaceView) return view.hasReadingContent();
		const file = (view as { file?: TFile }).file;
		if (!file || isArticleAnnotationPath(file.path)) return false;
		if (view.getViewType() === "pdf") return file.extension.toLowerCase() === "pdf";
		if (!(view instanceof MarkdownView) || view.getMode() !== "preview") return false;
		const root = this.settings.libraryDirectories?.papers;
		return Boolean(this.settings.paperReadingPlaces[file.path]
			|| /^papers\/[^/]+\/article\.md$/i.test(file.path) || /(?:^|\/)paper(?:\.zh-CN)?\.md$/i.test(file.path)
			|| (root && file.path.startsWith(root + "/") && file.basename !== "index") || this.isConfiguredReaderMarkdownFile(file));
	}
	private rememberPaperPlace(file: string, place: Omit<PaperReadingPlace, "updated">): void {
		const places = this.settings.paperReadingPlaces;
		places[file] = { ...places[file], ...place, updated: Date.now() };
		void this.scheduleSettingsSave().catch(error => console.warn("阅读位置保存失败", error));
	}
	rememberPaperSplit(state: ManualSplitState): void {
		this.rememberPaperPlace(state.entry, { ...splitEntryPosition(state), split: state, reference: undefined });
	}
	rememberPaperReference(state: import("./mineru/types").MineruReaderViewState): void {
		if (state.articlePath) this.rememberPaperPlace(state.articlePath, { reference: state, split: undefined });
	}
	private captureNativePaperPosition(event: Event): void {
		const leaf = this.app.workspace.activeLeaf, file = this.app.workspace.getActiveFile();
		if (!leaf || !file || !this.settings.paperReadingPlaces[file.path] || !(event.target instanceof Node) || !leaf.view.containerEl.contains(event.target)) return;
		if (leaf.view instanceof ManualSplitReaderView) return;
		const position = this.paperPosition(file, leaf);
		const previous = this.settings.paperReadingPlaces[file.path];
		if (position && (position.line !== previous.line || position.page !== previous.page)) {
			this.rememberPaperPlace(file.path, { ...position, split: undefined, reference: undefined });
		}
	}
	private paperPosition(file: TFile, leaf?: WorkspaceLeaf | null): { line?: number; page?: number } | undefined {
		const view = leaf?.view;
		if (view instanceof ManualSplitReaderView) return view.entryPosition(file.path);
		if (view instanceof MarkdownView && view.file === file) {
			const line = view.currentMode.getScroll();
			if (Number.isFinite(line) && line >= 0) return { line };
		} else if (view?.getViewType?.() === "pdf") {
			const pdf = view as unknown as { file?: TFile; viewer?: {child?: {pdfViewer?: {pdfViewer?: {currentPageNumber?: number}}}} };
			const page = pdf.viewer?.child?.pdfViewer?.pdfViewer?.currentPageNumber;
			if (pdf.file === file && page && Number.isSafeInteger(page) && page > 0) return { page };
		}
	}
	private resumePaperPosition(file: TFile, leaf?: WorkspaceLeaf | null): { line?: number; page?: number } {
		const saved = this.settings.paperReadingPlaces[file.path];
		const split = saved?.split?.entry === file.path ? splitEntryPosition(saved.split) : undefined;
		const visible = this.paperPosition(file, leaf);
		return file.extension.toLowerCase() === "pdf"
			? { page: visible?.page ?? split?.page ?? saved?.page }
			: { line: visible?.line ?? split?.line ?? saved?.line };
	}
	private async openSinglePaperFile(file: TFile, preferred?: WorkspaceLeaf): Promise<void> {
		const markdown = file.extension.toLowerCase() === "md";
		const existing = !preferred && this.app.workspace.getLeavesOfType(markdown ? "markdown" : "pdf").find(leaf => leaf.getViewState().state?.file === file.path);
		if (existing) {
			await existing.loadIfDeferred(); await this.app.workspace.revealLeaf(existing);
			this.rememberPaperPlace(file.path, { ...this.resumePaperPosition(file, existing), split: undefined, reference: undefined }); return;
		}
		const leaf = preferred || this.app.workspace.getLeaf("tab");
		const saved = this.resumePaperPosition(file, preferred);
		const line = typeof saved.line === "number" && Number.isFinite(saved.line) && saved.line >= 0 ? saved.line : undefined;
		const page = typeof saved.page === "number" && Number.isSafeInteger(saved.page) && saved.page > 0 ? saved.page : undefined;
		await leaf.openFile(file, { active: true, ...(markdown ? { state: { mode: "preview" }, eState: { line } } : page ? { eState: { subpath: "#page=" + page } } : {}) });
		await this.app.workspace.revealLeaf(leaf);
		if (markdown && line !== undefined && leaf.view instanceof MarkdownView && leaf.view.file === file) leaf.view.currentMode.applyScroll(line);
		this.rememberPaperPlace(file.path, { ...(markdown ? { line } : { page }), split: undefined, reference: undefined });
	}
	async openLibraryPaper(paper: LibraryPaper, signal: AbortSignal, requested?: string): Promise<void> {
		signal.throwIfAborted();
		const files = paperReadingFiles(paper);
		const localClips = new Map<string, string>();
		const directory = clipperDirectory(this.app);
		if (!requested && directory) {
			const folders = new Map<string, string>();
			for (const file of files.filter(f => isClipperPath(f.path))) {
				const [,key, name] = file.path.split("/");
				if (!folders.has(key)) {
					const clip = await directory.paper(key).catch(() => undefined);
					signal.throwIfAborted();
					if (clip) folders.set(key, clip.folder);
				}
				const folder = folders.get(key), local = folder === undefined ? undefined : clipperVaultFile(this.getActiveVaultRoot(), directory.root, folder, name);
				if (local) localClips.set(file.path, local);
			}
		}
		const clipTime = (filename: string): number => {
			const progress = this.settings.clipperProgress[filename.split("/")[1]];
			if (!progress) return 0;
			const language = progress.layout === "zh-CN" || progress.layout === "bilingual" && progress.position?.active === "zh-CN" ? "zh-CN" : "en";
			return (filename.endsWith("/paper.zh-CN.md") === (language === "zh-CN")) ? Date.parse(progress.date) || 0 : 0;
		};
		const localTime = (filename: string) => this.settings.paperReadingPlaces[localClips.get(filename) || filename]?.updated || 0;
		const selected = choosePaperReadingFile(files, filename => isClipperPath(filename) ? Math.max(clipTime(filename), localTime(filename)) : localTime(filename), requested);
		if (!selected) throw new Error("这条记录还没有所选的可读文件");
		const source = selected.item.source!;
		const fresh = await this.inspectPaperLibrary(signal, source.format === "mineru" || source.format === "pdf" ? source.path : undefined);
		libraryNavigation(selected.item, fresh); signal.throwIfAborted();
		if (source.bilingual && selected.path !== source.path && !fresh.papers.some(row => row.objects.some(item => item.id === selected.item.id && item.source?.bilingual))) {
			throw new Error("这篇论文的译文已变化，请刷新文献库");
		}
		const local = localClips.get(selected.path);
		if (isClipperPath(selected.path) && (!local || localTime(selected.path) <= clipTime(selected.path))) {
			const language = selected.path.endsWith("/paper.zh-CN.md") ? "zh-CN" : "en";
			await this.openClippedPaper(selected.path.split("/")[1], requested ? language : undefined); return;
		}
		await this.openSavedPaperFile(local || selected.path, !requested);
	}
	async openSavedPaperFile(filename: string, restoreLayout = true): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(filename);
		if (!(file instanceof TFile)) throw new Error("阅读文件已移动或缺失，请刷新文献库");
		const place = restoreLayout ? this.settings.paperReadingPlaces[file.path] : undefined;
		if (canResumeSplit(place?.split, file.path, path => this.app.vault.getAbstractFileByPath(path) instanceof TFile)) {
			const split = place.split;
			const existing = this.app.workspace.getLeavesOfType(MANUAL_SPLIT_VIEW_TYPE).find(leaf => {
				const current = leaf.getViewState().state;
				return current?.entry === split.entry && current?.left === split.left && current?.right === split.right && current?.mode === split.mode;
			});
			if (existing) { await existing.loadIfDeferred(); await this.app.workspace.revealLeaf(existing); return; }
			await this.openManualSplit(split); return;
		}
		if (place?.reference?.articlePath === file.path && file.extension === "md") {
			const existing = this.mineruReaderLeaf(file.path);
			if (existing) { await existing.loadIfDeferred(); await this.app.workspace.revealLeaf(existing); return; }
			const leaf = this.app.workspace.getLeaf("tab"); await this.app.workspace.revealLeaf(leaf);
			await leaf.setViewState({ type: MINERU_READER_VIEW_TYPE, active: true, state: { ...place.reference } }); return;
		}
		await this.openSinglePaperFile(file);
	}
	async openLibraryObject(item: LibraryObjectSummary, read: boolean, signal: AbortSignal): Promise<void> {
		signal.throwIfAborted();
		const fresh = await this.inspectPaperLibrary(signal, item.source?.format === "mineru" || item.source?.format === "pdf" ? item.source.path : undefined);
		const target = libraryNavigation(item, fresh, read); signal.throwIfAborted();
		if (target.kind === "note" && item.kind === "annotation" && isArticleAnnotationPath(target.path)) {
			await openAnnotationDocument(this.app, target.path, item.id.slice(item.id.lastIndexOf("#") + 1), true);
			return;
		}
		if (target.kind === "session") {
			const service = this.getReadingWorkspace(); await service.ready(); signal.throwIfAborted();
			const source = service.repository.get(target.sessionId).source, expected = item.reading!.source;
			if (source.kind !== expected.kind || source.path !== expected.path || source.fingerprint !== expected.fingerprint) throw new Error("会话来源已变化，请刷新后重试");
			await this.activateLearningSpace({ kind: "document", reading: { sessionId: target.sessionId } }); return;
		}
		if (target.kind === "source" && isClipperPath(target.path) && !target.read) {
			await this.openClippedPaper(target.path.split("/")[1], target.path.endsWith("/paper.zh-CN.md") ? "zh-CN" : "en"); return;
		}
		if (target.kind === "source" && target.read) {
			const kind = { pdf: "pdf", mineru: "article", jats: "structured", markdown: "article" }[target.format] as "pdf" | "article" | "structured";
			await this.activateLearningSpace({ kind: "document", reading: { source: { kind, path: target.path } } }); return;
		}
		if (target.kind === "source" && (target.format === "mineru" || target.format === "jats")) { await this.activateMineruReaderView(target.path); return; }
		const file = this.app.vault.getAbstractFileByPath(normalizePath(target.path));
		if (!(file instanceof TFile)) throw new Error("所选文件已不存在，请刷新文献库");
		signal.throwIfAborted();
		if (target.kind === "source") await this.openSinglePaperFile(file);
		else await this.app.workspace.getLeaf("tab").openFile(file);
	}
	private paperRecords(): PaperRecordService {
		return new PaperRecordService(new JournalPaperRecordStore(new FileSourceStorage(this.readingPluginDirectory())), () => this.inspectPaperLibrary());
	}
	linkLibraryPdf(paperId: string, file: string, signal: AbortSignal) { return this.paperRecords().linkPdf(paperId, file, new FileSourceStorage(this.getActiveVaultRoot()), signal); }
	preparePaperRecord(paperId: string) { return this.paperRecords().prepare(paperId); }
	savePaperRecord(edit: PaperRecordEdit) { return this.paperRecords().save(edit); }
	getLearningLibrary(): LearningLibrary {
		if (!this.learningLibrary) { this.getKnowledgeService(); this.learningLibrary = new LearningLibrary(this.app, this.getReadingWorkspace(), new FileVectorStorage(this.readingPluginDirectory(), "learning-index"), this.knowledgeModels!, () => this.settings.knowledgeRetrievalMode); }
		return this.learningLibrary;
	}
	getCurationService(): CurationService {
		if (!this.curationService) this.curationService = new CurationService(this.app, this.getReadingWorkspace(), new FileCurationStore(this.readingPluginDirectory()), session => this.createReadingBackend(session, false), (query, options) => this.searchKnowledge(query, options), this.getAnswerExcerpts());
		return this.curationService;
	}
	getCurationWriter(): CurationWriter { return this.curationWriter ||= new CurationWriter(this.getCurationService()); }
	getReadingAssistant(): ReadingAssistantService {
		return this.readingAssistant ||= new ReadingAssistantService({ workspace: this.getReadingWorkspace(),
			backend: (session, profileId) => {
				if (!this.getVerifiedProviderProfiles().some(p => p.id === profileId)) throw new Error("请选择已通过连接测试的 Direct API 模型");
				return this.createReadingBackend({ ...session, backend: profileId }, false);
			}, search: (query, options) => this.searchKnowledge(query, options),
			noteRoot: () => noteDirectory(this.app),
			readFile: async filename => { if (!inKnowledgeScope(filename, noteDirectory(this.app))) throw new Error("来源不在正式知识范围"); const file = this.app.vault.getAbstractFileByPath(filename); if (!(file instanceof TFile)) throw new Error("知识来源已缺失"); return this.app.vault.read(file); },
			learning: (session, nodeId, signal) => this.getLearningLibrary().find(session, [nodeId], signal),
			outcomes: session => readReadingOutcomes(this.app, session, this.getCurationService()),
			resolveAction: async (sessionId, action) => {
				const service = this.getCurationService(); await service.ready();
				return resolveAssistantAction(this.getReadingWorkspace().repository.get(sessionId), action, { noteRoot: noteDirectory(this.app), review: id => service.reviews.get(id), revisions: () => service.revisions.values(), readExport: async path => {
					if (!safeAssistantExportPath(path, noteDirectory(this.app))) throw new Error("导出路径无效"); const file = this.app.vault.getAbstractFileByPath(path); if (!(file instanceof TFile)) throw new Error("导出文件缺失"); return this.app.vault.read(file);
				} });
			},
			subscribeActions: changed => { const reading = this.getReadingWorkspace().repository.subscribe(changed), curation = this.getCurationService().subscribe(changed); return () => { reading(); curation(); }; },
		}, new FileAssistantStorage(this.readingPluginDirectory()));
	}
	async testReadingSchema(profileId: string): Promise<void> {
		const profile = this.getVerifiedProviderProfiles().find(p => p.id === profileId); if (!profile) throw new Error("请选择已通过连接测试的 Direct API");
		const snapshot = structuredClone(profile); const result = await probeReadingSchema(this.createLLMProvider(snapshot), snapshot);
		const current = this.getProviderProfile(profileId); if (!current || structuredProfileKey(current) !== result.key) throw new Error("接口配置已变化，请重新测试");
		current.structuredOutput = result; await this.saveSettings(); new Notice(result.message, 8000);
	}
	openReadingAssistant(sessionId: string, nodeId: string): void {
		try {
			if (this.getReadingWorkspace().repository.get(sessionId).source.kind === "code") throw new Error("代码会话请使用主线和支线追问；阅读助手暂面向论文");
			const session = this.getReadingWorkspace().repository.get(sessionId); if (session.demo || !session.nodes.some(n => n.id === nodeId && n.status === "done")) throw new Error("请先选择一个已完成的正式阅读节点");
			this.assistantModal?.close(); this.assistantModal = this.showCurationModal(new ReadingAssistantModal(this.app, this, sessionId, nodeId));
			const modal = this.assistantModal, close = modal.onClose.bind(modal); modal.onClose = () => { close(); if (this.assistantModal === modal) this.assistantModal = undefined; };
		} catch (error) { new Notice(String(error)); }
	}
	async dispatchAssistantAction(runId: string, actionId: string): Promise<void> {
		await this.getReadingAssistant().dispatch(runId, actionId, async (action, sessionId) => {
			const service = this.getReadingAssistant(), executionId = action.execution!.id;
			const report = (patch: Partial<Omit<AssistantExecution, "id" | "updated">>) => service.recordExecution(runId, actionId, executionId, patch);
			const feedbackFailure = (error: unknown) => new Notice("业务结果请在原功能查看；助手状态保存失败：" + String(error), 8000);
			const failed = async (error: unknown) => { await report({ state: "failed", detail: String(error) }).catch(feedbackFailure); };
			if (action.kind === "curation") this.showCurationModal(new KnowledgeCurationModal(this.app, this, sessionId, action.nodeIds[0], undefined, { nodeIds: action.nodeIds, target: action.target }, {
				prepared: async review => { await report({ state: review.state === "generating" ? "running" : "waiting", reviewId: review.id, path: review.context.target.path, detail: "已关联整理批次，结果随原功能更新" }); }, failed,
			}));
			else if (action.kind === "advance") {
				await this.openLearningRecord(sessionId, action.nodeIds[0]);
				void this.getReadingWorkspace().advance(sessionId, { expectedParentId: action.nodeIds[0], prepared: async nodeId => { await report({ state: "running", nodeId, detail: "正在生成主线讲解" }); } })
					.catch(async error => { await failed(error); new Notice("主线讲解未完成，请在节点中重试：" + String(error), 8000); })
					.finally(() => { void service.refreshActions().catch(feedbackFailure); });
			}
		});
	}
	async openAssistantActionResult(runId: string, actionId: string): Promise<void> {
		const service = this.getReadingAssistant(); await service.refreshActions(); const run = service.runs.get(runId), action = run?.actions.find(a => a.id === actionId), execution = action?.execution;
		if (!run || !action || !execution) throw new Error("尚无执行记录");
		if (action.kind === "advance") { await this.openLearningRecord(run.sessionId, execution.nodeId || action.nodeIds[0]); return; }
		if (action.kind === "curation" && execution.reviewId) {
			const review = this.getCurationService().reviews.get(execution.reviewId); if (!review || review.context.sessionId !== run.sessionId) throw new Error("整理记录缺失");
			this.showCurationModal(new KnowledgeCurationModal(this.app, this, run.sessionId, review.context.nodeIds[0], review, undefined, {
				prepared: record => service.recordExecution(runId, actionId, execution.id, { state: record.state === "generating" ? "running" : "waiting", reviewId: record.id, path: record.context.target.path, detail: "已关联整理批次，结果随原功能更新" }),
				failed: async error => { await service.recordExecution(runId, actionId, execution.id, { state: "failed", detail: String(error) }).catch(e => new Notice("助手执行状态保存失败：" + String(e))); },
			})); return;
		}
		if (action.kind === "export" && execution.path && safeAssistantExportPath(execution.path, noteDirectory(this.app))) { await this.openVaultFile(execution.path); return; }
		throw new Error("尚未关联执行结果，请在原功能查看");
	}
	async openAssistantEvidence(runId: string, sourceId: string): Promise<void> {
		const run = this.getReadingAssistant().runs.get(runId), source = run?.sources.find(s => s.id === sourceId); if (!run || !source) throw new Error("助手引用不存在");
		if (source.structured) {
			if (!run.source) throw new Error("JATS 助手记录缺少固定来源"); validateStructuredReference(source, run.source);
			const modal = new Modal(this.app); modal.titleEl.setText(source.id + " · " + source.label); modal.modalEl.addClass("reading-modal");
			modal.contentEl.createEl("p", { cls: "reading-evidence-location", text: structuredLocationLabel(source) + " · " + run.source.structured!.manifest.sourceVersionId });
			modal.contentEl.createEl("p", { text: "以下是助手实际读取时的文字快照；图像未在本轮助手中核验。" });
			modal.contentEl.createEl("pre", { cls: "reading-evidence-text", text: source.text });
			const status = modal.contentEl.createEl("p", { text: "正在核对当前原文…" }), open = modal.contentEl.createEl("button", { text: "前往原文块" }); open.disabled = true;
			const verify = async () => { const doc = await this.getReadingWorkspace().document(run.sessionId); await doc.verify(); matchStructuredReference(source, doc.source, doc.evidence); };
			open.onclick = () => void verify().then(() => this.openReadingEvidence(source.path, undefined, source.structured!.blockId)).catch(e => { status.setText("当前原文无法核对，保留历史快照：" + String(e)); open.disabled = true; });
			this.showCurationModal(modal);
			try { await verify(); if (modal.modalEl.isConnected) { status.setText("当前原文与历史依据一致。"); open.disabled = false; } }
			catch (e) { if (modal.modalEl.isConnected) status.setText("当前原文无法核对，保留历史快照：" + String(e)); } return;
		}
		const doc = await this.getReadingWorkspace().document(run.sessionId); await doc.verify();
		if (source.kind === "knowledge" && assistantHash(await this.getReadingAssistant().deps.readFile(source.path)) !== source.hash) throw new Error("知识来源已变化，请重新读取");
		if (source.kind === "paper" && doc.source.fingerprint !== source.hash) throw new Error("原文已变化，请重新读取");
		const modal = new Modal(this.app); modal.titleEl.setText(source.id + " · " + source.label); modal.modalEl.addClass("reading-modal");
		modal.contentEl.createEl("p", { text: source.role + " · " + source.path + (source.page ? " · 第 " + source.page + " 页" : "") }); modal.contentEl.createEl("pre", { cls: "reading-evidence-text", text: source.text });
		const open = modal.contentEl.createEl("button", { text: source.kind === "knowledge" ? "打开来源笔记" : doc.source.kind === "pdf" ? "查看原文页图" : "前往原文" });
		open.disabled = source.kind === "paper" && doc.source.kind === "pdf";
		open.onclick = () => { if (source.kind === "knowledge") this.openVaultFile(source.path); else if (doc.source.kind === "article") void this.openReadingEvidence(source.path, source.page).catch(error => new Notice(String(error))); };
		this.showCurationModal(modal);
		if (source.kind === "paper") {
			const original = doc.evidence.find(e => e.page === source.page && e.start === source.start && e.text.startsWith(source.text));
			if (original) { const image = await doc.image(doc.source.kind === "pdf" && original.page ? { ...original, asset: "pdf-page" } : original); if (image && modal.modalEl.isConnected) { const img = modal.contentEl.createEl("img", { attr: { alt: source.label } }); img.src = image.dataUrl; img.style.maxWidth = "100%"; if (doc.source.kind === "pdf") { open.disabled = false; open.onclick = () => img.scrollIntoView({ block: "start" }); } } }
		}
	}
	showCurationModal<T extends Modal>(modal: T): T {
		this.curationModals.add(modal); const close = modal.onClose.bind(modal); modal.onClose = () => { close(); this.curationModals.delete(modal); }; modal.open(); return modal;
	}
	readDashboardCuration() { return readDashboardCuration(new FileSourceStorage(this.readingPluginDirectory())); }
	openKnowledgeMaintenance(entry?: CurationNavigation): void { this.showCurationModal(new KnowledgeMaintenanceModal(this.app, this, entry)); }
	getKnowledgeDrafts(): KnowledgeDraftStore { return this.knowledgeDrafts ||= new KnowledgeDraftStore(new FileSourceStorage(this.readingPluginDirectory())); }
	getKnowledgePages(): KnowledgePages { return this.knowledgePages ||= new KnowledgePages(this.getKnowledgeDrafts(), new FileSourceStorage(this.readingPluginDirectory()), new VaultPageFiles(this.app)); }
	openKnowledgePage(id: string): void { this.showCurationModal(new KnowledgePageModal(this.app, this, id)); }
	openKnowledgeDrafts(id?: string): void { this.showCurationModal(new KnowledgeDraftsModal(this.app, this, id ? { id } : undefined)); }
	private async openDraftFromExcerpt(input: Parameters<typeof readDraftMaterial>[1]): Promise<void> {
		try { const material = await readDraftMaterial(this.app, input); if (!this.acquisitionClosing) this.showCurationModal(new KnowledgeDraftsModal(this.app, this, { material })); }
		catch (error) { if (!this.acquisitionClosing) new Notice(String(error), 8000); }
	}
	openAnswerExcerptCuration(path: string, review?: CurationReview): void { this.showCurationModal(new AnswerExcerptCurationModal(this.app, this, path, review)); }
	openKnowledgeCuration(sessionId: string, nodeId: string, review?: CurationReview): void {
		if (review?.context.answerExcerpt) { this.openAnswerExcerptCuration(review.context.answerExcerpt.snapshot.path, review); return; }
		if (review?.context.excerpt) { this.showCurationModal(new ExcerptCurationModal(this.app, this, review.context.excerpt.snapshot.record, review)); return; }
		if (this.getReadingWorkspace().repository.get(sessionId).source.kind === "code") { new Notice("代码学习可导出独立笔记并关联已有笔记，暂不自动整理正式代码页"); return; }
		try { const session = this.getReadingWorkspace().repository.get(sessionId); if (session.demo || !session.nodes.some(node => node.id === nodeId && node.status === "done")) throw new Error("请选择已完成的正式阅读节点"); this.showCurationModal(new KnowledgeCurationModal(this.app, this, sessionId, nodeId, review)); }
		catch (error) { new Notice(String(error)); }
	}
	async returnToReadingAnnotation(origin: import("./reading/types").AnnotationOrigin) {
		if (!this.annotationService) throw new Error("批注服务尚未就绪");
		await this.annotationService.returnToAnnotation(origin);
	}
	async openLearningRecord(sessionId: string, nodeId: string): Promise<void> {
		const ws = this.getReadingWorkspace(); await ws.ready();
		const session = ws.repository.get(sessionId);
		const branch = session.branches.find(b=>b.nodeIds.includes(nodeId));
		if ((branch || session.mainIds.includes(nodeId)) && session.source.kind === "article") {
			const reveal = async () => {
				for (const [pane,ready] of this.inlineReaders) {
					if (pane.reader.options.outlineLeaf !== this.app.workspace.activeLeaf) continue;
					await ready;
					if (pane.reader.stale) continue;
					if (pane.reveal(sessionId, nodeId)) return true;
					if (pane.doc.files.en.path === session.source.path) return false;
				}
				return undefined;
			};
			try {
				const current = await reveal();
				if (current) return;
				if (current === undefined && await this.openPaperBody(session.source.path) && await reveal()) return;
			} catch {
				// The original revision may no longer be available. The stored session still owns its history.
			}
		}
		await this.activateReadingWorkspace({ sessionId }); const view = this.app.workspace.getLeavesOfType(READING_VIEW_TYPE).map(leaf => leaf.view).find(v => v instanceof ReadingWorkspaceView && v.getState().sessionId === sessionId);
		if (view instanceof ReadingWorkspaceView) view.revealLearningNode(nodeId);
	}
	async openCurationEvidence(context: CurationContext, evidenceId: string): Promise<void> {
		const evidence = context.evidence.find(item => item.id === evidenceId); if (!evidence || evidence.kind !== "paper") throw new Error("本文依据不存在");
		const source = await this.getReadingWorkspace().document(context.sessionId); await source.verify(); if (source.source.fingerprint !== context.source.fingerprint) throw new Error("原文已变化，请重新读取依据");
		const original = context.source.kind === "structured" ? matchStructuredReference(evidence, context.source, source.evidence) : source.evidence.find(item => evidence.visual ? "V:" + item.id === evidence.id : !item.asset && item.start === evidence.start && item.page === evidence.page && item.text.startsWith(evidence.text));
		if (!original) throw new Error("原文中的引用位置已无法匹配");
		const modal = new Modal(this.app); modal.titleEl.setText(evidence.label); modal.modalEl.addClass("reading-modal"); modal.contentEl.createEl("p", { text: evidence.path + (evidence.page ? " · 第 " + evidence.page + " 页" : "") });
		modal.contentEl.createEl("pre", { text: evidence.text, cls: "reading-evidence-text" });
		if (evidence.structured) modal.contentEl.createEl("p", { cls: "reading-evidence-location", text: structuredLocationLabel(evidence) + " · " + context.source.structured!.manifest.sourceVersionId });
		if (["article", "structured"].includes(source.source.kind)) { const open = modal.contentEl.createEl("button", { text: "在阅读器打开原文" }); open.onclick = () => { void source.verify().then(() => this.openReadingEvidence(evidence.path, evidence.page, evidence.structured?.blockId, evidence.start)).catch(error => new Notice(String(error))); }; }
		this.showCurationModal(modal);
		const image = await source.image(source.source.kind === "pdf" && original.page ? { ...original, asset: "pdf-page" } : original);
		if (image && modal.modalEl.isConnected) { const img = modal.contentEl.createEl("img", { attr: { alt: evidence.label } }); img.src = image.dataUrl; img.style.maxWidth = "100%"; }
	}
	async testKnowledgeModels(): Promise<void> {
		this.getKnowledgeService(); await this.knowledgeModels!.embed(["知识库连接测试"]); await this.knowledgeModels!.rerank("测试", ["知识库连接测试"]);
	}
	openLibraryManagement(): void { this.showCurationModal(new LibraryManagementModal(this.app, this)); }
	async configureLibraryDirectories(value: LibraryDirectories): Promise<void> {
		const dirs = libraryDirectories(value);
		for (const folder of [dirs.papers, dirs.notes]) await ensureLibraryFolder(this.app, folder);
		const previous = this.settings.libraryDirectories;
		this.settings.libraryDirectories = dirs;
		try { await this.saveSettings(); }
		catch (error) { this.settings.libraryDirectories = previous; throw error; }
		setLibraryDirectories(this.app, dirs);
	}

	async readVaultEvidencePacket(trace: RetrievalTrace): Promise<VaultEvidencePacket[]> {
		return readVaultEvidencePackets(this.app, trace);
	}

	async getQueryMessageText(sessionId: string, messageId: string): Promise<AnswerText> {
		const session = this.querySessions.find(item => item.id === sessionId);
		const message = session?.messages.find(item => item.id === messageId);
		if (!message) throw new Error("找不到要复制的消息");
		return this.selectQueryMessageText(sessionId, message);
	}

	private async selectQueryMessageText(sessionId: string, message: QueryMessage): Promise<AnswerText> {
		const { id, role, status, content, contentLength } = message;
		if (role !== "assistant" || status !== "done") {
			return { text: content, complete: true, originalLength: content.length, keptLength: content.length };
		}
		return chooseAnswerText({ content, contentLength }, () => readQueryAnswerFile(this.readingPluginDirectory(), sessionId, id));
	}

	/** Saves one query answer as a Markdown note and returns its Vault path. */
	async saveQueryAnswerNote(sessionId: string, messageId: string): Promise<string> {
		const saved = await this.saveQueryAnswerNoteWithStatus(sessionId, messageId);
		return saved.path;
	}

	getQueryNoteFolder(): string { return queryNoteFolder(this.app, this.settings.queryNotesFolder); }

	async saveQueryAnswerNoteWithStatus(sessionId: string, messageId: string, expectedFolder = this.getQueryNoteFolder()) {
		const session = this.querySessions.find((item) => item.id === sessionId);
		const messageIndex = session?.messages.findIndex((item) => item.id === messageId) ?? -1;
		if (!session || messageIndex < 0) throw new Error("找不到要落笔记的回答");
		const message = session.messages[messageIndex];
		if (message.role !== "assistant" || !String(message.content || "").trim()) {
			throw new Error("该消息没有可保存的回答内容");
		}
		let question = "";
		for (let cursor = messageIndex - 1; cursor >= 0; cursor -= 1) {
			const prior = session.messages[cursor];
			if (prior.role === "user" && String(prior.content || "").trim()) {
				question = String(prior.content).trim();
				break;
			}
		}
		const note = {
			folder: expectedFolder,
			question: question || session.title || "知识库问答",
			sources: (message.vaultSources || []).map((source) => source.path),
			sessionTitle: session.title,
			createdAt: message.createdAt,
			outputLimitReached: message.outputLimitReached,
		};
		const answer = await this.selectQueryMessageText(sessionId, message);
		if (this.getQueryNoteFolder() !== expectedFolder) throw new Error("旧版问答笔记目录已变化，请重新打开历史后再导出。");
		const savedPath = await saveQueryAnswerNote(this.app, {
			...note,
			answer: answer.text,
			truncation: answer.complete ? undefined : { originalLength: answer.originalLength, keptLength: answer.keptLength },
		});
		return { path: savedPath, problem: answer.problem };
	}

	/**
	 * Resolves how one Direct API profile reaches the web: provider-native
	 * server search, plugin-side Tavily searches, or nothing (with an
	 * actionable reason the query view can surface).
	 */
	resolveWebSearchBackend(profile: ProviderProfile, nativeProtocol?: NativeWebSearchProtocol): WebSearchBackendResolution {
		const normalized = normalizeProviderProfile(profile);
		const mode = normalized.webSearch || "auto";
		if (mode === "off") {
			return { kind: "unavailable", reason: "该供应商未启用联网搜索（设置 → Direct API → 联网搜索）" };
		}
		const protocol = nativeProtocol ?? detectNativeWebSearchProtocol(normalized.baseUrl);
		if (mode === "native") {
			return protocol
				? { kind: "native", protocol }
				: { kind: "unavailable", reason: "未识别出该供应商的原生联网协议，请改用 Tavily" };
		}
		if (mode === "auto" && protocol) {
			return { kind: "native", protocol };
		}
		const secret = this.getTavilySecretValue();
		if (!secret) {
			return {
				kind: "unavailable",
				reason: mode === "tavily"
					? "未配置 Tavily API Key（设置 → Direct API → 联网搜索）"
					: "该供应商不支持原生联网，且未配置 Tavily API Key",
			};
		}
		const httpDeps: WebSearchHttpDeps = {
			httpRequest: async (options) => {
				const response = await this.providerHttpRequest(options);
				return { status: response.status, json: response.json };
			},
		};
		const maxResults = Math.max(1, Math.min(8, Math.round(this.settings.webSearchMaxResults) || 5));
		const timeoutMs = Math.max(
			5,
			Math.min(60, Math.round(this.settings.webSearchTimeoutSeconds) || 20),
		) * 1000;
		return {
			kind: "tavily",
			search: (queries, options = {}) => searchTavily(httpDeps, secret, queries, {
				...options,
				maxResults: Math.min(maxResults, options.maxResults ?? maxResults),
				timeoutMs: Math.min(timeoutMs, options.timeoutMs ?? timeoutMs),
			}),
		};
	}

	/** Whether one Direct API profile can answer web-mode queries right now. */
	directProfileSupportsWebSearch(profileId: string): boolean {
		const profile = this.getProviderProfile(profileId);
		if (!profile) return false;
		return this.resolveWebSearchBackend(profile).kind !== "unavailable";
	}

	getTavilySecretValue(): string {
		const secretId = String(this.settings.webSearchTavilySecretId || "").trim();
		if (!secretId) return "";
		return String(this.app.secretStorage?.getSecret?.(secretId) || "").trim();
	}

	/** Whether the in-plugin light agent can run paper-ingest right now. */
	lightPaperIngestAvailable(): { ready: boolean; reason: string } {
		const profile = this.getProviderProfile(this.settings.activeProviderId);
		if (!profile || profile.lastTest?.ok !== true) {
			return { ready: false, reason: "需要一个已通过连接测试的 Direct API 配置（设置 → Direct API）" };
		}
		return { ready: true, reason: "" };
	}

	/**
	 * Whether the light agent could run MinerU right now: the native publish
	 * pipeline only needs the mineru-open-api CLI and a desktop vault root —
	 * no toolkit project and no Python.
	 */
	lightAgentMineruReady(): boolean {
		if (!describeCliExecutable("mineru", this.settings.mineruExecutable).found) return false;
		return Boolean(this.getActiveVaultRoot());
	}

	/** Absolute filesystem path of the active vault (desktop adapter only). */
	getActiveVaultRoot(): string {
		const adapter = this.app?.vault?.adapter as unknown as {
			getBasePath?: () => string;
		};
		try {
			return typeof adapter?.getBasePath === "function" ? adapter.getBasePath() : "";
		} catch {
			return "";
		}
	}

	/**
	 * Runs 文献入库 through the in-plugin bounded agent loop (Direct API
	 * brain, allowlisted tools) instead of the Codex CLI toolkit pipeline.
	 */
	private ingestRecords?: IngestRecords;
	private ingestRegistration?: IngestRegistrationController;
	async registerIngestNote(notePath: string, runId: string): Promise<void> { await (this.ingestRegistration ||= new IngestRegistrationController(this)).open(notePath, runId); }
	async getIngestRegistrationAvailability(notePath: string): Promise<{ eligible: boolean; reason: string }> { return (this.ingestRegistration ||= new IngestRegistrationController(this)).availability(notePath); }
	getIngestRecords(): IngestRecords { return this.ingestRecords ||= new IngestRecords(this.readingPluginDirectory()); }
	async readIngestPdf(run: TaskRun): Promise<void> {
		const request = validateIngestRequestForTask(await this.getIngestRecords().read("request", run.id), run);
		if (request.options.acquisitionSource) await validateAcquiredIntake(this.getAcquisitionService(), request.options);
		await this.validateSavedPdfIntake(request.options);
		await this.activateReadingWorkspace({ source: { kind: "pdf", path: request.options.sourcePdfPath }, backend: request.profileId });
	}
	async continuePaperIngest(run: TaskRun): Promise<void> { await openIngestContinuation(this, run); }
	async runLightPaperIngest(
		runId: string,
		options: PaperIngestFlowOptions,
		profileId: string,
		hooks: { onEvent?: (event: DashboardProcessEvent) => void } = {},
	): Promise<AgentLoopRunOutcome> {
		options = structuredClone(options);
		await this.validateSavedPdfIntake(options);
		const steps = ingestSteps(options);
		const boundSource = this.taskRuns.find(run => run.id === runId)?.acquisitionSource;
		const boundPdf = this.taskRuns.find(run => run.id === runId)?.savedPdfSource;
		if (boundPdf && (!options.savedPdfSource || JSON.stringify(decodeSavedPdfRef(boundPdf)) !== JSON.stringify(decodeSavedPdfRef(options.savedPdfSource)))) throw new Error("处理请求与任务绑定的原文包不一致");
		if (boundSource && (!options.acquisitionSource || JSON.stringify(decodeIntakeRef(boundSource)) !== JSON.stringify(decodeIntakeRef(options.acquisitionSource)))) throw new Error("入库请求与任务绑定的获取快照不一致");
		if(options.acquisitionSource){if(this.acquisitionClosing)throw new Error("插件已关闭，入库未启动");await validateAcquiredIntake(this.getAcquisitionService(),options);if(this.acquisitionClosing)throw new Error("插件已关闭，入库未启动");}
		this.updateIngestProgress(runId, { steps, stage: "prepare", detail: "正在准备授权 PDF 与入库参数", waiting: false });
		this.lightAgentResults.delete(runId);
		await this.getIngestRecords().write("request", runId, { version: 1, runId, profileId, options: structuredClone(options) });
		return this.agentLoopService.runPaperIngest(runId, options, profileId, {
			onEvent: event => {
				if (event.status === "running" || event.status === "waiting") this.updateIngestProgress(runId, event.payload?.ingestProgress);
				hooks.onEvent?.(event);
			},
		})
			.then(async (outcome) => {
				if (outcome.exitCode === 0) this.updateIngestProgress(runId, { steps, stage: "save", detail: "正在同步文件索引并保存任务结果", waiting: false });
				const articlePath = outcome.artifacts.articlePath;
				if (articlePath && outcome.filesWritten.includes(articlePath)) {
					await this.reconcilePublishedPackage(articlePath);
				}
				this.lightAgentResults.set(runId, outcome);
				return outcome;
			})
			.catch((error) => {
				this.lightAgentResults.delete(runId);
				throw error;
			});
	}

	private async reconcilePublishedPackage(articlePath: string, notifyOnFailure = true): Promise<boolean> {
		const normalizedArticle = normalizePath(articlePath);
		const packageRoot = normalizedArticle.replace(/\/article\.md$/i, "");
		try {
			const result = await reconcilePublishedVaultTree(
				this.app.vault.adapter as typeof this.app.vault.adapter & {
					reconcileInternalFile?(path: string): void | Promise<void>;
				},
				packageRoot,
				() => this.app.vault.getAbstractFileByPath(normalizedArticle) instanceof TFile,
			);
			if (!result.supported || !result.articleIndexed) {
				console.warn("Published MinerU package is waiting for Obsidian Vault reconciliation", {
					packageRoot,
					supported: result.supported,
					reconciledEntries: result.reconciledEntries,
				});
				if (notifyOnFailure) {
					new Notice("原文包已发布，但 Obsidian 文件目录尚未同步；请执行“重新加载应用”");
				}
			}
			return result.articleIndexed;
		} catch (error) {
			console.warn("Could not reconcile published MinerU package with the Obsidian Vault index", error);
			if (notifyOnFailure) {
				new Notice("原文包已发布，但 Obsidian 文件目录刷新失败；请执行“重新加载应用”");
			}
			return false;
		}
	}

	private async reconcileMissingPublishedPackages(): Promise<void> {
		try {
			if (!await this.app.vault.adapter.exists("papers", true)) return;
			const listed = await this.app.vault.adapter.list("papers");
			const packageRoots = listed.folders
				.map((folder) => normalizePath(folder))
				.filter((folder) => /^papers\/[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/.test(folder))
				.slice(0, 4_096);
			for (const packageRoot of packageRoots) {
				const articlePath = `${packageRoot}/article.md`;
				if (this.app.vault.getAbstractFileByPath(articlePath) instanceof TFile) continue;
				if (!await this.app.vault.adapter.exists(articlePath, true)) continue;
				await this.reconcilePublishedPackage(articlePath, false);
			}
		} catch (error) {
			console.warn("Could not reconcile unindexed MinerU packages during startup", error);
		}
	}

	getLightAgentRunResult(runId: string): AgentLoopRunOutcome | null {
		return this.lightAgentResults.get(runId) || null;
	}

	/** Persisted receipt paths for a light-agent run (survive reloads). */
	getTaskRunArtifacts(run: TaskRun): { articlePath?: string; wikiPath?: string } | null {
		if (run.actionId !== "paper-ingest" || !run.artifacts) return null;
		return run.artifacts;
	}

	getActiveDirectProviderSummary(): { name: string; model: string } | null {
		const profile = this.getProviderProfile(this.settings.activeProviderId);
		if (!profile) return null;
		return { name: profile.name, model: profile.model };
	}

	/** Opens a vault Markdown file in a new tab (used by result actions). */
	openVaultFile(path: string): void {
		const file = this.app.vault.getAbstractFileByPath(normalizePath(path));
		if (!(file instanceof TFile)) {
			new Notice(`文件不存在：${path}`);
			return;
		}
		void this.app.workspace.getLeaf("tab").openFile(file);
	}

	/**
	 * Spawns the resolved MinerU CLI command with argument arrays (no
	 * shell), honors abort via the run-level signal, and caps captured
	 * output.
	 */
	private runMineruProcess(request: {
		command: string;
		baseArgs: string[];
		cliArgs: string[];
		cwd: string;
		timeoutMs: number;
		signal: AbortSignal;
	}): Promise<{ exitCode: number; stdout: string; stderr: string }> {
		return runMineruProcessCommand(request, this.getMineruToken());
	}

	/**
	 * Human-readable capability boundary for one Direct API profile, shown in
	 * the connection test result instead of the legacy "never web" wording.
	 */
	directApiBoundaryLabel(profileId: string): string {
		const profile = this.getProviderProfile(profileId);
		if (!profile) return "仅知识库上下文，不联网、不写入";
		const mode = normalizeProviderProfile(profile).webSearch || "auto";
		if (mode === "off") return "仅知识库上下文，不联网、不写入";
		const protocol = detectNativeWebSearchProtocol(profile.baseUrl);
		const protocolLabels: Record<string, string> = {
			openrouter: "OpenRouter",
			qwen: "通义千问",
			zhipu: "智谱",
			deepseek: "DeepSeek",
		};
		if (protocol) {
			return `知识库上下文 + 联网搜索（原生 · ${protocolLabels[protocol] || protocol}），不写入文件`;
		}
		const tavilyReady = Boolean(String(this.settings.webSearchTavilySecretId || "").trim());
		if (mode === "tavily" || (mode === "auto" && tavilyReady)) {
			return tavilyReady
				? "知识库上下文 + 联网搜索（Tavily），不写入文件"
				: "仅知识库上下文（未配置 Tavily），不联网、不写入";
		}
		if (mode === "native") {
			return "仅知识库上下文（未识别出原生联网协议），不联网、不写入";
		}
		return "仅知识库上下文，不联网、不写入";
	}

	resolveVaultLinkedFile(rawLink: unknown, sourcePath = ""): TFile | null {
		let link = String(rawLink || "").trim();
		if (!link) return null;
		link = link.split("|", 1)[0].split("#", 1)[0].trim();
		link = link.replace(/^<|>$/g, "").replace(/\\/g, "/").replace(/^\/+/, "");
		try {
			link = decodeURIComponent(link);
		} catch {
			// Keep the original value when malformed percent encoding is present.
		}
		link = normalizePath(link.replace(/^knowledge-base\//i, ""));
		if (!link) return null;
		const metadataCache = this.app?.metadataCache;
		if (typeof metadataCache?.getFirstLinkpathDest === "function") {
			const resolved = metadataCache.getFirstLinkpathDest(link, sourcePath || "");
			if (resolved instanceof TFile) return resolved;
		}
		const direct = this.app.vault.getAbstractFileByPath(link);
		if (direct instanceof TFile) return direct;
		if (sourcePath) {
			const relative = normalizePath(
				path.posix.normalize(path.posix.join(path.posix.dirname(sourcePath), link)),
			);
			const relativeFile = this.app.vault.getAbstractFileByPath(relative);
			if (relativeFile instanceof TFile) return relativeFile;
		}
		return null;
	}

	resolveVaultMarkdownFile(rawLink: unknown): TFile | null {
		let candidate = String(rawLink || "").trim();
		if (!candidate) return null;
		candidate = candidate.split("|", 1)[0].split("#", 1)[0].trim();
		candidate = candidate.replace(/\\/g, "/").replace(/^\/+/, "");
		try {
			candidate = decodeURIComponent(candidate);
		} catch {
			// Keep the original value when malformed percent encoding is present.
		}
		candidate = normalizePath(candidate.replace(/^knowledge-base\//i, ""));
		const attempts = [candidate];
		if (!candidate.toLowerCase().endsWith(".md")) attempts.push(`${candidate}.md`);
		for (const attempt of attempts) {
			const file = this.resolveVaultLinkedFile(attempt);
			if (file?.path?.toLowerCase().endsWith(".md")) return file;
		}

		const normalizedCandidate = candidate.toLocaleLowerCase();
		const files = typeof this.app?.vault?.getMarkdownFiles === "function"
			? this.app.vault.getMarkdownFiles()
			: [];
		return files
			.filter((file) => {
				const pathWithoutExtension = file.path.replace(/\.md$/i, "").toLocaleLowerCase();
				const remainder = normalizedCandidate.slice(pathWithoutExtension.length);
				return normalizedCandidate === pathWithoutExtension
					|| (
						normalizedCandidate.startsWith(pathWithoutExtension)
						&& remainder.length > 0
						&& !/^[a-z0-9_./-]/i.test(remainder)
					);
			})
			.sort((a, b) => b.path.length - a.path.length)[0] || null;
	}

	extractQuestionNoteFiles(question: string): TFile[] {
		const text = String(question || "");
		const candidates: string[] = [];
		for (const match of text.matchAll(/obsidian:\/\/open\?[^\s<>"']+/gi)) {
			const rawUrl = match[0].replace(/[)\]}>，。；;!?]+$/u, "");
			try {
				const fileValue = new URL(rawUrl).searchParams.get("file");
				if (fileValue) candidates.push(fileValue);
			} catch {
				const fileMatch = rawUrl.match(/[?&]file=([^&]+)/i);
				if (fileMatch?.[1]) candidates.push(fileMatch[1]);
			}
		}
		for (const match of text.matchAll(/\[\[([^\]]+)\]\]/g)) {
			const value = String(match[1] || "").split("|", 1)[0].split("#", 1)[0].trim();
			if (!VAULT_IMAGE_MIME_TYPES[path.posix.extname(value).toLowerCase()]) {
				candidates.push(value);
			}
		}
		const seen = new Set<string>();
		const files: TFile[] = [];
		for (const candidate of candidates) {
			const file = this.resolveVaultMarkdownFile(candidate);
			if (!file || seen.has(file.path.toLocaleLowerCase())) continue;
			seen.add(file.path.toLocaleLowerCase());
			files.push(file);
		}
		return files;
	}

	async getEmbeddedImageFiles(noteFile: TFile): Promise<TFile[]> {
		const metadataCache = this.app?.metadataCache;
		const cache = typeof metadataCache?.getFileCache === "function"
			? metadataCache.getFileCache(noteFile)
			: null;
		let links = Array.isArray(cache?.embeds)
			? cache.embeds.map((embed) => String(embed?.link || "")).filter(Boolean)
			: [];
		if (!links.length && typeof this.app?.vault?.cachedRead === "function") {
			const markdown = await this.app.vault.cachedRead(noteFile);
			links = [
				...[...String(markdown).matchAll(/!\[\[([^\]]+)\]\]/g)]
					.map((match) => String(match[1] || "")),
				...[...String(markdown).matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)]
					.map((match) => {
						const target = String(match[1] || "").trim();
						if (target.startsWith("<") && target.includes(">")) {
							return target.slice(1, target.indexOf(">"));
						}
						return target.split(/\s+["']/u, 1)[0];
					}),
			];
		}
		const seen = new Set<string>();
		const images: TFile[] = [];
		for (const link of links) {
			const file = this.resolveVaultLinkedFile(link, noteFile.path);
			if (!file || !VAULT_IMAGE_MIME_TYPES[path.posix.extname(file.path).toLowerCase()]) continue;
			const key = file.path.toLocaleLowerCase();
			if (seen.has(key)) continue;
			seen.add(key);
			images.push(file);
		}
		return images;
	}

	async resolveQuestionImageAttachments(
		question: string,
		existingAttachments: VaultImageAttachment[] = [],
	): Promise<QuestionImageResolution> {
		const noteFiles = this.extractQuestionNoteFiles(question);
		const existing = normalizeVaultImageAttachments(existingAttachments);
		const seen = new Set(existing.map((attachment) => attachment.path.toLocaleLowerCase()));
		let totalBytes = existing.reduce((sum, attachment) => {
			const file = this.app.vault.getAbstractFileByPath(attachment.path);
			return sum + Number(file instanceof TFile ? file.stat.size : attachment.size || 0);
		}, 0);
		const attachments: VaultImageAttachment[] = [];
		let discoveredCount = 0;
		for (const noteFile of noteFiles) {
			const images = await this.getEmbeddedImageFiles(noteFile);
			for (const file of images) {
				const key = file.path.toLocaleLowerCase();
				if (seen.has(key)) continue;
				seen.add(key);
				discoveredCount += 1;
				const size = Number(file.stat?.size || 0);
				if (size > MAX_VAULT_IMAGE_BYTES) continue;
				if (existing.length + attachments.length >= MAX_QUERY_IMAGE_ATTACHMENTS) continue;
				if (totalBytes + size > MAX_QUERY_IMAGE_TOTAL_BYTES) continue;
				const attachment = normalizeVaultImageAttachment({
					path: file.path,
					name: file.name,
					size,
					sourceNotePath: noteFile.path,
				});
				if (!attachment) continue;
				attachments.push(attachment);
				totalBytes += size;
			}
		}
		return {
			attachments,
			notePaths: noteFiles.map((file) => file.path),
			discoveredCount,
			totalBytes,
		};
	}

	buildVaultImageReferenceIndex(
		imageFiles: TFile[] = [],
	): Map<string, VaultImageReference[]> {
		const normalizeVaultPath = (value: unknown): string => normalizePath(
			String(value || "").trim().replace(/\\/g, "/").replace(/^\/+/, ""),
		);
		const imagePaths = new Set(
			imageFiles
				.map((file) => normalizeVaultPath(file?.path))
				.filter(Boolean),
		);
		const referenceMaps = new Map<string, Map<string, VaultImageReference>>(
			[...imagePaths].map((imagePath) => [
				imagePath,
				new Map<string, VaultImageReference>(),
			]),
		);
		const metadataCache = this.app?.metadataCache;
		const addReference = (
			imagePathValue: unknown,
			notePathValue: unknown,
			countValue: unknown = 1,
		): void => {
			const imagePath = normalizeVaultPath(imagePathValue);
			const notePath = normalizeVaultPath(notePathValue);
			if (!imagePaths.has(imagePath) || !notePath.toLowerCase().endsWith(".md")) return;
			const noteFile = this.app.vault.getAbstractFileByPath(notePath);
			const frontmatter = noteFile instanceof TFile
				? metadataCache.getFileCache(noteFile)?.frontmatter
				: null;
			const title = String(
				frontmatter?.title_zh
				|| frontmatter?.title
				|| (noteFile instanceof TFile ? noteFile.basename : "")
				|| path.posix.basename(notePath, ".md"),
			).trim();
			const count = Math.max(1, Number(countValue) || 1);
			const references = referenceMaps.get(imagePath);
			if (!references) return;
			const current = references.get(notePath);
			references.set(notePath, {
				path: notePath,
				title: title || path.posix.basename(notePath, ".md"),
				count: Math.max(current?.count || 0, count),
			});
		};

		for (const [notePath, targets] of Object.entries(metadataCache?.resolvedLinks || {})) {
			for (const [targetPath, count] of Object.entries(targets || {})) {
				addReference(targetPath, notePath, count);
			}
		}

		if (typeof this.app?.vault?.getMarkdownFiles === "function") {
			for (const noteFile of this.app.vault.getMarkdownFiles()) {
				const embeds = typeof metadataCache?.getFileCache === "function"
					? metadataCache.getFileCache(noteFile)?.embeds || []
					: [];
				const embedCounts = new Map<string, number>();
				for (const embed of embeds) {
					const targetFile = typeof metadataCache?.getFirstLinkpathDest === "function"
						? metadataCache.getFirstLinkpathDest(embed?.link || "", noteFile.path)
						: null;
					const targetPath = normalizeVaultPath(targetFile?.path);
					if (!imagePaths.has(targetPath)) continue;
					embedCounts.set(targetPath, (embedCounts.get(targetPath) || 0) + 1);
				}
				for (const [targetPath, count] of embedCounts) {
					addReference(targetPath, noteFile.path, count);
				}
			}
		}

		return new Map(
			[...referenceMaps].map(([imagePath, references]) => [
				imagePath,
				[...references.values()].sort((a, b) => {
					return a.title.localeCompare(b.title, "zh-CN") || a.path.localeCompare(b.path);
				}),
			]),
		);
	}

	async readVaultImageData(attachment: VaultImageAttachment): Promise<VaultImageData> {
		const normalized = normalizeVaultImageAttachment(attachment);
		if (!normalized) {
			throw new ProviderConnectionError(
				"attachment",
				"仅支持 Vault 内的 PNG、JPEG 和 WebP 图片",
			);
		}
		if (normalized.path.split("/").includes("..")) {
			throw new ProviderConnectionError("attachment", "图片路径超出当前 Vault");
		}
		const file = this.app?.vault?.getAbstractFileByPath?.(normalized.path);
		if (!(file instanceof TFile)) {
			throw new ProviderConnectionError(
				"attachment",
				`图片不存在于当前 Vault：${normalized.path}`,
			);
		}
		if (!normalized.mimeType) {
			throw new ProviderConnectionError("attachment", "图片格式不受支持");
		}
		const declaredSize = Number(file.stat?.size) || 0;
		if (declaredSize > MAX_VAULT_IMAGE_BYTES) {
			throw new ProviderConnectionError(
				"attachment",
				`图片超过 ${(MAX_VAULT_IMAGE_BYTES / 1024 / 1024).toFixed(0)} MiB 上限`,
			);
		}
		const bytes = await this.app.vault.readBinary(file);
		// stat.size can be stale when the file changed on disk; enforce the
		// limit against the bytes actually read and report the actual size.
		const actualSize = Number(bytes?.byteLength) || 0;
		if (actualSize > MAX_VAULT_IMAGE_BYTES) {
			throw new ProviderConnectionError(
				"attachment",
				`图片超过 ${(MAX_VAULT_IMAGE_BYTES / 1024 / 1024).toFixed(0)} MiB 上限`,
			);
		}
		return {
			attachment: { ...normalized, size: actualSize },
			content: {
				type: "image_url",
				image_url: {
					url: `data:${normalized.mimeType};base64,${Buffer.from(bytes).toString("base64")}`,
				},
			},
		};
	}

	async buildDirectQueryMessages(
		question: string,
		priorMessages: QueryMessage[],
		evidence: VaultEvidencePacket[],
		attachments: VaultImageAttachment[] = [],
	): Promise<ChatMessage[]> {
		return this.directQueryService.buildMessages(
			question,
			priorMessages,
			evidence,
			attachments,
		);
	}

	runVaultAction(
		runId: string,
		action: DashboardAction,
		input: string,
		executionConfig: ExecutionConfig | null = null,
		hooks: DashboardProcessHooks = {},
	): Promise<DashboardProcessResult> {
		const registered = ACTION_BY_ID.get(action.id);
		if (!registered || !registered.enabled) {
			return Promise.reject(new Error(`操作尚未启用：${action.label}`));
		}
		if (action.id === "vault-lint") {
			return new VaultLintService(this.app).run(hooks).then(({ report, result }) => {
				this.latestLintReport = report;
				return result;
			});
		}
		const effectiveConfig = executionConfig
			? {
				...executionConfig,
				reasoningEffort: executionConfig.reasoningEffort
					|| (
						executionConfig.backend === "claude-code"
							? this.settings.claudeReasoningEffort
							: executionConfig.backend === "opencode"
								? this.settings.openCodeReasoningEffort
								: ""
					),
				serviceTier: executionConfig.serviceTier || (executionConfig.backend === "codex-cli" ? "inherit" : "default"),
			} as CodexExecutionConfig
			: this.resolveActionExecutionConfig(action);
		const backendId: CliBackendId = effectiveConfig.backend === "claude-code"
			? "claude-code"
			: effectiveConfig.backend === "opencode"
				? "opencode"
				: "codex-cli";
		const stageWriteAllowed = backendId !== "codex-cli"
			&& ["code-analysis", "synthesis"].includes(action.id);
		if (action.writes && backendId !== "codex-cli" && !stageWriteAllowed) {
			return Promise.reject(
				new Error(`${getCliBackendLabel(backendId)} 当前仅开放“代码分析”和“批注归档”的阶段所有权写入`),
			);
		}
		const runtime = this.checkRuntime(action, backendId);
		if (!runtime.ready) {
			return Promise.reject(new Error(runtime.message));
		}
		return this.processExecution.runVaultAction({
			runId,
			action,
			input,
			executionConfig: effectiveConfig,
			settings: this.settings,
			hooks: action.id === "paper-ingest" ? { ...hooks, onEvent: event => {
				if (event.type === "status" && event.status !== "done" && event.status !== "failed" && event.stage !== "stopped") {
					this.updateIngestProgress(runId, { steps: ["cli"], stage: "cli", detail: event.label || "正在执行，等待 CLI 阶段回报", waiting: event.status === "waiting" });
				}
				hooks.onEvent?.(event);
			} } : hooks,
		});
	}

	stopVaultAction(runId: string): boolean {
		if (this.agentLoopService.stop(runId)) return true;
		return this.processExecution.stopVaultAction(runId);
	}

	/**
	 * Single stop entry for any task run: resolves ownership by asking each
	 * executor in turn instead of inferring from executionConfig.backend.
	 */
	stopTaskRun(runId: string): boolean {
		if (this.jatsWikiService?.stop(runId)) return true;
		if (this.acquisitionServices.get("production")?.get(runId)) return this.acquisitionServices.get("production")!.stop(runId);
		if (this.agentLoopService.stop(runId)) return true;
		if (this.directQueryService.stop(runId)) return true;
		return this.processExecution.stopVaultAction(runId);
	}

	requestVaultActionStop(runId: string): boolean {
		return this.processExecution.requestVaultActionStop(runId);
	}

	stopDirectVaultQuery(runId: string): boolean {
		return this.directQueryService.stop(runId);
	}

	isVaultActionProcessActive(runId: string): boolean {
		return this.processExecution.isVaultActionProcessActive(runId);
	}

	isQueryExecutionActive(runId: string, backendId = "codex-cli"): boolean {
		if (!isCliBackendId(backendId)) {
			return this.directQueryService.isActive(runId);
		}
		return this.isVaultActionProcessActive(runId);
	}

	private readerSettingsTab?: AgentDashboardSettingTab;
	openModelSettings(_context: "annotations" | "reading" | "query" | "topic", onReturn?: () => void): void {
		const settings = (this.app as typeof this.app & {setting?:{open():void;openTabById(id:string):void}}).setting;
		if (!settings || !this.readerSettingsTab) { new Notice("请在插件设置中打开「AI 与模型」"); onReturn?.(); return; }
		settings.open();settings.openTabById(this.manifest.id);
		this.readerSettingsTab.openConnection(onReturn);
	}
	async openLibraryAttention(): Promise<void> {
		await this.activatePaperLibrary();
		const view = this.app.workspace.getLeavesOfType(PAPER_LIBRARY_VIEW_TYPE)[0]?.view;
		if (view instanceof PaperLibraryView) view.revealAttention();
	}
	async openMaintenanceAction(id: "vault-lint" | "okf-export"): Promise<void> {
		const action = ACTION_BY_ID.get(id);
		if (!action) return;
		(this.app as typeof this.app & { setting?: { close(): void } }).setting?.close();
		await this.activateDashboardView();
		const view = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0]?.view;
		if (view instanceof DashboardView) view.openAction(action);
	}

	async activateDashboardView(): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
		const leaf = existing || this.app.workspace.getRightLeaf(false) || this.app.workspace.getLeaf(true);
		if (!existing) {
			await leaf.setViewState({ type: VIEW_TYPE, active: true });
		}
		await this.app.workspace.revealLeaf(leaf);
	}

	getReadingWorkspace(): ReadingWorkspaceService {
		if (this.readingWorkspace === null) throw new Error("阅读工作区已关闭");
		if (!this.readingWorkspace) {
			const adapter = this.app.vault.adapter;
			if (!(adapter instanceof FileSystemAdapter)) throw new Error("交互深读需要桌面文件系统");
			this.readingWorkspace = new ReadingWorkspaceService(this.app, adapter.getBasePath(), this.readingPluginDirectory());
			this.readingEngine = new ReadingEngine(this.readingWorkspace, session => session.source.kind === "code" ? this.createReadingBackend(session) : this.createPaperBackend(session.backend), async (query, context) => {
				const root = noteDirectory(this.app);
				const roots = [...new Set(["wiki", root])];
				const prefixes = roots.flatMap(dir => KNOWLEDGE_FOLDERS.map(folder => dir + "/" + folder));
				const identityQuery = context?.question || query;
				const hasDoi = queryDois(identityQuery).length > 0;
				context?.signal.throwIfAborted();
				const paperPaths = context ? currentPaperScope(this.app, context.question, context.source, hasDoi) : undefined;
				if (paperPaths?.length === 0) return { evidence: [], label: "本文来源笔记", warnings: ["无法唯一确定本文的来源笔记，未扩大到其他论文"] };
				const trace = this.settings.knowledgeRetrievalMode === "lexical" && !hasDoi && paperPaths === undefined
					? await this.getLexicalRetriever().retrieve(query, [], { allowedPrefixes: prefixes })
					: knowledgeTrace(await this.searchKnowledge(query, { identityQuery, paperPaths, signal: context?.signal, limit: 4 }));
				const evidence = (await this.readVaultEvidencePacket(trace)).filter(item => inKnowledgeScope(item.path, root) && (!paperPaths || paperPaths.includes(item.path)));
				const warnings = [...((trace as RetrievalTrace).knowledge?.warnings ?? [])];
				if (paperPaths && !evidence.length) warnings.push("本文来源笔记中没有可用的匹配片段，未扩大到其他论文");
				return { evidence: evidence.slice(0, 4).map((item) => ({ id: "vault-" + readingHash(item.path).slice(0, 12), kind: "vault" as const,
					path: item.path, label: item.path.split("/").slice(-1)[0], text: item.content.slice(0, 6000), role: item.role, heading: item.heading, origins: item.origins, sourceHash: item.hash, start: item.start, end: item.end })),
					label: String(trace.retrieval_label || "关键词检索"), warnings };
			});
		}
		return this.readingWorkspace;
	}
	getReadingEngine(): ReadingEngine { this.getReadingWorkspace(); return this.readingEngine!; }
	paperProfileId(id?: string, annotation = false): string { return resolvePaperProfileId(this.settings, id, annotation); }
	createPaperBackend(id?: string, options?: { model?: string; gpt?: import("./types/contracts").ProviderChatRequest["gptAnnotation"]; annotation?: boolean }): DirectReadingBackend {
		const profile = this.getProviderProfile(this.paperProfileId(id, options?.annotation));
		if (!profile?.lastTest?.ok) throw new Error("请选择已通过连接测试的论文阅读 API。历史回答已保留。");
		const model = options?.model || profile.model;
		const config = { ...profile, model };
		const gpt = options?.gpt || (config.type === "openai" && supportsGptAnnotations(model) ? gptAnnotationRequest(model, "context") : undefined);
		return new DirectReadingBackend(this.createLLMProvider(config), profile.name, model, profile.lastTest.streamingVerified === true, supportsReadingSchema(config), () => this.resolveWebSearchBackend(config), profile.id, gpt);
	}
	createReadingBackend(session: Pick<ReadingSession, "backend" | "model">, streaming = true): ReadingBackend {
		if (session.backend === "codex-cli") return new CodexReadingBackend(this.settings.codexExecutable, session.model || (this.settings.codexFollowDefaults ? "" : this.settings.codexModel), this.readingPluginDirectory());
		const profile = this.getProviderProfile(session.backend); if (!profile || profile.lastTest?.ok !== true) throw new Error("请选择已通过连接测试的模型接口");
		return new DirectReadingBackend(this.createLLMProvider({ ...profile, timeoutSeconds: 120 }), profile.name, profile.model, streaming && profile.lastTest.streamingVerified === true, supportsReadingSchema(profile), () => this.resolveWebSearchBackend(profile), profile.id);
	}
	activateReadingWorkspace(entry?: import("./reading/entry").ReadingEntry): Promise<void> {
		const operation = this.readingOpenings.then(async () => {
			const service = this.getReadingWorkspace(); await service.ready();
			if (entry?.sessionId) service.repository.get(entry.sessionId);
			const domain = readingEntryDomain(entry, service.repository.sessions.values());
			const leaves = this.app.workspace.getLeavesOfType(READING_VIEW_TYPE); for (const leaf of leaves) await leaf.loadIfDeferred();
			const existing = leaves.find(leaf => leaf.view instanceof ReadingWorkspaceView && leaf.view.getReadingDomain() === domain);
			const leaf = existing || this.app.workspace.getLeaf("tab");
			if (!existing || entry?.sessionId) await leaf.setViewState({ type: READING_VIEW_TYPE, state: { domain, ...(entry?.sessionId ? { sessionId: entry.sessionId } : {}) }, active: true });
			await this.app.workspace.revealLeaf(leaf);
			if (leaf.view instanceof ReadingWorkspaceView && entry?.source) leaf.view.openSource(entry);
		}); this.readingOpenings = operation.catch(() => undefined); return operation;
	}
	async runClassicReading(input: string, overrides: ExecutionOverrides, options: DashboardActionOptions, actionId: "pdf-xray" | "code-analysis" = "pdf-xray"): Promise<void> {
		const action = ACTION_BY_ID.get(actionId)!;
		const execution = this.resolveCliActionExecutionConfig(action, actionId === "code-analysis" && (overrides.backend === "claude-code" || overrides.backend === "opencode") ? overrides.backend : "codex-cli", overrides);
		const run = await this.startTaskRun(action, input.slice(0, 160), execution);
		try {
			const result = await this.runVaultAction(run.id, action, serializeActionRequest(action, input, options), execution);
			await this.finishTaskRun(run.id, { status: result.exitCode === 0 ? "done" : "failed", output: result.stdout, error: result.stderr, exitCode: result.exitCode });
			new Notice(action.label + (result.exitCode === 0 ? "已完成，可在控制台查看" : "失败，请查看控制台任务"));
		} catch (error) { await this.finishTaskRun(run.id, { status: "failed", error: String(error) }); throw error; }
	}
	async openFinderCitation(params: Record<string,string>): Promise<void> {
		await this.resolveFinderCitation(params, true);
	}
	async verifyTopicPassage(passage: TopicPassage): Promise<void> {
		const { source, digest, page, at, quote } = passage;
		await this.resolveFinderCitation({ source, digest, ...(page ? { page: String(page) } : { at: at ?? "" }) }, false, quote);
	}
	private async resolveFinderCitation(params: Record<string,string>, open: boolean, quote?: string): Promise<void> {
		const { source, digest } = params;
		if (!source || !/^[a-f0-9]{64}$/.test(digest)) throw new Error("引文位置无效");
		if (!parseTopicFileRef("file:" + source) || isAnnotationFile(this.app, source)) throw new Error("引文路径无效");
		const file = this.app.vault.getAbstractFileByPath(source);
		const clipped = !(file instanceof TFile) && isClipperPath(source);
		if (/\.pdf$/i.test(source)) {
			const page = Number(params.page);
			if (!Number.isSafeInteger(page) || page < 1) throw new Error("PDF 引文页码无效");
			let pdfPath = source;
			if (clipped) {
				const [, key, ...relative] = source.split("/");
				const paper = await clipperDirectory(this.app)?.paper(key);
				if (!paper) throw new Error("PDF 原文已缺失");
				pdfPath = [paper.folder, ...relative].filter(Boolean).join("/");
			}
			if (readingHash(await readPdfBytes(this.app, pdfPath)) !== digest) throw new Error("PDF 版本已变化，请重新检索");
			if (open) await this.app.workspace.openLinkText(pdfPath + "#page=" + page, "", true);
			return;
		}
		const offset = Number(params.at);
		if (!Number.isSafeInteger(offset) || offset < 0) throw new Error("引文位置无效");
		const text = clipped ? await clipperDirectory(this.app)?.text(source) : file instanceof TFile ? await this.app.vault.read(file) : null;
		if (file instanceof TFile && (file.path !== source || this.app.vault.getAbstractFileByPath(source) !== file)) throw new Error("文献在读取时已移动或替换，请重新查找引文");
		if (!text || offset >= text.length || readingHash(text) !== digest) throw new Error("文献版本已变化或来源缺失，请重新查找引文");
		if (quote !== undefined && !text.startsWith(quote, offset)) throw new Error("起始选段与原文位置不一致");
		if (!open) return;
		if (clipped) {
			const view = await this.openClippedPaper(source.split("/")[1]);
			await view.revealOffset(offset, source.endsWith("zh-CN.md") ? "zh-CN" : "en");
		} else if (file instanceof TFile) await this.app.workspace.getLeaf("tab").openFile(file, { eState: { line: text.slice(0, offset).split("\n").length - 1 } });
	}
	async activateQueryWikiView(initialQuestion = ""): Promise<void> {
		await this.activateLearningSpace({ kind: "topic", subject: initialQuestion, materials: { mode: "vault", papers: [] } });
	}
	async openVaultAnswer(initialQuestion = ""): Promise<void> {
		const existing = this.app.workspace.getLeavesOfType(QUERY_WIKI_VIEW_TYPE)[0];
		const leaf = existing || this.app.workspace.getRightLeaf(false) || this.app.workspace.getLeaf(true);
		if (!existing) {
			await leaf.setViewState({ type: QUERY_WIKI_VIEW_TYPE, active: true });
		}
		if (leaf.view instanceof QueryWikiView) {
			leaf.view.setInitialQuestion(initialQuestion);
		}
		await this.app.workspace.revealLeaf(leaf);
	}

	isMineruArticleFile(file: unknown): file is TFile {
		return file instanceof TFile
			&& file.extension === "md"
			&& /^papers\/[^/]+\/article\.md$/i.test(normalizePath(file.path));
	}

	isConfiguredReaderMarkdownFile(file: unknown): file is TFile {
		if (!(file instanceof TFile) || file.extension !== "md") return false;
		const filePath = normalizePath(file.path).toLowerCase();
		return this.settings.readerMarkdownFolders.some((folder) => {
			const root = normalizePath(folder).replace(/\/$/, "").toLowerCase();
			return Boolean(root) && filePath.startsWith(`${root}/`);
		});
	}

	isReaderDocumentFile(file: unknown): file is TFile {
		return file instanceof TFile && file.extension.toLowerCase() === "md";
	}
	addReadingModeMenu(menu: Menu, path: string, leaf?: WorkspaceLeaf): void {
		menu.addItem(item => item.setTitle("选择阅读方式…").setIcon("columns-2").setSection("research-reader").onClick(() => this.chooseSplitReading(path, leaf)));
		if (isAnnotationFile(this.app, path)) return;
		menu.addItem(item => item.setTitle("带读本文").setIcon("book-open").setSection("research-reader").onClick(() => { void this.activateReadingWorkspace(paperGuideEntry(path)).catch(error => new Notice(String(error))); }));
		menu.addItem(item => item.setTitle("主题学习（可跨篇提问）").setIcon("network").setSection("research-reader").onClick(() => { void this.startTopicFromSource(path).catch(error => new Notice(String(error))); }));
	}
	chooseSplitReading(path: string, leaf?: WorkspaceLeaf): void {
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile) || !["md", "pdf"].includes(file.extension.toLowerCase())) { new Notice("请选择知识库内的 Markdown 或 PDF 文件"); return; }
		new ReadingModePicker(this.app, file, choice => {
			if (this.app.vault.getAbstractFileByPath(path) !== file) { new Notice("当前文件已移动或缺失，请重新选择"); return; }
			void this.startSplitReading(file, choice, leaf).catch(error => new Notice(String(error instanceof Error ? error.message : error)));
		}).open();
	}
	private async startSplitReading(file: TFile, choice: ReadingChoice, leaf?: WorkspaceLeaf): Promise<void> {
		if (choice === "figures") {
			await this.activateMineruReaderView(file.path, leaf);
			const reader = this.mineruReaderLeaf(file.path)?.view;
			if (reader instanceof MineruReaderView) {
				await reader.setState({ ...reader.getState(), bilingual: false, mode: "visuals" }, { history: false });
				reader.rememberLayout();
			}
			return;
		}
		const extension = choice === "md-pdf" && file.extension.toLowerCase() === "md" ? "pdf" : "md";
		const bilingual = choice === "bilingual" ? await chooseBilingualReadingFile(this.app, file.path) : undefined;
		const second = choice === "bilingual" ? bilingual?.file : await chooseReadingFile(this.app, extension, file.path, "选择 " + extension.toUpperCase()); if (!second) return;
		if (this.app.vault.getAbstractFileByPath(file.path) !== file || this.app.vault.getAbstractFileByPath(second.path) !== second) throw new Error("文件在选择期间已移动或缺失，请重新选择");
		const { left, right } = bilingual ? bilingualFileOrder(file.path, second.path, bilingual.currentLanguage) : file.extension.toLowerCase() === "pdf" ? { left: second.path, right: file.path } : { left: file.path, right: second.path };
		const position = this.resumePaperPosition(file, leaf || this.app.workspace.activeLeaf);
		await this.openManualSplit({
			mode: choice === "md-pdf" ? "md-pdf" : "bilingual", left, right, entry: file.path,
			linked: this.settings.mineruReaderBilingualLinked, ratio: this.settings.mineruReaderBilingualSplitRatio,
			markdownProgress: 0, markdownLine: position.line, pdfPage: position.page ?? 1, pdfProgress: 0, pdfZoom: this.settings.mineruReaderPdfZoom,
		}, leaf);
	}
	async openManualSplit(state: ManualSplitState, preferredLeaf?: WorkspaceLeaf): Promise<ManualSplitReaderView> {
		const normalized = normalizeManualSplit(state);
		for (const path of [normalized.left, normalized.right]) if (!(this.app.vault.getAbstractFileByPath(path) instanceof TFile)) throw new Error("所选文件已缺失：" + path);
		const leaf = preferredLeaf || this.app.workspace.getLeaf("tab");
		await this.app.workspace.revealLeaf(leaf);
		await leaf.setViewState({ type: MANUAL_SPLIT_VIEW_TYPE, state: { ...normalized }, active: true });
		await this.app.workspace.revealLeaf(leaf); this.app.workspace.requestSaveLayout();
		if (!(leaf.view instanceof ManualSplitReaderView)) throw new Error("双栏阅读器未打开");
		this.rememberPaperSplit(normalizeManualSplit(leaf.view.getState()));
		return leaf.view;
	}
	async openSplitSource(path: string, leaf: WorkspaceLeaf): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(path); if (!(file instanceof TFile)) { new Notice("原文件已缺失，请从双栏顶部更换文件"); return; }
		await this.openSinglePaperFile(file, leaf);
	}

	async openReadingEvidence(articlePath: string, page?: number, blockId?: string, offset?: number): Promise<void> {
		if (isClipperPath(articlePath)) {
			const view = await this.openClippedPaper(articlePath.split("/")[1]); if (offset !== undefined) await view.revealOffset(offset, articlePath.endsWith("zh-CN.md") ? "zh-CN" : "en"); return;
		}
		if (offset !== undefined && !page && !blockId) {
			const file = this.app.vault.getAbstractFileByPath(articlePath);
			if (!(file instanceof TFile) || file.extension !== "md") throw new Error("无法定位 Markdown 原文");
			const content = await this.app.vault.read(file);
			if (offset < 0 || offset >= content.length) throw new Error("原文位置已变化");
			const workspace = this.app.workspace;
			const current = workspace.activeLeaf;
			const matches = (leaf: WorkspaceLeaf | null) => leaf?.view instanceof MarkdownView && leaf.view.file?.path === articlePath;
			const leaf = current && matches(current) ? current : workspace.getLeavesOfType("markdown").find(matches) || workspace.getLeaf("tab");
			await leaf.openFile(file, { eState: { line: content.slice(0, offset).split("\n").length - 1 } });
			await workspace.revealLeaf(leaf);
			workspace.setActiveLeaf(leaf, { focus: true });
			return;
		}
		await this.activateMineruReaderView(articlePath);
		const view = this.mineruReaderLeaf(articlePath)?.view;
		if (view instanceof MineruReaderView && page) {
			view.revealReadingPage(page);
		}
		if (view instanceof MineruReaderView && blockId) view.revealReadingBlock(blockId);
	}
	async activateMineruReaderView(articlePath = "", preferredLeaf?: WorkspaceLeaf): Promise<void> {
		const contextFile = this.app.workspace.getActiveFile() || this.lastContextFile;
		const resolvedPath = normalizePath(
			articlePath || (this.isReaderDocumentFile(contextFile) ? contextFile.path : ""),
		);
		const activation = this.mineruReaderActivationQueue.then(
			() => this.activateMineruReaderViewOnce(resolvedPath, preferredLeaf),
		);
		this.mineruReaderActivationQueue = activation.catch(() => undefined);
		await activation;
	}

	private async activateMineruReaderViewOnce(
		resolvedPath: string,
		preferredLeaf?: WorkspaceLeaf,
	): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(resolvedPath);
		if (!this.isReaderDocumentFile(file)) {
			new Notice("请先选择已配置目录中的 Markdown 文档");
			return;
		}
		const existing = this.mineruReaderLeaf(file.path);
		if (existing) {
			await existing.loadIfDeferred();
			await this.app.workspace.revealLeaf(existing);
			return;
		}
		const state = preferredLeaf?.getViewState().state;
		const preferredPath = state?.articlePath || state?.file || state?.entry;
		const leaf = preferredLeaf && (!preferredPath || preferredPath === file.path) ? preferredLeaf : this.app.workspace.getLeaf("tab");
		// Markdown rendering can wait for visibility, including in a newly created tab.
		await this.app.workspace.revealLeaf(leaf);
		await leaf.setViewState({ type: MINERU_READER_VIEW_TYPE, active: true, state: { articlePath: file.path } });
		await this.app.workspace.revealLeaf(leaf);
	}

	async openReaderSourceMarkdown(articlePath: string): Promise<void> {
		const normalizedPath = normalizePath(articlePath);
		const file = this.app.vault.getAbstractFileByPath(normalizedPath);
		if (!(file instanceof TFile)) return;
		await this.openSourceMarkdownFile(file);
	}

	private async openSourceMarkdownFile(file: TFile, mode: boolean | "source" | "preview" = false): Promise<WorkspaceLeaf> {
		const normalizedPath = normalizePath(file.path);
		this.readerAutoOpenBypass.add(normalizedPath);
		try {
			const leaf = this.app.workspace.getLeaf("tab");
			await leaf.openFile(file, mode ? { active: true, state: { mode: mode === true ? "source" : mode } } : undefined);
			return leaf;
		} finally {
			window.setTimeout(() => this.readerAutoOpenBypass.delete(normalizedPath), 1000);
		}
	}

	private mineruReaderLeaf(path: string): WorkspaceLeaf | undefined {
		const leaves = this.app.workspace.getLeavesOfType(MINERU_READER_VIEW_TYPE);
		const matches = (leaf: WorkspaceLeaf) => leaf.getViewState().state?.articlePath === path;
		const active = this.app.workspace.activeLeaf;
		return active && leaves.includes(active) && matches(active) ? active : leaves.find(matches);
	}

	getMineruArticlePath(run: TaskRun): string {
		if (run.actionId !== "paper-ingest") return "";
		const normalized = `${run.output}\n${run.summary}`.replace(/\\\\|\\/g, "/");
		const direct = /(?:^|[\s"'])(?:knowledge-base\/)?(papers\/[A-Za-z0-9._-]+\/article\.md)(?=$|[\s"'}\]])/im.exec(normalized)?.[1];
		if (direct && this.isMineruArticleFile(this.app.vault.getAbstractFileByPath(normalizePath(direct)))) {
			return normalizePath(direct);
		}
		const packageMatch = /(?:^|\/)(?:knowledge-base\/)?papers\/([A-Za-z0-9._-]+)(?=$|[\s"'}\]])/im.exec(normalized);
		if (!packageMatch) return "";
		const candidate = normalizePath(`papers/${packageMatch[1]}/article.md`);
		return this.isMineruArticleFile(this.app.vault.getAbstractFileByPath(candidate)) ? candidate : "";
	}
};
