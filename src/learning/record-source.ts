import { isTopicExportPath } from "../topic-learning/export-path";
import { isAnswerExcerptPath } from "./answer-excerpt-path";
import { isQaNote } from "../runtime/library-directories";

export function isReadingQaPath(path: string, root = "wiki"): boolean {
	return isQaNote(path, root) && !isTopicExportPath(path) && !isAnswerExcerptPath(path);
}

/** Exported answers can be moved or read before Obsidian has indexed their frontmatter. */
export function isLearningRecord(path: string, cachedType?: unknown, raw?: string): boolean {
	if (isTopicExportPath(path) || isAnswerExcerptPath(path)) return true;
	if (cachedType === "topic-learning-record" || cachedType === "learning-answer-excerpt" || cachedType === "qa") return true;
	const header = raw && /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw)?.[1];
	return !!header && /^type:[ \t]*["']?(?:topic-learning-record|learning-answer-excerpt|qa)["']?[ \t]*(?:#.*)?\r?$/m.test(header);
}
