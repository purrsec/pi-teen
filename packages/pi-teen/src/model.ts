import type { Api, Model } from "@earendil-works/pi-ai";
import type { TeacherConfig } from "./config.ts";

/**
 * Construct a pi-ai Model<Api> pointing at ANY custom or standard teacher endpoint
 * (Strata, vLLM, SGLang, Moonshot/Kimi, DeepSeek, OpenRouter, Anthropic, Google, etc.).
 */
export function buildTeacherModel(cfg: TeacherConfig): Model<Api> {
	return {
		id: cfg.model,
		name: cfg.name ?? `${cfg.provider}/${cfg.model}`,
		api: cfg.api,
		provider: cfg.provider,
		baseUrl: cfg.base_url,
		reasoning: cfg.reasoning,
		input: ["text"],
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow: cfg.context_window,
		maxTokens: cfg.max_tokens,
		headers: cfg.headers,
		compat: cfg.compat,
	};
}
