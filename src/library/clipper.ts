import type { App } from "obsidian";
import { safeVaultFile } from "./vault-paper-files";
import * as path from "node:path";
import { createHash } from "node:crypto";
import { FileSourceStorage } from "../sources/storage";
import { parseAcquisitionInput } from "../fulltext/contracts";
import { articleAnnotationNames } from "../runtime/library-directories";
import type { LibrarySourceObject } from "./types";

export const CLIPPER_PREFIX = "@paper-clipper/";
const articleLimit = 16 * 1024 * 1024;
const digest = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export const isClipperPath = (name: string): boolean => /^@paper-clipper\/[a-f0-9]{64}\//.test(name);
const annotationFilenames = new Set(["paper.md", "paper.zh-CN.md"].flatMap(articleAnnotationNames));
export interface ClippedPaper { key: string; folder: string; title: string; doi: string; englishDigest: string; bilingual: boolean; }
export interface ClipScan { papers: ClippedPaper[]; issues: string[]; }
const providers = new WeakMap<object, ClipperDirectory>();
export function useVaultClippings(app: App): void {
	const root = (app.vault.adapter as { getBasePath?: () => string }).getBasePath?.();
	if (!root) { providers.delete(app); return; }
	providers.set(app, new ClipperDirectory(root, () => app.vault.getMarkdownFiles()
		.filter(file => file.name === "paper.md" && safeVaultFile(file.path)).map(file => file.path)));
}
export function clipperDirectory(app: object): ClipperDirectory | undefined { return providers.get(app); }
export function hasCurrentReadingFile(app: App, source: string): boolean {
	let relative = source;
	if (isClipperPath(source)) {
		const [, key, name, ...rest] = source.split("/");
		const paper = clipperDirectory(app)?.indexedPaper(key);
		if (rest.length || !paper || !["paper.md", "paper.zh-CN.md"].includes(name)) return false;
		relative = path.posix.join(paper.folder, name);
	} else if (path.isAbsolute(source)) {
		const root = (app.vault.adapter as { getBasePath?: () => string }).getBasePath?.();
		if (!root) return false;
		relative = path.relative(root, source).split(path.sep).join("/");
	}
	return safeVaultFile(relative) && !!app.vault.getFileByPath(relative);
}
export function requireClipper(app: object): ClipperDirectory {
	const directory = providers.get(app);
	if (!directory) throw new Error("无法读取当前库的剪藏");
	return directory;
}
export function clipperDoi(value: unknown): string | undefined {
	if (typeof value !== "string" || !value.trim()) return;
	try { const id = parseAcquisitionInput(value); if (id.kind === "doi") return id.value; }
	catch { /* Keep a readable clip discoverable even when its DOI is malformed. */ }
}
export function clipSource(p: ClippedPaper): LibrarySourceObject {
	const location = CLIPPER_PREFIX + p.key + "/paper.md", doi = clipperDoi(p.doi);
	return { kind: "source", id: location, title: p.title, identifiers: doi ? { doi } : {},
		source: { path: location, bilingual: p.bilingual, format: "markdown", saved: true, verification: { state: "verified", fingerprint: p.englishDigest } } };
}

/** Package candidates come from the active vault. All bytes are read relative to its root. */
export class ClipperDirectory {
	private readonly storage: FileSourceStorage;
	private entries?: Map<string, ClippedPaper>;
	constructor(readonly root: string, private readonly originals: () => string[]) { this.storage = new FileSourceStorage(root); }
	async ensureIndex(): Promise<void> { if (!this.entries) await this.scan(); }
	indexedPaper(key: string): ClippedPaper | undefined { return this.entries?.get(key); }
	async scan(signal?: AbortSignal): Promise<ClipScan> {
		const papers: ClippedPaper[] = [], issues: string[] = [];
		const seen = new Set<string>(), duplicates = new Set<string>();
		for (const name of this.originals()) {
			signal?.throwIfAborted();
			if (!safeVaultFile(name) || path.posix.basename(name) !== "paper.md") continue;
			const folder = name.slice(0, -"paper.md".length).replace(/\/$/, "");
			try {
				const paper = await this.inspect(folder);
				if (!paper) continue;
				if (seen.has(paper.key)) { duplicates.add(paper.key); issues.push("多个文件夹对应同一剪藏来源，请核对：" + name); }
				seen.add(paper.key); papers.push(paper);
			} catch (error) { issues.push(name + " · " + (error instanceof Error ? error.message : String(error))); }
		}
		signal?.throwIfAborted();
		const unique = papers.filter(paper => !duplicates.has(paper.key));
		this.entries = new Map(unique.map(paper => [paper.key, paper]));
		return { papers: unique, issues };
	}
	private async inspect(folder: string): Promise<ClippedPaper | undefined> {
		const bytes = await this.storage.read(path.posix.join(folder, "paper.md"), articleLimit);
		if (!bytes) return;
		const raw = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
		const frontmatter = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw)?.[1] || "";
		const field = (key: string) => new RegExp("^" + key + ":\\s*(.+)$", "m").exec(frontmatter)?.[1].trim().replace(/^["']|["']$/g, "") || "";
		const manifest = await this.storage.read(path.posix.join(folder, "translation.json"), 256 * 1024);
		let meta: Record<string, unknown> = {};
		if (manifest) { try { meta = JSON.parse(new TextDecoder().decode(manifest)) || {}; } catch { /* English stays readable. */ } }
		const title = field("title") || (typeof meta.title === "string" && meta.title) || /^#\s+(.+)$/m.exec(raw)?.[1] || folder;
		const source = field("source") || field("url");
		const doi = (field("doi") || (typeof meta.doi === "string" ? meta.doi : "")).trim().replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "").toLowerCase();
		const englishDigest = digest(bytes), key = digest(source || doi || englishDigest);
		const translated = await this.storage.read(path.posix.join(folder, "paper.zh-CN.md"), articleLimit);
		return { key, folder, title, doi, englishDigest, bilingual: !!translated?.byteLength };
	}
	async sourceForFile(filename: string): Promise<string | undefined> {
		const relative = path.relative(this.root, filename).split(path.sep).join("/");
		if (!safeVaultFile(relative) || path.posix.basename(relative) !== "paper.md") return;
		const folder = relative.slice(0, -"paper.md".length).replace(/\/$/, "");
		const paper = await this.inspect(folder);
		if (!paper) return;
		const current = await this.findPaper(paper.key);
		if (current?.folder === folder) return CLIPPER_PREFIX + paper.key + "/paper.md";
	}
	private async findPaper(key: string): Promise<ClippedPaper | undefined> {
		const cached = this.indexedPaper(key);
		if (cached) { const current = await this.inspect(cached.folder); if (current?.key === key) return current; }
		return (await this.scan()).papers.find(p => p.key === key);
	}
	async paper(key: string): Promise<ClippedPaper> {
		const match = await this.findPaper(key);
		if (!match) throw new Error("当前库找不到这篇论文，或有多个文件夹对应同一来源");
		return match;
	}
	async read(virtualPath: string, limit?: number): Promise<Uint8Array | null> {
		const parts = virtualPath.split("/");
		const file = parts.slice(2).join("/");
		if (!isClipperPath(virtualPath) || !safeVaultFile(file) || !/^(?:paper(?:\.zh-CN)?\.md|translation\.json|images\/.+)$/i.test(file)) throw new Error("本库剪藏资源路径无效");
		const paper = this.indexedPaper(parts[1]) || await this.paper(parts[1]);
		return this.storage.read(path.posix.join(paper.folder, file), limit);
	}
	async vaultFile(virtualPath: string): Promise<string> {
		const [, key, file, ...rest] = virtualPath.split("/");
		if (!isClipperPath(virtualPath) || rest.length || !["paper.md", "paper.zh-CN.md"].includes(file) && !annotationFilenames.has(file)) throw new Error("本库剪藏文件路径无效");
		const paper = await this.paper(key);
		return path.posix.join(paper.folder, file);
	}
	async text(virtualPath: string): Promise<string> {
		await this.paper(virtualPath.split("/")[1]);
		const bytes = await this.read(virtualPath, articleLimit);
		if (!bytes) throw new Error("本库原文已移动或缺失，请刷新文献库");
		return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
	}
}
