import type { App } from "obsidian";
import { child, children, localName, parseXml, xmlText } from "../jats/xml";
import { maskLearningBlocks } from "../learning/curated-block";
import { isLearningRecord } from "../learning/record-source";
import { clipperDirectory, isClipperPath } from "../library/clipper";
import type { LibraryPaper } from "../library/types";
import { MineruPackageLoader } from "../mineru/package-loader";
import { markdownSections, retrievalPassageText } from "../retrieval/chunks";
import { isAnnotationFile } from "../runtime/library-directories";
import { topicPdfText } from "./material-text";
import { topicFileResolver } from "./material-kind";
import { paperRefs, parseMaterials, parseTopicFileRef, type TopicMaterials } from "./materials";
import type { TopicPlanPaper, TopicPlanPreview } from "./types";

const clip = (value: string, size: number) => value.replace(/[\s\x00-\x1f\x7f]+/g, " ").trim().slice(0, size).replace(/[\uD800-\uDBFF]$/, "").trimEnd();
const abstractHeading = /^(?:abstract|摘要|摘\s+要)\s*[:：]?$/i;
function labeledAbstract(raw: string): string {
	const snippet = /(?:^|\n)\s*(?:abstract\b|摘\s*要)[\s:：—-]+([\s\S]{1,1400})/i.exec(raw)?.[1] || "";
	return snippet.split(/\n\s*(?:\n|(?:\d+\.?\s*)?(?:introduction\b|引言|前言|背景))|\bkey\s*words?\b|关键词/i, 1)[0];
}

async function readOutline(app: App, path: string, signal: AbortSignal, mineru: boolean, resolve: ReturnType<typeof topicFileResolver>) {
	if (isAnnotationFile(app, path) || isLearningRecord(path)) throw new Error("非论文资料");
	if (/\.pdf$/i.test(path)) {
		const expected = resolve(path)?.pdfFingerprint;
		const { pages } = await topicPdfText(app, path, signal, (_size, digest) => {
			if (expected && digest !== expected) throw new Error("PDF 已变化，需重新核验");
		}, "first");
		return { title: "", abstract: labeledAbstract(pages[0] || ""), sections: [] };
	}
	const file = app.vault.getFileByPath(path);
	const raw = mineru ? (await new MineruPackageLoader(app, { signal }).load(path)).articleMarkdown
		: file ? await app.vault.cachedRead(file) : isClipperPath(path) ? await clipperDirectory(app)?.text(path) : undefined;
	if (!raw) throw new Error("正文不可读");
	if (/\.xml$/i.test(path)) {
		const article = parseXml(new TextEncoder().encode(raw));
		if (localName(article) !== "article") throw new Error("未识别论文");
		const front = child(article, "front"), meta = front && child(front, "article-meta"), body = child(article, "body");
		const group = meta && child(meta, "title-group");
		return { title: xmlText(group && child(group, "article-title")), abstract: xmlText(meta && child(meta, "abstract")),
			sections: body ? children(body, "sec").map(sec => xmlText(child(sec, "title"))) : [] };
	}
	const metadata = file && app.metadataCache?.getFileCache?.(file)?.frontmatter;
	if (!/\.md$/i.test(path) || isLearningRecord(path, metadata?.type, raw)) throw new Error("非论文资料");
	if (resolve(path, raw)?.kind !== "论文原文") return;
	const text = maskLearningBlocks(raw), sections: string[] = [];
	const parts = markdownSections(text);
	const title = typeof metadata?.title === "string" ? metadata.title : /^#[ \t]+([^\r\n]+)/m.exec(text)?.[1] || "";
	let abstract = "";
	for (const { start, end, heading } of parts) {
		const name = heading.split(" / ").pop()!;
		if (abstractHeading.test(name)) abstract ||= text.slice(start, end);
		else if (name && name !== title) sections.push(name);
		if (!abstract && (!heading || heading === title)) abstract = labeledAbstract(text.slice(start, end));
	}
	return { title: abstractHeading.test(title) ? "" : title, abstract: retrievalPassageText(abstract), sections };
}

/** Local preview only. No question search, embeddings, web tools, annotation sidecars or generated notes. */
export async function previewPlanPapers(app: App, library: LibraryPaper[], scope: TopicMaterials, signal: AbortSignal): Promise<TopicPlanPreview[]> {
	const materials = parseMaterials(scope);
	if (materials.mode !== "selected" || !materials.papers.length) throw new Error("请先选择文献");
	const previews: TopicPlanPreview[] = [];
	const resolve = topicFileResolver(app, library);
	for (const [index, ref] of materials.papers.entries()) {
		signal.throwIfAborted();
		const temporary = parseTopicFileRef(ref);
		const matches = temporary ? [] : library.filter(p => paperRefs(p).includes(ref));
		const entry = matches.length === 1 && matches[0].association !== "conflict" ? matches[0] : undefined;
		const sources = entry?.objects.flatMap(o => o.source ? [o.source] : []) || [];
		const source = sources.find(s => s.verification.state === "verified" && s.format !== "pdf")
			|| sources.find(s => s.verification.state === "unverified" && s.format === "mineru")
			|| sources.find(s => s.verification.state === "verified");
		const path = temporary || source?.path;
		const record = entry?.objects.some(o => o.kind === "record");
		let title = clip(entry?.title || "", 300);
		if (!path) {
			previews.push(record && title ? { paper: { index, title }, note: "无可用原文，仅提供书目标题" }
				: { note: "未找到可确认的原文或书目，已排除" });
			continue;
		}
		const file = resolve(path);
		if (file?.kind !== "论文原文") {
			previews.push({ note: (file?.kind || "无法确认原文") + "，已排除" });
			continue;
		}
		try {
			const outline = await readOutline(app, path, signal, !!file.mineru, resolve);
			signal.throwIfAborted();
			if (!outline) { previews.push({ note: "知识笔记，已排除" }); continue; }
			title ||= clip(outline.title, 300);
			const fallback = !title;
			title ||= clip(path.split("/").pop()!.replace(/\.[^.]+$/, ""), 300);
			if (!title) throw new Error("标题为空");
			const paper: TopicPlanPaper = { index, title };
			const abstract = clip(outline.abstract, 800);
			const sections = [...new Set(outline.sections.map(s => clip(s, 100)).filter(Boolean))].slice(0, 8);
			if (abstract) paper.abstract = abstract;
			if (sections.length) paper.sections = sections;
			previews.push({ paper, note: [fallback && "标题取自文件名", !abstract && !sections.length && "仅提供标题"].filter(Boolean).join(" · ") });
		} catch {
			signal.throwIfAborted();
			previews.push({ note: "原文读取失败或属于学习记录，已排除" });
		}
	}
	return previews;
}
