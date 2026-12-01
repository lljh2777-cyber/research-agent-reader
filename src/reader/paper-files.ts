import type { LibraryObjectSummary, LibraryPaper } from "../library/types";
import type { MineruReaderViewState } from "../mineru/types";
import type { ManualSplitState } from "./manual-split";
import { readingLanguageHint } from "./reading-file-tree";
import * as path from "node:path";

export function clipperVaultFile(vault: string, root: string, folder: string, filename: string): string | undefined {
	const relative = path.relative(vault, path.join(root, folder, filename));
	if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) return;
	return relative.split(path.sep).join("/");
}

export interface PaperReadingPlace {
	updated: number;
	line?: number;
	page?: number;
	split?: ManualSplitState;
	reference?: MineruReaderViewState;
}

export interface PaperReadingFile {
	path: string;
	label: string;
	item: LibraryObjectSummary;
}

/** One Clipper source can expose two independently readable files. */
export function paperReadingFiles(paper: LibraryPaper): PaperReadingFile[] {
	const files = new Map<string, PaperReadingFile>();
	const add = (item: LibraryObjectSummary, path: string, label: string) => files.set(path, { item, path, label });
	for (const item of paper.objects) {
		const source = item.source;
		if (!source || !source.saved || source.verification.state !== "verified" || !item.capabilities?.openOriginal.available) continue;
		const path = source.path;
		if (source.format === "markdown") {
			if (source.bilingual && path.endsWith("/paper.md")) add(item, path.replace(/paper\.md$/, "paper.zh-CN.md"), "中文 MD");
			const lang = readingLanguageHint(path);
			add(item, path, lang === "zh-CN" ? "中文 MD" : lang === "en" || /(?:^|\/)paper\.md$/i.test(path) ? "英文 MD" : "Markdown");
		} else if (source.format === "pdf") add(item, path, "PDF");
		else if (source.format === "mineru") add(item, path, "MinerU 全文");
		else if (source.format === "jats") add(item, path, "JATS 全文");
	}
	const order = ["中文 MD", "英文 MD", "PDF", "Markdown", "MinerU 全文", "JATS 全文"];
	return [...files.values()].sort((a, b) => order.indexOf(a.label) - order.indexOf(b.label));
}

export function choosePaperReadingFile(files: PaperReadingFile[], lastRead: (path: string) => number, requested?: string): PaperReadingFile | undefined {
	if (requested !== undefined) return files.find(file => file.path === requested);
	return files.reduce<PaperReadingFile | undefined>((best, file) => !best || lastRead(file.path) > lastRead(best.path) ? file : best, undefined);
}
