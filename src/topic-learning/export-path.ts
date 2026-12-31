export const TOPIC_EXPORT_ROOT = "wiki/qa/topic-learning";
export const isTopicExportPath = (path: string): boolean => /(?:^|\/)qa\/topic-learning\//i.test(path.replace(/\\/g, "/"));

export function isTopicSessionExport(path: string, noteRoot: string, topicId?: string): boolean {
	for (const root of [noteRoot + "/qa/topic-learning/", TOPIC_EXPORT_ROOT + "/"]) {
		if (!path.startsWith(root)) continue;
		const match = /^(t-[a-f0-9-]+)\/[a-f0-9-]+\.md$/.exec(path.slice(root.length));
		if (match && (!topicId || match[1] === topicId)) return true;
	}
	return false;
}
