/** A topic can start from a passage without becoming a document reading session. */
export interface TopicIntent {
	topic: string;
	goal: string;
	background: string;
}
export interface TopicModule {
	id: string;
	title: string;
	question: string;
	objective: string;
	prerequisites: string[];
}
export interface TopicPlan { version: 1; modules: TopicModule[]; }
/** index refers to the saved materials list and stays local. */
export interface TopicPlanPaper { index: number; title: string; abstract?: string; sections?: string[] }
export interface TopicPlanPreview { paper?: TopicPlanPaper; note: string }
export type TopicPlanOrigin = { kind: "user" } | { kind: "model-knowledge"; provider: string; model: string }
	| { kind: "selected-papers"; provider: string; model: string; papers: TopicPlanPaper[] };
export interface TopicSession {
	materials?: import("./materials").TopicMaterials;
	passage?: import("../learning/entry").TopicPassage;
	version: 1;
	kind: "topic-learning";
	id: string;
	intent: TopicIntent;
	evidencePolicy: "general-knowledge" | "per-question";
	createdAt: string;
	updatedAt: string;
	plan?: TopicPlan;
	planOrigin?: TopicPlanOrigin;
	confirmation?: { planDigest: string; confirmedAt: string };
}
