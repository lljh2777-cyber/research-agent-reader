import { clipperDoi, clipSource, isClipperPath, type ClipperDirectory } from "./clipper";
import * as path from "node:path";
import { parseAcquisitionInput, PDF_MAX_BYTES } from "../fulltext/contracts";
import { SourceCatalog } from "../papers/catalog";
import { MINERU_PACKAGE_MARKERS } from "../papers/catalog-reader";
import { bytesDigest, objectDigest, safeCitekey } from "../papers/identity";
import { noteIdentifiers } from "../papers/note-identity";
import { loadSourcePackage } from "../sources/package";
import type { SourceStorage } from "../sources/storage";
import { readLibraryAnnotations } from "./annotation-reader";
import { isArticleAnnotationPath } from "../runtime/library-directories";
import { isTranslationPath } from "../annotations/bilingual";
import { validateReadingSession } from "../reading/session";
import { structuredFingerprint } from "../reading/structured-source";
import { readingCategory } from "../reading/catalog";
import type { ReadingSession } from "../reading/types";
import { excerptBindingMatches, LIBRARY_OBJECT_LIMIT, libraryReadingKind, projectLibrary } from "./projection";
import { matchMineruOrigin, pdfOriginKey, type LibraryPdfCandidate } from "./mineru-origin";
import { listPaperRecordIds, readPaperRecord, type PaperRecordStatus } from "./record-store";
import { pendingVaultPdf, readVaultPdf, safeVaultFile } from "./vault-paper-files";
import type { LibraryAnnotationObject, LibraryIdentifiers, LibraryObject, LibraryProjection, LibrarySourceObject, LibrarySourceBinding } from "./types";

export type LibraryReadStorage = Pick<SourceStorage, "read" | "list">;
export interface LibraryReadIssue { area: "sources" | "notes" | "annotations" | "sessions" | "records"; path: string; message: string; blocksRecords?: boolean; }
export interface LibraryReadResult extends LibraryProjection {
	codeLinks?: import("./code-links").LibraryCodeLinks;
	/** A recorded claim alone must never bind a file to a paper. */
	pendingPdfLinks?: Map<string, { paperId: string; fingerprint: string }>;
	readIssues: LibraryReadIssue[];
	recordStates: PaperRecordStatus[];
	stats: { filesRead: number; bytesRead: number; directoriesRead: number; objects: number; elapsedMs: number };
	/** Any read failure or unsupported legacy object is visible; this is not an integrity badge. */
	complete: boolean;
}
export interface LibraryReaderOptions {
	clipper?: ClipperDirectory;
	/** File-only evidence lookup. Omit unrelated sources, notes, annotations, records and sessions. */
	sourcePaths?: readonly string[];
	paperDirectory?: string;
	noteDirectory?: string;
	articleAnnotationPaths?: string[];
	vaultRoot: string;
	parseYaml(text: string): unknown;
	/** Trusted verifier must use the supplied storage so all file bytes share the scan budget. */
	verifyMineru?: (articlePath: string, storage: LibraryReadStorage) => Promise<void>;
	/** When present, only this explicitly selected legacy article is fully verified. */
	verifyMineruPath?: string;
	/** Recheck a specific PDF without spending the list's budget on other PDFs. */
	verifyPdfPath?: string;
	maxBytes?: number;
	signal?: AbortSignal;
}
const decode = (bytes: Uint8Array): string => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const message = (error: unknown): string => error instanceof Error ? error.message : typeof error === "string" ? error : "读取失败";
const deny = async (): Promise<never> => { throw new Error("文献列表不允许写入"); };
const fileName = (value: string): string => value.split("/").pop()!.replace(/\.md$/i, "");

/** Single-scan local adapter; no repository.load(), startup recovery, provider or model calls. */
export async function readPaperLibrary(vault: LibraryReadStorage, plugin: LibraryReadStorage, options: LibraryReaderOptions): Promise<LibraryReadResult> {
	const started = performance.now(), stats = { filesRead: 0, bytesRead: 0, directoriesRead: 0, objects: 0, elapsedMs: 0 };
	const limit = options.maxBytes ?? 256 * 1024 * 1024, issues: LibraryReadIssue[] = [], objects: LibraryObject[] = [];
	if (!Number.isSafeInteger(limit) || limit <= 0 || !path.isAbsolute(options.vaultRoot)) throw new Error("文献读取预算或 Vault 根路径无效");
	if (options.verifyMineruPath !== undefined && (!/^papers\/[^/\\<>:"|?*\x00-\x1f]+\/article\.md$/.test(options.verifyMineruPath)
		|| options.verifyMineruPath.split("/").some(part => part === "." || part === "..") || !options.verifyMineru)) throw new Error("按需核验需要有效的旧 MinerU 路径及验证器");
	// Preserve usable rows on a partial listing, but never treat it as a complete
	// catalog for writes or substitute it for an explicit verification request.
	const strict = options.sourcePaths !== undefined || (options.verifyMineru !== undefined && !options.verifyMineruPath);
	let pendingTarget = options.verifyPdfPath ?? options.verifyMineruPath;
	let exhausted: Error | undefined;
	const checkScan = () => {
		options.signal?.throwIfAborted();
		if (exhausted && (strict || pendingTarget || stats.bytesRead > limit)) throw exhausted;
	};
	const budgetError = (name: string): Error => {
		if (!exhausted) {
			exhausted = new Error("文献读取超过总预算，请缩小范围或显式增加读取预算");
			issues.push({ area: "sources", path: name, message: "扫描达到读取预算，仅展示可用内容。未完整读取前无法保存文献关联。" });
		}
		return exhausted;
	};
	const issue = (area: LibraryReadIssue["area"], name: string, error: unknown, blocksRecords = true) => {
		checkScan();
		if (exhausted && error === exhausted) return;
		issues.push({ area, path: name, message: message(error), ...(blocksRecords ? {} : { blocksRecords: false }) });
	};
	let pdfBytes = 0;
	const meter = (reader: LibraryReadStorage): SourceStorage => ({
		async list(name) {
			checkScan();
			if (stats.directoriesRead >= 4096) throw budgetError(name);
			stats.directoriesRead++;
			return [...await reader.list(name)].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
		},
		async read(name, max = 256 * 1024) {
			checkScan();
			if (stats.filesRead >= 10000 || stats.bytesRead >= limit) throw budgetError(name);
			stats.filesRead++;
			const remaining = limit - stats.bytesRead;
			try {
				const bytes = await reader.read(name, Math.min(max, remaining));
				if (bytes) {
					stats.bytesRead += bytes.length;
					if (/\.pdf$/i.test(name)) pdfBytes += bytes.length;
					if (bytes.length > max || stats.bytesRead > limit) throw budgetError(name);
				}
				return bytes;
			} catch (error) { if (remaining < max) throw budgetError(name); throw error; }
		}, mkdir: deny, create: deny,
	});
	const v = meter(vault), p = meter(plugin), sources = new Map<string, LibrarySourceObject>(), markdown = new Map<string, string>();
	// Restrict discovery only. Full package verification must still see every file in the package.
	const selectedPaths = options.sourcePaths && new Set(options.sourcePaths);
	// Leave room for notes and history. Once the initial window is full, keep
	// discovering PDF metadata without granting any verified capabilities.
	const verifyPdf = (name: string) => {
		checkScan();
		if (options.verifyPdfPath) return options.verifyPdfPath === name;
		if (selectedPaths) return selectedPaths.has(name);
		return pdfBytes < 16 * 1024 * 1024 && limit - stats.bytesRead >= PDF_MAX_BYTES;
	};
	const parents = new Set<string>();
	for (const name of selectedPaths ?? []) {
		for (let i = name.indexOf("/"); i >= 0; i = name.indexOf("/", i + 1)) parents.add(name.slice(0, i));
	}
	const markers = new Set<string>(["_source", ...MINERU_PACKAGE_MARKERS]);
	const discover: LibraryReadStorage["list"] = async dir => {
		if (!selectedPaths) return v.list(dir);
		if (!parents.has(dir)) return [];
		return (await v.list(dir)).filter(e => markers.has(e.name) || (e.directory ? parents : selectedPaths).has(dir + "/" + e.name));
	};
	const canonicalPath = (raw: string): string | undefined => {
		const normalized = raw.replace(/\\/g, "/");
		const relative = path.isAbsolute(normalized) ? path.relative(options.vaultRoot, normalized).replace(/\\/g, "/") : normalized;
		if (!relative || relative.split("/").some(part => !part || part === "." || part === "..") || path.isAbsolute(relative) || /^[A-Za-z]:/.test(relative)) return;
		return relative;
	};
	const metadata = (text: string): { title?: string; identifiers: LibraryIdentifiers; citekey?: string } => {
		if (!/^\uFEFF?---\r?\n/.test(text)) return { identifiers: {} };
		const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
		if (!match) throw new Error("文献属性未闭合");
		const value = options.parseYaml(match[1]);
		if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("文献属性不是对象");
		const raw = value as Record<string, unknown>, normalized = noteIdentifiers(raw), identifiers: LibraryIdentifiers = {};
		for (const kind of ["doi", "pmid", "pmcid"] as const) if (normalized[kind]) {
			const parsed = parseAcquisitionInput((kind === "doi" ? "" : kind + ":") + normalized[kind]);
			if (parsed.kind !== kind) throw new Error("文献标识类型不一致"); identifiers[kind] = parsed.value;
		}
		if (raw.citekey !== undefined && !safeCitekey(raw.citekey)) throw new Error("文献 citekey 无效");
		return { identifiers, ...(typeof raw.title === "string" ? { title: raw.title } : {}), ...(raw.citekey ? { citekey: raw.citekey as string } : {}) };
	};
	const annotationFiles = new Set((options.articleAnnotationPaths || []).filter(name => safeVaultFile(name) && isArticleAnnotationPath(name)));
	const walk = async (root: string, area: LibraryReadIssue["area"], visit: (name: string) => Promise<void>, nested = true): Promise<void> => {
		const queue = [root];
		while (queue.length) {
			const dir = queue.shift()!;
			try {
				for (const entry of await discover(dir)) {
					if (entry.name.startsWith(".") || entry.name === "_translations") continue;
					const name = dir + "/" + entry.name;
					if (entry.directory) { if (nested) queue.push(name); }
					else if (isArticleAnnotationPath(name)) annotationFiles.add(name);
					else if (/\.md$/i.test(name)) { try { await visit(name); } catch (error) { issue(area, name, error); } }
				}
			} catch (error) { issue(area, dir, error); }
		}
	};
	// Deferred PDFs cost no byte reads, so they can hit the projection cap first.
	const addObject = (item: LibraryObject) => {
		if (objects.length >= LIBRARY_OBJECT_LIMIT) { budgetError(item.id); return; }
		if (item.kind === "source") {
			sources.set(item.source.path, item);
			if (pendingTarget === item.source.path && item.source.verification.state === "verified") pendingTarget = undefined;
		}
		objects.push(item);
	};
	const paperDirectory = options.paperDirectory ?? "papers";
	// The catalog and loose-file pass visit the same first-level directories.
	// Reuse only discovery entries in this scan, never package verification reads.
	const inventoryFolders = new Map<string, Awaited<ReturnType<LibraryReadStorage["list"]>>>();
	let cachedEntries = 0;
	try {
		const inventory = await new SourceCatalog({ ...v, async list(dir) {
			const entries = await discover(dir);
			if (paperDirectory === "papers" && cachedEntries + entries.length <= 10000) {
				inventoryFolders.set(dir, entries);
				cachedEntries += entries.length;
			}
			return entries;
		} }).inspect();
		const pdfIndex = new Map<string, LibraryPdfCandidate[]>();
		checkScan();
		if (options.verifyMineruPath && !inventory.legacyArticles.includes(options.verifyMineruPath)) issue("sources", options.verifyMineruPath, "所选旧 MinerU 包不存在或已改为其他来源类型");
		for (const entry of inventory.packages) {
			const m = entry.manifest;
			if (!m) {
				if (exhausted && entry.error === exhausted.message) continue;
				addObject({ kind: "source", id: entry.path, title: fileName(entry.path), identifiers: {}, source: { format: "unknown", path: entry.path, saved: false, verification: { state: "invalid", reason: entry.error || "原文包无效" } } });
				issue("sources", entry.path, entry.error); continue;
			}
			const name = entry.path + (m.packageKind === "pdf-source" ? "/source.pdf" : "/article.md");
			const item: LibrarySourceObject = { kind: "source", id: name, paperId: m.paperId, citekey: m.citekey, identifiers: { ...m.identity.identifiers }, title: m.identity.title,
				source: { format: m.packageKind === "pdf-source" ? "pdf" : "jats", path: name, packageKey: m.packageKey, manifestDigest: m.digest, sourceVersionId: m.sourceVersionId,
					...(m.packageKind === "jats-source" ? { projectionId: m.projectionId } : {}), saved: true, verification: { state: "unverified", reason: "等待完整原文核验" } } };
			if (m.packageKind === "pdf-source" && !verifyPdf(name)) {
				item.source.verification = { state: "unverified", reason: "PDF 原文包待按需核验" };
			} else try {
				const loaded = await loadSourcePackage(v, m.packageKey);
				if (loaded.manifest.digest !== m.digest) throw new Error("原文清单在扫描期间变化");
				item.source.verification = { state: "verified", fingerprint: m.packageKind === "pdf-source" ? m.files[0].sha256 : structuredFingerprint({ version: 1, format: "jats", manifest: m }) };
			} catch (error) { item.source.verification = { state: "invalid", reason: message(error) }; issue("sources", name, error); }
			if (m.packageKind === "pdf-source") {
				const key = pdfOriginKey(m.files[0].sha256, m.files[0].byteLength);
				if (!pdfIndex.has(key)) pdfIndex.set(key, []);
				pdfIndex.get(key)!.push({ manifest: m, verified: item.source.verification.state === "verified" });
			}
			addObject(item);
		}
		for (const name of inventory.legacyArticles) {
			const item: LibrarySourceObject = { kind: "source", id: name, title: fileName(name.replace(/\/article.md$/, "")), identifiers: {}, source: { format: "mineru", path: name, saved: true, verification: { state: "unverified", reason: "MinerU 包尚未完整核验" } } };
			try {
				const article = await v.read(name, 16 * 1024 * 1024), manifest = await v.read(name.replace(/article.md$/, "_extraction/manifest.json"), 2 * 1024 * 1024);
				if (!article || !manifest) throw new Error("旧原文或提取清单缺失");
				const text = decode(article); markdown.set(name, text); Object.assign(item, metadata(text));
				const association = matchMineruOrigin(manifest, article, pdfIndex, item);
				if (association) {
					item.source.pdfOrigin = association.origin;
					if (association.identity) {
						const { identity, paperId, citekey } = association.identity;
						Object.assign(item, { title: identity.title, identifiers: { ...identity.identifiers }, paperId, citekey });
					}
				}
				if (options.verifyMineru && (!options.verifyMineruPath || options.verifyMineruPath === name)) {
					await options.verifyMineru(name, { read: v.read, list: v.list }); checkScan();
					const afterArticle = await v.read(name, 16 * 1024 * 1024), afterManifest = await v.read(name.replace(/article.md$/, "_extraction/manifest.json"), 2 * 1024 * 1024);
					const fingerprint = bytesDigest(Buffer.concat([article, manifest]));
					if (!afterArticle || !afterManifest || bytesDigest(Buffer.concat([afterArticle, afterManifest])) !== fingerprint) throw new Error("旧原文在扫描期间变化");
					item.source.verification = { state: "verified", fingerprint };
				} else issue("sources", name, "本次未执行 MinerU 完整核验；保留为未核验来源", false);
			} catch (error) { item.source.verification = { state: "invalid", reason: message(error) }; issue("sources", name, error); }
			addObject(item);
		}
	} catch (error) { issue("sources", "papers", error); }
	const readMarkdown = async (name: string): Promise<LibrarySourceObject> => {
		const existing = sources.get(name);
		if (existing) return existing;
		const bytes = await v.read(name, 16 * 1024 * 1024); if (!bytes) throw new Error("剪藏文件已不存在");
		const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); markdown.set(name, text);
		let meta: ReturnType<typeof metadata> = { identifiers: {} }; try { meta = metadata(text); } catch (error) { issue("sources", name, error); }
		const item: LibrarySourceObject = { kind: "source", id: name, title: meta.title || fileName(name), ...meta, source: { format: "markdown", path: name, saved: true, verification: { state: "verified", fingerprint: bytesDigest(bytes) } } };
		addObject(item);
		return item;
	};
	await walk("Clippings", "sources", async name => { await readMarkdown(name); });
	const clippedFolders = new Map<string, LibrarySourceObject>();
	const clipper = options.clipper && path.relative(options.vaultRoot, options.clipper.root) === "" ? options.clipper : undefined;
	if (clipper && !selectedPaths) {
		try {
			const scan = await clipper.scan(options.signal);
			for (const error of scan.issues) issue("sources", "Paper Clipper", error);
			for (const paper of scan.papers) {
				const source = clipSource(paper);
				addObject(source);
				clippedFolders.set(paper.folder, source);
				for (const file of ["paper.md", "paper.zh-CN.md"]) {
					const local = sources.get(path.posix.join(paper.folder, file));
					if (local) local.companionOf = source.id;
				}
			}
		} catch (error) { options.signal?.throwIfAborted(); issue("sources", "Paper Clipper", error); }
	}
	const readPdf = async (name: string) => {
		let item = sources.get(name);
		if (!item) { item = verifyPdf(name) ? await readVaultPdf(v, name) : pendingVaultPdf(name); addObject(item); }
		return item;
	};
	const folders = safeVaultFile(paperDirectory) ? [paperDirectory] : [];
	for (const folder of folders) {
		let entries: Awaited<ReturnType<LibraryReadStorage["list"]>>;
		checkScan();
		try { entries = inventoryFolders.get(folder) ?? await discover(folder); }
		catch (error) { issue("sources", folder, error); continue; }
		const files = entries.filter(entry => !entry.directory && !entry.name.startsWith("."));
		for (const { name } of files) if (isArticleAnnotationPath(name)) annotationFiles.add(folder + "/" + name);
		if (entries.some(entry => markers.has(entry.name))) continue;

		const hasOriginal = files.some(file => file.name === "paper.md");
		let original = clippedFolders.get(folder);
		if (!original && hasOriginal) {
			const name = folder + "/paper.md";
			try { original = await readMarkdown(name); }
			catch (error) { issue("sources", name, error, false); }
		}
		for (const entry of entries) {
			if (entry.directory && !entry.name.startsWith(".") && entry.name !== "_translations" && !(hasOriginal && entry.name === "images")) {
				folders.push(folder + "/" + entry.name);
			}
		}
		const pdfs = files.filter(file => /\.pdf$/i.test(file.name));
		const markdownFiles = files.filter(file => /\.md$/i.test(file.name) && !isArticleAnnotationPath(file.name));
		const pairPdf = folder !== paperDirectory && pdfs.length === 1
			&& markdownFiles.every(file => file.name === "paper.md" || file.name === "paper.zh-CN.md");
		for (const file of files) {
			const name = folder + "/" + file.name;
			try {
				if (file.name === "translation.json" && original && !isClipperPath(original.id)) {
					const manifest = await v.read(name);
					if (!manifest) continue;
					const doi = clipperDoi(JSON.parse(decode(manifest))?.doi);
					if (doi && original.identifiers.doi && doi !== original.identifiers.doi) issue("sources", name, "剪藏清单与原文 DOI 不一致", false);
					else if (doi) original.identifiers.doi = doi;
				} else if (/\.pdf$/i.test(file.name)) {
					const pdf = await readPdf(name);
					if (original && pairPdf) pdf.companionOf = original.id;
				} else if (/\.md$/i.test(file.name) && !isArticleAnnotationPath(file.name) && file.name !== "paper.md"
					&& name !== "papers/index.md") {
					if (file.name === "paper.zh-CN.md" && original && isClipperPath(original.id)) continue;
					const item = await readMarkdown(name);
					if (file.name === "paper.zh-CN.md" && original) {
						item.companionOf = original.id;
						original.source.bilingual = true;
					}
				}
			} catch (error) { issue("sources", name, error, false); }
		}
	}
	if (selectedPaths) {
		checkScan();
		stats.objects = objects.length; stats.elapsedMs = Math.round(performance.now() - started);
		return { ...projectLibrary(objects), readIssues: issues, recordStates: [], stats, complete: issues.length === 0 };
	}
	const noteRoots = [...new Set(["wiki", ...(safeVaultFile(options.noteDirectory) ? [options.noteDirectory] : [])])];
	for (const root of noteRoots) await walk(root + "/sources", "notes", async name => {
		const bytes = await v.read(name, 2 * 1024 * 1024); if (!bytes) throw new Error("论文笔记已不存在");
		const text = decode(bytes); let meta: ReturnType<typeof metadata> = { identifiers: {} };
		try { meta = metadata(text); } catch (error) { issue("notes", name, error); }
		addObject({ kind: "note", id: name, title: meta.title || fileName(name), ...meta, contentHash: bytesDigest(bytes) });
	}, false);
	const readAnnotations = async (name: string) => {
		const bytes = await v.read(name, (isArticleAnnotationPath(name) ? 16 : 2) * 1024 * 1024);
		if (!bytes) throw new Error("批注文件已不存在");
		const parsed = readLibraryAnnotations(decode(bytes), name, options.parseYaml);
		for (const error of parsed.errors) issue("annotations", name, error);
		for (const record of parsed.records) {
			const id = name + "#" + record.id;
			try {
				const sourcePath = canonicalPath(record.sourcePath);
				// External Vault identity/revision semantics are unknown. Even the same local path
				// is not sufficient to compare its anchor or report that historical text changed.
				const clip = sourcePath && isClipperPath(sourcePath) ? clipper : undefined;
				const source = record.provenance.format === "annotation-schema-2" ? undefined : sourcePath && sources.get(clip ? sourcePath.replace(/paper\.zh-CN\.md$/, "paper.md") : sourcePath);
				// Dashboard anchors lack an immutable fingerprint; their path is only a hint.
				const binding: LibrarySourceBinding = { state: "unresolved", ...(source ? { sourceId: source.id } : {}), reason: "旧批注没有固定来源指纹，需核对后确认关联" };
				const text = clip && sourcePath && source ? await clip.text(sourcePath) : source && markdown.get(source.source.path), anchor = record.anchor;
				if (text && anchor && text.slice(anchor.start, anchor.end) !== record.selectedText) { binding.state = "changed"; binding.reason = "旧批注位置与当前原文不同，未重新绑定"; }
				if (record.provenance.format === "dashboard-excerpt-1") {
					if (text === undefined || !anchor) binding.reason = "本次未取得可核对的原文文本或位置，保留历史摘录，需复查";
					else if (bytesDigest(new TextEncoder().encode(text)) !== record.provenance.sourceRevision || text.slice(anchor.start, anchor.end) !== record.selectedText) {
						binding.state = "changed"; binding.reason = "摘录对应的 Markdown 文本版本已变化，保留历史内容，需复查";
					} else if (source && source.source.verification.state === "verified") {
						binding.state = "matched"; binding.fingerprint = source.source.verification.fingerprint; binding.reason = "摘录的文本版本与选区一致；科学证据仍需审阅";
					} else binding.reason = "摘录文本版本一致，原文包尚未通过本次完整核验";
				} else if (record.provenance.format === "dashboard-pdf-excerpt-1") {
					if (!source || source.source.format !== "pdf" || source.source.verification.state !== "verified") binding.reason = "PDF 摘录保留独立文件与页内凭据；本次目录未取得已核验的 PDF 来源，需复查关联";
					else if (source.source.verification.fingerprint !== record.provenance.sourceRevision) {
						binding.state = "changed"; binding.reason = "摘录对应的 PDF 文件版本已变化，保留历史内容，需复查";
					} else {
						binding.state = "matched"; binding.fingerprint = source.source.verification.fingerprint; binding.reason = "PDF 文件版本一致；页内位置可回到原文核对，科学证据仍需审阅";
					}
				} else if (record.provenance.sourceRevision) {
					if (binding.state !== "changed") binding.reason = "旧批注保留来源版本；仓库标识及版本算法尚未确认，保持独立";
				}
				const bilingual = record.provenance.bilingual;
				if (bilingual) {
					const selected = bilingual.files;
					const io = clip || v;
					const enBytes = selected ? await v.read(selected.en, 16 * 1024 * 1024) : undefined, zhBytes = selected ? await v.read(selected.zh, 16 * 1024 * 1024) : undefined;
					const en = selected ? enBytes ? decode(enBytes) : undefined : clip && source ? await clip.text(bilingual.root + "/paper.md") : markdown.get(bilingual.root + "/paper.md"), zh = selected ? zhBytes ? decode(zhBytes) : undefined : clip && source ? await clip.read(bilingual.root + "/paper.zh-CN.md", 16 * 1024 * 1024).then(b => b ? decode(b) : undefined) : markdown.get(bilingual.root + "/paper.zh-CN.md");
					const metadata = selected && !selected.metadata ? undefined : await io.read(selected?.metadata || bilingual.root + "/translation.json", 256 * 1024);
					const metadataDigest = selected && !selected.metadata ? objectDigest(selected) : metadata ? bytesDigest(metadata) : "";
					const selectedText = bilingual.language === "en" ? en : zh;
					if (en === undefined || zh === undefined || !anchor || selectedText?.slice(anchor.start, anchor.end) !== record.selectedText || bytesDigest(new TextEncoder().encode(en)) !== bilingual.digests.en || bytesDigest(new TextEncoder().encode(zh)) !== bilingual.digests["zh-CN"] || metadataDigest !== bilingual.digests.metadata || bilingual.english && en.slice(bilingual.english.start, bilingual.english.end) !== bilingual.english.text) { binding.state = "changed"; binding.reason = "双语资料缺失或版本已变化；保留历史内容，需复查"; }
					else if (binding.state !== "changed" && source && source.source.verification.state === "verified") { binding.state = "matched"; binding.fingerprint = source.source.verification.fingerprint; binding.reason = "双语文字与保存版本一致；结构对应与译文含义仍需核对"; }
					else if (selected) { binding.state = "unresolved"; binding.reason = "手动配对的文件版本与选区一致；论文身份及译文对应仍需核对"; }
				} else if (isTranslationPath(record.sourcePath)) { binding.state = "unresolved"; binding.reason = "历史译文摘录缺少双语配对凭据，未推断来源"; }
				const item: LibraryAnnotationObject = { kind: "annotation", id, annotationPath: name, title: (record.roles.includes("translation_quote") ? "译文 · " : "") + (record.section || record.selectedText.slice(0, 80)), identifiers: {},
					roles: record.roles, provenance: record.provenance, binding };
				if (binding.state === "matched" && (record.provenance.format === "dashboard-excerpt-1" || record.provenance.format === "dashboard-pdf-excerpt-1")
					&& !excerptBindingMatches(item, source || undefined)) {
					binding.state = "changed";
					delete binding.fingerprint;
					binding.reason = "摘录与当前已核验来源绑定不一致，保留历史摘录";
				}
				if (binding.state === "changed") issue("annotations", id, binding.reason, false);
				addObject(item);
			} catch (error) { issue("annotations", id, error, false); }
		}
	};

	const recordStates: PaperRecordStatus[] = [];
	try {
		for (const paperId of await listPaperRecordIds(p)) {
			const state = await readPaperRecord(p, paperId); checkScan();
			recordStates.push({ paperId, heads: state.heads, pending: state.pending, blocked: state.errors.length > 0 });
			for (const error of state.errors) issue("records", "paper-records/" + paperId, error);
			if (state.heads.length > 1) issue("records", "paper-records/" + paperId, "文献人工记录存在并发冲突，需选择保留的决定", false);
			if (state.pending.length) issue("records", "paper-records/" + paperId, "存在未提交的人工记录尝试，已保留并忽略", false);
			if (state.current) addObject(state.current.record);
			else if (!state.errors.length && state.heads.length > 1) {
				const { primaryNoteId: ignored, linkedPdfs: ignoredLinks, ...identity } = state.revisions[0].record;
				addObject({ ...identity, readingState: "unmarked", decisionConflict: true });
			}
		}
	} catch (error) { issue("records", "paper-records", error); }
	const linked = new Map<string, Array<{ paperId: string; fingerprint: string }>>();
	for (const item of objects) {
		if (item.kind !== "record") continue;
		for (const link of item.linkedPdfs || []) {
			const claims = linked.get(link.path) || [];
			claims.push({ paperId: item.paperId, fingerprint: link.fingerprint });
			linked.set(link.path, claims);
		}
	}
	const pendingPdfLinks = new Map<string, { paperId: string; fingerprint: string }>();
	for (const [name, claims] of linked) {
		if (exhausted) break;
		try {
			const pdf = await readPdf(name), verified = pdf.source.verification, [claim] = claims;
			if (claims.length > 1 || pdf.paperId && pdf.paperId !== claim.paperId) throw new Error("同一 PDF 被多篇文献关联，请核对归属");
			if (verified.state === "unverified") {
				pendingPdfLinks.set(name, claim);
				issue("sources", name, "关联的 PDF 待核验，核验前不合并书目和原文", false);
				continue;
			}
			if (verified.state !== "verified" || verified.fingerprint !== claim.fingerprint) throw new Error("关联的 PDF 内容已变化，请重新核对文件");
			pdf.paperId = claim.paperId;
		} catch (error) { issue("sources", name, error, false); }
	}
	for (const root of noteRoots) await walk(root + "/annotations", "annotations", readAnnotations);
	for (const name of [...annotationFiles].sort()) {
		try { await readAnnotations(name); } catch (error) { issue("annotations", name, error); }
	}
	const sessionIds = new Set<string>();
	for (const directory of ["reading-sessions", "reading-test-sessions", "code-reading-sessions"]) {
		try {
			for (const entry of await p.list(directory)) {
				if (entry.directory || !entry.name.endsWith(".json")) continue;
				const name = directory + "/" + entry.name;
				try {
					const bytes = await p.read(name, 64 * 1024 * 1024); if (!bytes) throw new Error("阅读会话文件已不存在");
					const session: ReadingSession = validateReadingSession(JSON.parse(decode(bytes)));
					if (entry.name !== session.id + ".json" || sessionIds.has(session.id)) throw new Error("会话文件名或重复 ID 不一致"); sessionIds.add(session.id);
					// Storage scope is authoritative even for old files without an explicit purpose.
					if (directory === "reading-test-sessions" && session.purpose !== "test") {
						issue("sessions", name, "测试目录与会话用途不一致，按测试会话排除"); session.purpose = "test";
					}
					if (directory === "code-reading-sessions" && session.source.kind !== "code") throw new Error("代码目录含论文会话，未纳入正式文献");
					let identifiers: LibraryIdentifiers = {}, paperId: string | undefined, citekey: string | undefined;
					let binding: LibrarySourceBinding | undefined;
					if (readingCategory(session) === "reading" && session.source.kind !== "code") {
						const key = canonicalPath(session.source.path);
						if (!key || isClipperPath(key) && !sources.has(key.replace(/paper\.zh-CN\.md$/, "paper.md"))) continue;
						if (session.source.kind === "structured") { const m = session.source.structured!.manifest; identifiers = { ...m.identity.identifiers }; paperId = m.paperId; citekey = m.citekey; }
						const source = sources.get(key);
						binding = { state: "unresolved", ...(source ? { sourceId: source.id } : {}), reason: "来源未进入已核验目录，历史会话保持独立" };
						if (source && source.source.verification.state === "verified") {
							const kind = libraryReadingKind(source.source);
							if (kind === session.source.kind && source.source.verification.fingerprint === session.source.fingerprint) binding = { state: "matched", sourceId: source.id, fingerprint: session.source.fingerprint, reason: "来源类型与固定指纹一致" };
							else binding = { state: "changed", sourceId: source.id, reason: "当前路径的来源类型或指纹与历史不同，未重新绑定" };
						}
					}
					addObject({ kind: "session", id: session.id, title: session.title, identifiers, ...(paperId ? { paperId } : {}), ...(citekey ? { citekey } : {}), session, ...(binding ? { binding } : {}) });
				} catch (error) { issue("sessions", name, error); }
			}
		} catch (error) { issue("sessions", directory, error); }
	}
	checkScan();
	if (exhausted && !objects.some(item => item.kind !== "source" || item.source.verification.state !== "invalid")) throw exhausted;
	for (const item of sources.values()) {
		if (item.source.path.startsWith("Clippings/") && item.source.path.endsWith("/paper.md") && markdown.has(item.source.path.replace(/paper\.md$/, "paper.zh-CN.md"))) item.source.bilingual = true;
	}
	const result = projectLibrary(objects); stats.objects = objects.length; stats.elapsedMs = Math.round(performance.now() - started);
	return { ...result, ...(pendingPdfLinks.size ? { pendingPdfLinks } : {}), readIssues: issues, recordStates, stats, complete: issues.length === 0 };
}
