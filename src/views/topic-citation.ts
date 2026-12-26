import { sentRangeLabel, type TopicCitation, type TopicSentRange } from "../topic-learning/materials";

/** Keep the source intact for navigation while showing where the model's view ended. */
export function renderTopicCitation(root: HTMLElement, cite: TopicCitation, range?: TopicSentRange) {
	const label = sentRangeLabel(cite, range);
	if (label) root.createEl("p", { cls: "rar-study-muted", text: label });
	if (range && (range.start || range.end < cite.text.length)) {
		root.createEl("blockquote", { text: cite.text.slice(range.start, range.end) });
		const full = root.createEl("details");
		full.createEl("summary", { text: "查看本地保留的完整片段" });
		full.createEl("blockquote", { text: cite.text });
	} else root.createEl("blockquote", { text: cite.text });
}
