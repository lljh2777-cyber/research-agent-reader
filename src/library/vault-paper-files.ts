import { PDF_MAX_BYTES } from "../fulltext/contracts";
import { pdfEnvelope } from "../fulltext/file-validator";
import { bytesDigest } from "../papers/identity";
import type { SourceStorage } from "../sources/storage";
import type { LibrarySourceObject } from "./types";

type Storage = Pick<SourceStorage, "read" | "list">;

export function safeVaultFile(name: unknown): name is string {
	return typeof name === "string" && name.length > 0 && name.length <= 600 && name.split("/").every(part =>
		part && !part.startsWith(".") && !/[<>:"|?*\\\x00-\x1f]/.test(part) && !/[. ]$/.test(part));
}

export function pendingVaultPdf(name: string): LibrarySourceObject {
	if (!safeVaultFile(name) || !/\.pdf$/i.test(name)) throw new Error("请选择库内的 PDF 文件");
	return { kind: "source", id: name, title: name.split("/").pop()!.slice(0, -4), identifiers: {},
		source: { format: "pdf", path: name, saved: true, verification: { state: "unverified", reason: "PDF 待按需核验" } } };
}

export async function readVaultPdf(storage: Storage, name: string): Promise<LibrarySourceObject> {
	const item = pendingVaultPdf(name);
	const bytes = await storage.read(name, PDF_MAX_BYTES);
	if (!bytes) throw new Error("PDF 已移动或缺失");
	pdfEnvelope(bytes);
	item.source.verification = { state: "verified", fingerprint: bytesDigest(bytes) };
	return item;
}
