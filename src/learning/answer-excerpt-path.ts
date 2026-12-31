export const answerExcerptRoot = (root = "wiki"): string => root + "/qa/answer-excerpts";
export const isAnswerExcerptPath = (path: string): boolean => /(?:^|\/)qa\/answer-excerpts\//i.test(path.replace(/\\/g, "/"));
export function validAnswerExcerptPath(path: string, root = "wiki"): boolean {
	const name = path.slice(path.lastIndexOf("/") + 1);
	return /^answer-[a-f0-9]{48}\.md$/.test(name) && (path === answerExcerptRoot(root) + "/" + name || path === answerExcerptRoot() + "/" + name)
		&& !/[\\:*?"<>|\x00-\x1f]/.test(path) && !path.split("/").some(part => !part || part.startsWith(".") || /[. ]$/.test(part));
}
