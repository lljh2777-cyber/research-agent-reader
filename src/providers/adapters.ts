import {
	CONNECTION_TEST_MESSAGES,
	MODEL_OPTIONS,
	PROVIDER_TYPE_BY_ID,
	type ChatMessage,
	type ProviderCapabilities,
} from "../config";
import { supportsFastCoordination } from "./structured";
import type {
	PluginHost,
	ProviderChatRequest,
	ProviderCompletion,
	ProviderConnectionTestResult,
	ProviderHttpRequestOptions,
	ProviderHttpStreamOptions,
	ProviderRequestOptions,
	ProviderRuntimeConfig,
} from "../types/contracts";
import {
	ProviderConnectionError,
	asRecord,
	buildProviderUrl,
	emitProviderDelta,
	extractOpenAIText,
	normalizeProviderModelList,
	parseProviderJson,
	providerErrorMessage,
	type ProviderModel,
	type UnknownRecord,
} from "./shared";

type ProviderDeltaHandler = (delta: string) => void;

type ProviderRuntimeCapabilities = ProviderCapabilities;

interface ProviderRequestBody {
	model: string;
	messages: readonly ChatMessage[];
	max_tokens: number;
	stream: boolean;
	// Provider-specific web-search and extension flags.
	[key: string]: unknown;
}

function contentAsText(content: ChatMessage["content"]): string {
	if (typeof content === "string") return content;
	return content
		.filter((item) => item.type === "text")
		.map((item) => item.text)
		.join("\n");
}

export class LLMProvider {
	readonly plugin: PluginHost;
	readonly config: ProviderRuntimeConfig;
	readonly capabilities: ProviderRuntimeCapabilities;

	constructor(plugin: PluginHost, config: ProviderRuntimeConfig) {
		this.plugin = plugin;
		this.config = config;
		const metadata = config.type === "codex-cli"
			? undefined
			: PROVIDER_TYPE_BY_ID.get(config.type);
		this.capabilities = {
			streaming: config.capabilities?.streaming ?? metadata?.capabilities.streaming ?? false,
			pdf: config.capabilities?.pdf ?? metadata?.capabilities.pdf ?? false,
			vision: config.capabilities?.vision ?? metadata?.capabilities.vision ?? false,
		};
	}

	async testConnection(): Promise<ProviderConnectionTestResult> {
		const startedAt = Date.now();
		try {
			this.validateConfiguration();
			const models = await this.listModels();
			const selectedModel = this.config.model.trim();
			const modelExists = models.length
				? models.some((model) => model.id === selectedModel)
				: null;
			if (modelExists === false) {
				throw new ProviderConnectionError(
					"model-not-found",
					`endpoint 可访问，但模型列表中没有 \`${selectedModel}\``,
				);
			}
			const response = await this.complete({
				model: selectedModel,
				messages: CONNECTION_TEST_MESSAGES,
				maxTokens: 16,
			});
			let streamingVerified = false;
			let streamingError = "";
			if (this.capabilities.streaming) {
				try {
					streamingVerified = await this.probeStreaming({
						model: selectedModel,
						messages: CONNECTION_TEST_MESSAGES,
						maxTokens: 16,
					});
				} catch (error) {
					streamingError = this.plugin.normalizeProviderError(error).message;
				}
			}
			return {
				ok: true,
				type: "success",
				provider: this.config.type,
				endpoint: this.config.baseUrl,
				model: selectedModel,
				modelExists,
				modelCount: models.length,
				streaming: {
					supported: this.capabilities.streaming,
					verified: streamingVerified,
					error: streamingError,
				},
				pdf: {
					supported: this.capabilities.pdf,
					verified: false,
					note: this.capabilities.pdf ? "适配器支持；连接测试未上传 PDF" : "不支持",
				},
				vision: {
					supported: this.capabilities.vision,
					verified: false,
				},
				responsePreview: String(response.text || "").trim().slice(0, 120),
				responseTimeMs: Date.now() - startedAt,
				testedAt: new Date().toISOString(),
			};
		} catch (error) {
			const normalized = this.plugin.normalizeProviderError(error);
			return {
				ok: false,
				type: normalized.type,
				provider: this.config.type,
				endpoint: normalized.endpoint || this.config.baseUrl,
				model: this.config.model,
				status: normalized.status,
				message: normalized.message,
				responseTimeMs: Date.now() - startedAt,
				testedAt: new Date().toISOString(),
			};
		}
	}

	validateConfiguration() {
		if (!this.config.baseUrl.trim()) {
			throw new ProviderConnectionError("configuration", "请先填写 endpoint");
		}
		if (!this.config.model.trim()) {
			throw new ProviderConnectionError("configuration", "请先填写或选择模型");
		}
	}

	async getSecret(required = false): Promise<string> {
		const secretId = String(this.config.secretId || "").trim();
		if (!secretId) {
			if (required) throw new ProviderConnectionError("missing-secret", "请选择或创建 SecretStorage 凭据");
			return "";
		}
		if (!this.plugin.app.secretStorage || typeof this.plugin.app.secretStorage.getSecret !== "function") {
			throw new ProviderConnectionError("secret-storage-unavailable", "当前 Obsidian 版本不支持 SecretStorage");
		}
		const secret = this.plugin.app.secretStorage.getSecret(secretId);
		if (!secret && required) {
			throw new ProviderConnectionError("missing-secret", `SecretStorage 中没有可用的 \`${secretId}\``);
		}
		return secret || "";
	}

	async request(
		route: string,
		options: Omit<ProviderHttpRequestOptions, "url"> = {},
	) {
		return this.plugin.providerHttpRequest({
			url: buildProviderUrl(this.config.baseUrl, route),
			method: options.method || "GET",
			headers: options.headers || {},
			body: options.body,
			timeoutMs: options.timeoutMs || this.config.timeoutSeconds * 1000,
			registerCancel: options.registerCancel,
		});
	}

	requireJson(
		result: Awaited<ReturnType<PluginHost["providerHttpRequest"]>>,
		operation: string,
	): UnknownRecord {
		if (!result?.json || typeof result.json !== "object") {
			throw new ProviderConnectionError(
				"protocol",
				`${operation}返回的不是有效 JSON`,
				{ endpoint: result?.endpoint || this.config.baseUrl },
			);
		}
		return result.json;
	}

	async listModels(): Promise<ProviderModel[]> {
		throw new ProviderConnectionError("unsupported", "该供应商尚未实现模型发现");
	}

	async complete(
		_request: ProviderChatRequest,
		_options: ProviderRequestOptions = {},
	): Promise<ProviderCompletion> {
		throw new ProviderConnectionError("unsupported", "该供应商尚未实现文本生成");
	}

	async stream(
		_request: ProviderChatRequest,
		_onDelta: ProviderDeltaHandler,
		_options: ProviderRequestOptions = {},
	): Promise<ProviderCompletion> {
		throw new ProviderConnectionError("unsupported", "该供应商尚未实现流式文本生成");
	}

	async probeStreaming(_request: ProviderChatRequest): Promise<boolean> {
		return false;
	}
}

function responsesInput(messages: readonly ChatMessage[]) {
	return messages.map(message => typeof message.content === "string" ? message : {
		role: message.role,
		content: message.content.map(part => part.type === "image_url"
			? { type: "input_image", image_url: part.image_url.url }
			: { type: "input_text", text: part.text }),
	});
}

function streamEvent(data: string): UnknownRecord {
	const payload = parseProviderJson(data);
	if (!payload || Array.isArray(payload)) throw new ProviderConnectionError("protocol", "流事件不是有效的 JSON 对象");
	return payload;
}

function streamFailure(payload: UnknownRecord, eventName: string): ProviderConnectionError {
	const code = asRecord(payload.error).code ?? payload.code;
	const detail = typeof payload.error === "string" ? payload.error : typeof code === "string" ? code : eventName;
	return new ProviderConnectionError("server", providerErrorMessage(payload, detail));
}

async function streamResponses(
	host: PluginHost, options: Omit<ProviderHttpStreamOptions, "format" | "onEvent">, onDelta: ProviderDeltaHandler,
): Promise<ProviderCompletion> {
	let text = "";
	let terminal: UnknownRecord | undefined;
	await host.providerHttpStream({ ...options, format: "sse", onEvent: data => {
		if (data === "[DONE]") return;
		const event = streamEvent(data);
		if (event.type === "error" || event.error) throw streamFailure(event, "Responses 返回错误事件");
		if (typeof event.type !== "string") throw new ProviderConnectionError("protocol", providerErrorMessage(event, "Responses 流事件缺少类型"));
		switch (event.type) {
			case "response.failed":
				throw streamFailure(asRecord(event.response), "Responses 生成失败");
			case "response.output_text.delta":
				if (typeof event.delta !== "string") throw new ProviderConnectionError("protocol", "Responses 正文增量缺少文本");
				text += emitProviderDelta(onDelta, event.delta);
				break;
			case "response.completed":
			case "response.incomplete": {
				const response = asRecord(event.response);
				const status = event.type === "response.completed" ? "completed" : "incomplete";
				if (!event.response || typeof event.response !== "object" || Array.isArray(event.response)) {
					throw new ProviderConnectionError("protocol", "Responses 终态事件缺少响应对象");
				}
				if (response.status !== undefined && response.status !== status) throw new ProviderConnectionError("protocol", "Responses 终态事件与响应状态不一致");
				if (status === "incomplete") {
					const reason = asRecord(response.incomplete_details).reason;
					if (typeof reason !== "string" || !reason.trim()) throw new ProviderConnectionError("protocol", "Responses 未提供生成中止原因");
				}
				terminal = { ...response, status };
				break;
			}
		}
	} });
	if (!terminal) throw new ProviderConnectionError("protocol", "Responses 流结束前未收到终态事件");
	return { text: extractOpenAIText(terminal) || text, raw: terminal };
}

export class OpenAIProvider extends LLMProvider {
	async headers(): Promise<Record<string, string>> {
		return {
			Authorization: `Bearer ${await this.getSecret(true)}`,
			"Content-Type": "application/json",
		};
	}

	async listModels(): Promise<ProviderModel[]> {
		const result = await this.request("v1/models", { headers: await this.headers() });
		return normalizeProviderModelList(this.requireJson(result, "模型列表"));
	}

	async complete(
		request: ProviderChatRequest,
		options: ProviderRequestOptions = {},
	): Promise<ProviderCompletion> {
		const result = await this.request("v1/responses", {
			method: "POST",
			headers: await this.headers(),
			body: {
				model: request.model || this.config.model,
				input: responsesInput(request.messages),
				...request.gptAnnotation,
				max_output_tokens: request.maxTokens || 256,
				...(request.responseSchema ? { text: { format: { type: "json_schema", strict: true, ...request.responseSchema } } } : {}),
				store: false,
			},
			timeoutMs: options.timeoutMs,
			registerCancel: options.registerCancel,
		});
		const payload = this.requireJson(result, "文本生成");
		return { text: extractOpenAIText(payload), raw: payload };
	}

	async stream(
		request: ProviderChatRequest,
		onDelta: ProviderDeltaHandler,
		options: ProviderRequestOptions = {},
	): Promise<ProviderCompletion> {
		return streamResponses(this.plugin, {
			url: buildProviderUrl(this.config.baseUrl, "v1/responses"),
			method: "POST",
			headers: await this.headers(),
			body: {
				model: request.model || this.config.model,
				input: responsesInput(request.messages),
				...request.gptAnnotation,
				max_output_tokens: request.maxTokens || 256,
				...(request.responseSchema ? { text: { format: { type: "json_schema", strict: true, ...request.responseSchema } } } : {}),
				store: false,
				stream: true,
			},
			timeoutMs: this.config.timeoutSeconds * 1000,
			registerCancel: options.registerCancel,
		}, onDelta);
	}

	async probeStreaming(request: ProviderChatRequest): Promise<boolean> {
		await this.stream({ ...request, maxTokens: request.maxTokens ?? 16 }, () => {});
		return true;
	}
}

export class AnthropicProvider extends LLMProvider {
	async headers(): Promise<Record<string, string>> {
		return {
			"x-api-key": await this.getSecret(true),
			"anthropic-version": "2023-06-01",
			"Content-Type": "application/json",
		};
	}

	async listModels(): Promise<ProviderModel[]> {
		const result = await this.request("v1/models?limit=1000", { headers: await this.headers() });
		return normalizeProviderModelList(this.requireJson(result, "模型列表"));
	}

	messageBody(request: ProviderChatRequest, stream = false) {
		const system = request.messages
			.filter((message) => message.role === "system")
			.map((message) => contentAsText(message.content))
			.join("\n");
		const messages = request.messages
			.filter((message) => message.role !== "system")
			.map((message) => ({ role: message.role, content: message.content }));
		return {
			model: request.model || this.config.model,
			system,
			messages,
			max_tokens: request.maxTokens || 256,
			stream,
		};
	}

	async complete(
		request: ProviderChatRequest,
		options: ProviderRequestOptions = {},
	): Promise<ProviderCompletion> {
		const result = await this.request("v1/messages", {
			method: "POST",
			headers: await this.headers(),
			body: this.messageBody(request),
			timeoutMs: options.timeoutMs,
			registerCancel: options.registerCancel,
		});
		const payload = this.requireJson(result, "文本生成");
		const text = Array.isArray(payload.content)
			? payload.content
				.map((item) => String(asRecord(item).text || ""))
				.filter(Boolean)
				.join("\n")
			: "";
		return { text, raw: payload };
	}

	async stream(
		request: ProviderChatRequest,
		onDelta: ProviderDeltaHandler,
		options: ProviderRequestOptions = {},
	): Promise<ProviderCompletion> {
		let text = "";
		await this.plugin.providerHttpStream({
			url: buildProviderUrl(this.config.baseUrl, "v1/messages"),
			method: "POST",
			headers: await this.headers(),
			body: this.messageBody(request, true),
			timeoutMs: this.config.timeoutSeconds * 1000,
			format: "sse",
			registerCancel: options.registerCancel,
			onEvent: (data) => {
				const payload = parseProviderJson(data);
				const delta = payload?.type === "content_block_delta"
					? asRecord(payload.delta).text
					: "";
				text += emitProviderDelta(onDelta, delta);
			},
		});
		return { text };
	}

	async probeStreaming(request: ProviderChatRequest): Promise<boolean> {
		await this.request("v1/messages", {
			method: "POST",
			headers: await this.headers(),
			body: this.messageBody(request, true),
		});
		return true;
	}
}

export class OpenAICompatibleProvider extends LLMProvider {
	async headers(): Promise<Record<string, string>> {
		const secret = await this.getSecret(false);
		return {
			...(secret ? { Authorization: `Bearer ${secret}` } : {}),
			"Content-Type": "application/json",
		};
	}

	async listModels(): Promise<ProviderModel[]> {
		const result = await this.request("v1/models", { headers: await this.headers() });
		return normalizeProviderModelList(this.requireJson(result, "模型列表"));
	}

	chatBody(request: ProviderChatRequest, stream = false): ProviderRequestBody {
		const body: ProviderRequestBody = {
			model: request.model || this.config.model,
			messages: request.messages,
			max_tokens: request.maxTokens || 256,
			stream,
			...(stream ? { stream_options: { include_usage: true } } : {}),
			...(request.responseSchema ? { response_format: { type: "json_schema", json_schema: { ...request.responseSchema, strict: true } } } : {}),
			...(request.disableReasoning && supportsFastCoordination(this.config.baseUrl, request.model || this.config.model) ? { enable_thinking: false } : {}),
		};
		const webSearch = request.webSearch;
		if (webSearch?.protocol === "qwen") {
			body.enable_search = true;
			body.search_options = { forced_search: true, search_strategy: "standard" };
		} else if (webSearch?.protocol === "openrouter") {
			body.plugins = [{ id: "web_search", max_results: webSearch.maxResults || 5 }];
		} else if (webSearch?.protocol === "zhipu") {
			body.tools = [{ type: "web_search", web_search: { enable: true } }];
		}
		return body;
	}

	// DeepSeek exposes web search only through its Responses API
	// (input/instructions shape, server-executed web_search tool), not through
	// chat/completions.
	private usesResponsesApi(request: ProviderChatRequest): boolean {
		return request.webSearch?.protocol === "deepseek";
	}

	private responsesBody(request: ProviderChatRequest, stream: boolean) {
		const system = request.messages
			.filter((message) => message.role === "system")
			.map((message) => contentAsText(message.content))
			.join("\n");
		const input = request.messages
			.filter((message) => message.role !== "system")
			.map((message) => ({ role: message.role, content: contentAsText(message.content) }));
		return {
			model: request.model || this.config.model,
			...(system ? { instructions: system } : {}),
			input,
			max_output_tokens: request.maxTokens || 256,
			tools: [{ type: "web_search" }],
			store: false,
			stream,
		};
	}

	async complete(
		request: ProviderChatRequest,
		options: ProviderRequestOptions = {},
	): Promise<ProviderCompletion> {
		if (this.usesResponsesApi(request)) {
			const result = await this.request("responses", {
				method: "POST",
				headers: await this.headers(),
				body: this.responsesBody(request, false),
				timeoutMs: options.timeoutMs,
				registerCancel: options.registerCancel,
			});
			const payload = this.requireJson(result, "文本生成");
			return { text: extractOpenAIText(payload), raw: payload };
		}
		const result = await this.request("v1/chat/completions", {
			method: "POST",
			headers: await this.headers(),
			body: this.chatBody(request),
			timeoutMs: options.timeoutMs,
			registerCancel: options.registerCancel,
		});
		const payload = this.requireJson(result, "文本生成");
		return { text: extractOpenAIText(payload), raw: payload };
	}

	async stream(
		request: ProviderChatRequest,
		onDelta: ProviderDeltaHandler,
		options: ProviderRequestOptions = {},
	): Promise<ProviderCompletion> {
		if (this.usesResponsesApi(request)) {
			return streamResponses(this.plugin, {
				url: buildProviderUrl(this.config.baseUrl, "responses"),
				method: "POST",
				headers: await this.headers(),
				body: this.responsesBody(request, true),
				timeoutMs: (options.timeoutMs || this.config.timeoutSeconds * 1000),
				registerCancel: options.registerCancel,
			}, onDelta);
		}
		let text = "";
		let terminal: UnknownRecord | undefined, usage: unknown;
		await this.plugin.providerHttpStream({
			url: buildProviderUrl(this.config.baseUrl, "v1/chat/completions"),
			method: "POST",
			headers: await this.headers(),
			body: this.chatBody(request, true),
			timeoutMs: (options.timeoutMs || this.config.timeoutSeconds * 1000),
			format: "sse",
			registerCancel: options.registerCancel,
			onEvent: (data) => {
				if (data === "[DONE]") return;
				const payload = streamEvent(data);
				if (payload.error || payload.type === "error") {
					throw streamFailure(payload, "Chat Completions 生成失败");
				}
				if (!Array.isArray(payload.choices) || (payload.object !== undefined && payload.object !== "chat.completion.chunk")) {
					throw new ProviderConnectionError("protocol", providerErrorMessage(payload, "未收到有效的 Chat Completions 流事件"));
				}
				// With include_usage the final chunk has usage and an empty choices array.
				if (payload.usage != null) usage = payload.usage;
				if (!payload.choices.length) return;
				const choice = asRecord(payload.choices[0]);
				if (choice.message !== undefined) throw new ProviderConnectionError("protocol", "收到了非流式 Chat Completions 响应");
				const content = asRecord(choice.delta).content;
				if (content != null) {
					if (typeof content !== "string") throw new ProviderConnectionError("protocol", "Chat Completions 正文增量不是文本");
					text += emitProviderDelta(onDelta, content);
				}
				if (choice.finish_reason != null) {
					if (typeof choice.finish_reason !== "string" || !["stop", "length", "content_filter", "tool_calls", "function_call"].includes(choice.finish_reason)) {
						throw new ProviderConnectionError("protocol", providerErrorMessage(choice, "未知的 Chat Completions 停止原因：" + choice.finish_reason));
					}
					terminal = payload;
				}
			},
		});
		if (!terminal) throw new ProviderConnectionError("protocol", "Chat Completions 流结束前未收到 finish_reason");
		return { text, raw: { ...terminal, ...(usage == null ? {} : { usage }) } };
	}

	async probeStreaming(request: ProviderChatRequest): Promise<boolean> {
		await this.stream(request, () => {});
		return true;
	}
}

export class OllamaProvider extends LLMProvider {
	async headers(): Promise<Record<string, string>> {
		const secret = await this.getSecret(false);
		return {
			...(secret ? { Authorization: `Bearer ${secret}` } : {}),
			"Content-Type": "application/json",
		};
	}

	async listModels(): Promise<ProviderModel[]> {
		const result = await this.request("api/tags", { headers: await this.headers() });
		return normalizeProviderModelList(this.requireJson(result, "模型列表"));
	}

	chatBody(request: ProviderChatRequest, stream = false) {
		return {
			model: request.model || this.config.model,
			messages: request.messages,
			stream,
			options: { num_predict: request.maxTokens || 256 },
		};
	}

	async complete(
		request: ProviderChatRequest,
		options: ProviderRequestOptions = {},
	): Promise<ProviderCompletion> {
		const result = await this.request("api/chat", {
			method: "POST",
			headers: await this.headers(),
			body: this.chatBody(request),
			timeoutMs: options.timeoutMs,
			registerCancel: options.registerCancel,
		});
		const payload = this.requireJson(result, "文本生成");
		return { text: String(asRecord(payload.message).content || ""), raw: payload };
	}

	async stream(
		request: ProviderChatRequest,
		onDelta: ProviderDeltaHandler,
		options: ProviderRequestOptions = {},
	): Promise<ProviderCompletion> {
		let text = "";
		await this.plugin.providerHttpStream({
			url: buildProviderUrl(this.config.baseUrl, "api/chat"),
			method: "POST",
			headers: await this.headers(),
			body: this.chatBody(request, true),
			timeoutMs: this.config.timeoutSeconds * 1000,
			format: "ndjson",
			registerCancel: options.registerCancel,
			onEvent: (data) => {
				const payload = parseProviderJson(data);
				text += emitProviderDelta(onDelta, asRecord(payload?.message).content);
			},
		});
		return { text };
	}

	async probeStreaming(request: ProviderChatRequest): Promise<boolean> {
		await this.request("api/chat", {
			method: "POST",
			headers: await this.headers(),
			body: this.chatBody(request, true),
		});
		return true;
	}
}

export class LMStudioProvider extends OpenAICompatibleProvider {}

export class CodexCliProvider extends LLMProvider {
	constructor(
		plugin: PluginHost,
		config: Omit<ProviderRuntimeConfig, "type" | "baseUrl">,
	) {
		super(plugin, {
			...config,
			type: "codex-cli",
			baseUrl: "Codex CLI",
			capabilities: { streaming: false, pdf: true, vision: true },
		});
	}

	async listModels(): Promise<ProviderModel[]> {
		return MODEL_OPTIONS.map((model) => ({
			id: model.id,
			name: model.label,
			ownedBy: "Codex",
		}));
	}

	async complete(
		_request: ProviderChatRequest,
		_options: ProviderRequestOptions = {},
	): Promise<ProviderCompletion> {
		throw new ProviderConnectionError(
			"delegated",
			"Codex CLI 生成仍由现有 dashboard runner 管理，不通过 Direct API 适配器调用",
		);
	}

	async testConnection(): Promise<ProviderConnectionTestResult> {
		return this.plugin.probeCodexCliConnection();
	}
}
