export interface TopicPassage { source: string; at?: string; page?: number; digest: string; quote: string; }
import type { ReadingEntry } from "../reading/entry";

/** Keep topic routing explicit; a topic must never fall through to a paper session. */
export type TopicLearningEntry = { kind: "topic"; sessionId?: string; route?: string; screen?: "home" | "map" | "route"; subject?: string; contextTitle?: string; materials?: import("../topic-learning/materials").TopicMaterials; origin?: string; passage?: TopicPassage };
export type LearningEntry = { kind: "document"; reading?: ReadingEntry } | TopicLearningEntry;
export function documentLearningEntry(entry: LearningEntry): ReadingEntry | undefined {
	if (entry.kind !== "document") throw new Error("主题入口不能进入资料阅读会话");
	return entry.reading;
}
