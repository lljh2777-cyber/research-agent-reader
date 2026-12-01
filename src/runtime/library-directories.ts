export interface LibraryDirectories { papers: string; notes: string }
const configured = new WeakMap<object, LibraryDirectories>();
export function libraryDirectories(value: unknown): LibraryDirectories {
	const item = value as Partial<LibraryDirectories> | null;
	function folder(input: unknown): string {
		if (typeof input !== "string") throw new Error("请填写库内相对目录");
		const name = input.trim().replace(/\\/g, "/");
		if (name.length > 240 || name.split("/").some(part => !part || part.startsWith(".") || /[:*?"<>|\x00-\x1f]/.test(part) || /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) throw new Error("目录必须是有效的库内相对路径");
		return name;
	}
	const papers = folder(item?.papers), notes = folder(item?.notes);
	const within = (a: string, b: string) => (a.toLowerCase() + "/").startsWith(b.toLowerCase() + "/");
	if (within(papers, notes) || within(notes, papers)) throw new Error("文献目录与笔记目录需要分别指定，不能互相包含");
	return { papers, notes };
}
export function setLibraryDirectories(app: object, dirs?: LibraryDirectories): void {
	if (dirs) configured.set(app, libraryDirectories(dirs));
	else configured.delete(app);
}
export function noteDirectory(app: object): string { return configured.get(app)?.notes || "wiki"; }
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
