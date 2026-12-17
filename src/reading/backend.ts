import { OutputLimitError, outputLimitReached } from "../providers/shared";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { setTimeout, clearTimeout } from "node:timers";
import type { LLMProvider } from "../providers/adapters";
import type { ChatMessage } from "../config";
import type { ReadingBackend, ReadingBackendRequest } from "./types";

export function readingUsage(raw: unknown): { input?: number; output?: number; cachedInput?: number } | undefined {
	if (!raw || typeof raw !== "object") return undefined; const usage = raw as Record<string, unknown>;
	const number = (value: unknown): number | undefined => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
	const input = number(usage.input_tokens ?? usage.prompt_tokens); const output = number(usage.output_tokens ?? usage.completion_tokens);
	const details = (usage.input_tokens_details ?? usage.prompt_tokens_details) as Record<string, unknown> | undefined;
	const cachedInput = number(usage.cached_input_tokens ?? details?.cached_tokens);
	return input === undefined && output === undefined ? undefined : { input, output, cachedInput };
}

export class DirectReadingBackend implements ReadingBackend {
	readonly images: boolean;
	constructor(private provider: LLMProvider, readonly name: string, readonly model: string, private streaming: boolean, private structuredOutput = false,
		readonly webSearch?: () => import("../services/web-search").WebSearchBackendResolution, readonly profileId?: string,
		private gptOptions?: import("../types/contracts").ProviderChatRequest["gptAnnotation"], readonly topicStreaming = false) { this.images = provider.capabilities.vision; }
	async complete(request: ReadingBackendRequest): Promise<string> {
		request.signal.throwIfAborted();
		if (request.images.length && !this.images) throw new Error("当前模型未启用图像能力");
		const messages: ChatMessage[] = [{ role: "system", content: request.system }, { role: "user", content: request.images.length
			? [...request.images.map((image) => ({ type: "image_url" as const, image_url: { url: image.dataUrl } })), { type: "text" as const, text: request.prompt }]
			: request.prompt }];
		let cancel: (() => void) | undefined;
		const abort = (): void => cancel?.(); request.signal.addEventListener("abort", abort, { once: true });
		try {
			const options = { timeoutMs: 120_000, registerCancel: (callback: () => void) => { cancel = callback; if (request.signal.aborted) callback(); } };
			const payload = { model: this.model, messages, ...(this.gptOptions ? {gptAnnotation:this.gptOptions} : {}), maxTokens: request.maxTokens ?? 6000, ...(request.webSearch ? { webSearch: { protocol: request.webSearch, maxResults: 3 } } : {}), ...(request.disableReasoning ? { disableReasoning: true } : {}), ...(this.structuredOutput && request.schema ? { responseSchema: { name: "reading_result", schema: request.schema } } : {}) };
			const result = this.streaming && (!this.gptOptions || this.topicStreaming) ? await this.provider.stream(payload, (delta) => request.onDelta?.(delta), options) : await this.provider.complete(payload, options);
			request.signal.throwIfAborted();
			const usage = readingUsage(result.raw?.usage); if (usage) request.onUsage?.(usage);
			if (request.rejectTruncated && outputLimitReached(result.raw)) throw new OutputLimitError("模型输出达到上限");
			if (!result.text?.trim()) throw new Error("模型返回空结果"); return result.text;
		} finally { request.signal.removeEventListener("abort", abort); }
	}
}
export function readingCodexArgs(directory: string, model: string, images: string[], reasoningEffort = ""): string[] {
	return ["exec", "--ephemeral", "--json", "--sandbox", "read-only", "--skip-git-repo-check", "--color", "never",
		"--disable", "shell_tool", "--disable", "apps", "--disable", "browser_use", "--disable", "browser_use_external",
		"-c", 'web_search="disabled"', ...(reasoningEffort ? ["-c", `model_reasoning_effort=${JSON.stringify(reasoningEffort)}`] : []), "-C", directory, ...(model ? ["--model", model] : []),
		...images.flatMap((filename) => ["--image", filename]), "-"];
}
export const CODEX_DEFAULT_MODEL_LABEL = "本机默认";
export class CodexReadingBackend implements ReadingBackend {
	readonly images = true;
	readonly name = "Codex CLI";
	readonly model: string;
	private readonly cliModel: string;
	constructor(private executable: string, cliModel: string, private pluginDirectory: string, private reasoningEffort = "", readonly topicStreaming = false, displayModel?: string) {
		this.cliModel = cliModel.trim();
		this.model = (displayModel ?? this.cliModel).trim();
	}
	async complete(request: ReadingBackendRequest): Promise<string> {
		request.signal.throwIfAborted();
		const directory = path.join(this.pluginDirectory, "reading-runs", randomUUID());
		await fs.mkdir(directory, { recursive: true });
		const imagePaths: string[] = [];
		for (const [index, image] of request.images.entries()) {
			const match = /^data:image\/(png|jpe?g|webp);base64,(.+)$/s.exec(image.dataUrl);
			if (!match) throw new Error("不支持的阅读图像格式");
			const filename = path.join(directory, "evidence-" + index + "." + (match[1] === "jpeg" ? "jpg" : match[1]));
			await fs.writeFile(filename, Buffer.from(match[2], "base64"), { flag: "wx", mode: 0o600 }); imagePaths.push(filename);
		}
		request.signal.throwIfAborted();
		let executable = this.executable; let args = readingCodexArgs(directory, this.cliModel, imagePaths, this.reasoningEffort);
		if (process.platform === "win32" && /\.(cmd|bat)$/i.test(executable)) {
			const shim = executable.replace(/\.(cmd|bat)$/i, ".ps1"); await fs.access(shim);
			executable = path.join(process.env.SystemRoot || "C:\\Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
			args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", shim, ...args];
		}
		return new Promise((resolve, reject) => {
			let pending = ""; let errorText = ""; let answer = ""; let streamedLen = 0; let total = 0; let settled = false;
			const child = spawn(executable, args, { cwd: directory, windowsHide: true, shell: false, stdio: ["pipe", "pipe", "pipe"] });
			const finish = (error?: Error): void => {
				if (settled) return; settled = true; request.signal.removeEventListener("abort", abort); clearTimeout(timer);
				if (error) { child.kill(); reject(error); } else resolve(answer);
			};
			const abort = (): void => finish(new Error("已停止阅读生成"));
			const timer = setTimeout(() => finish(new Error("Codex 阅读请求超过 5 分钟")), 300_000);
			const consume = (line: string): void => {
				try {
					const event = JSON.parse(line);
					if (event.type === "turn.completed") { const usage = readingUsage(event.usage); if (usage) request.onUsage?.(usage); }
					if ((event.type === "item.updated" || event.type === "item.completed") && event.item?.type === "agent_message" && typeof event.item.text === "string") {
						answer = event.item.text;
						if (answer.length > streamedLen) {
							request.onDelta?.(answer.slice(streamedLen));
							streamedLen = answer.length;
						}
					}
					if (event.type === "error" || event.type === "turn.failed") errorText += "\n" + (event.message || event.error?.message || "Codex 请求失败");
				} catch { /* Non-JSON CLI diagnostics are not assistant messages. */ }
			};
			child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
			child.stdout.on("data", (text: string) => { total += text.length; if (total > 4_000_000) return finish(new Error("Codex 输出超过阅读上限"));
				pending += text; const lines = pending.split(/\r?\n/); pending = lines.pop() || ""; lines.forEach(consume); });
			child.stderr.on("data", (text: string) => { errorText = (errorText + text).slice(-8000); });
			child.on("error", (error) => finish(error)); child.stdin.on("error", (error) => finish(error));
			child.on("close", (code) => { if (pending) consume(pending); if (code !== 0 || !answer.trim()) finish(new Error(errorText || "Codex 未返回有效阅读回答")); else finish(); });
			request.signal.addEventListener("abort", abort, { once: true });
			if (request.signal.aborted) abort(); else child.stdin.end(request.system + "\n\n" + request.prompt);
		});
	}
}
