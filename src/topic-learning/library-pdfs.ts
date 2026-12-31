import type { LibraryReadResult } from "../library/reader";
import { readVaultPdf } from "../library/vault-paper-files";
import { loadPdfSource } from "../sources/pdf-package";
import type { SourceStorage } from "../sources/storage";
import { paperRefs, parseTopicFileRef, type TopicMaterials } from "./materials";

/** Resolve only PDFs needed by this request. Keep the list's unverified rows unchanged. */
export async function topicPdfSources(library: LibraryReadResult, scope: TopicMaterials, storage: () => SourceStorage, signal: AbortSignal) {
	const refs = new Set(scope.papers), files = new Set(scope.papers.map(parseTopicFileRef));
	const wanted = new Set(library.papers.filter(p => scope.mode === "vault" || paperRefs(p).some(ref => refs.has(ref))));
	const owners = new Map([...wanted].filter(p => p.paperId && p.association !== "conflict").map(p => [p.paperId, p]));
	const copies = new Map(library.papers.map(p => [p, { ...p, objects: [...p.objects] }]));
	const stats = { filesRead: library.stats?.filesRead ?? 0 };
	let io: SourceStorage | undefined;
	const vault: SourceStorage = {
		async read(path, limit) {
			signal.throwIfAborted();
			stats.filesRead++;
			return (io ??= storage()).read(path, limit);
		},
		async list(path) { signal.throwIfAborted(); return (io ??= storage()).list(path); },
		async mkdir() { throw new Error("核验只允许读取"); },
		async create() { throw new Error("核验只允许读取"); },
	};
	for (const paper of library.papers) for (const item of paper.objects) {
		const source = item.source;
		if (source?.format !== "pdf" || source.verification.state !== "unverified") continue;
		const link = library.pendingPdfLinks?.get(source.path);
		const owner = link && owners.get(link.paperId);
		if (!wanted.has(paper) && !files.has(source.path) && !owner) continue;
		signal.throwIfAborted();
		let fingerprint: string;
		try {
			if (source.packageKey) {
				const { manifest } = await loadPdfSource(vault, source.packageKey);
				if (manifest.digest !== source.manifestDigest) throw new Error("PDF 原文包已变化");
				fingerprint = manifest.files[0].sha256;
			} else {
				const checked = (await readVaultPdf(vault, source.path)).source.verification;
				if (checked.state !== "verified") continue;
				fingerprint = checked.fingerprint;
			}
		} catch {
			signal.throwIfAborted();
			if (scope.mode === "selected") throw new Error("无法核验所选 PDF，请刷新文献库并检查文件：" + source.path);
			continue;
		}
		signal.throwIfAborted();
		const checked = { ...item, source: { ...source, verification: { state: "verified" as const, fingerprint } } };
		const objects = copies.get(paper)!.objects;
		objects[objects.indexOf(item)] = checked;
		if (owner && owner !== paper && fingerprint === link.fingerprint) {
			if (scope.mode === "vault") objects.splice(objects.indexOf(checked), 1);
			copies.get(owner)!.objects.push(checked);
		}
	}
	return { papers: [...copies.values()], stats };
}
