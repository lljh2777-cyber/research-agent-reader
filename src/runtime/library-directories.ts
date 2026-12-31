export interface LibraryDirectories { papers: string; notes: string }
const configured = new WeakMap<object, LibraryDirectories>();
export function libraryFolder(input: unknown): string {
	if (typeof input !== "string") throw new Error("请填写库内相对目录");
	const name = input.trim().replace(/\\/g, "/");
	if (name.length > 240 || name.split("/").some(part => !part || part.startsWith(".") || /[:*?"<>|\x00-\x1f]/.test(part) || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error("目录必须是有效的库内相对路径");
	return name;
}
export function libraryDirectories(value: unknown): LibraryDirectories {
	const item = value as Partial<LibraryDirectories> | null;
	const papers = libraryFolder(item?.papers), notes = libraryFolder(item?.notes);
	const within = (a: string, b: string) => (a.toLowerCase() + "/").startsWith(b.toLowerCase() + "/");
	if (within(papers, notes) || within(notes, papers)) throw new Error("文献目录与笔记目录需要分别指定，不能互相包含");
	return { papers, notes };
}
export function setLibraryDirectories(app: object, dirs?: LibraryDirectories): void {
	if (dirs) configured.set(app, libraryDirectories(dirs));
	else configured.delete(app);
}
export function noteDirectory(app: object): string { return configured.get(app)?.notes || "wiki"; }
export function assertNoteDirectory(app: object, expected = "wiki"): void {
	if (expected !== noteDirectory(app)) throw new Error("笔记目录已切换，请重新预览");
}
export function isQaNote(path: string, root = "wiki"): boolean {
	return (path.startsWith(root + "/qa/") || path.startsWith("wiki/qa/")) && path.endsWith(".md")
		&& !/[\\[\]|#<>:\r\n]/.test(path) && !path.split("/").some(part => !part || part.startsWith("."));
}
export function folderChain(path: string): string[] {
	const parts = path.split("/");
	return parts.map((_, i) => parts.slice(0, i + 1).join("/"));
}
export function annotationDirectory(app: object): string { return noteDirectory(app) + "/annotations"; }
export function articleAnnotationNames(source: string): [string, string] {
	return [source + ".annotations.md", source + ".批注.md"];
}
export function isArticleAnnotationPath(file: string): boolean {
	return /\.(?:md|pdf)\.(?:annotations|批注)\.md$/i.test(file);
}
export function isAnnotationFile(app: object, file: string): boolean {
	return isArticleAnnotationPath(file) || file.startsWith(annotationDirectory(app) + "/") || file.startsWith("wiki/annotations/");
}
