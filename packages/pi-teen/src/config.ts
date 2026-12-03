import { readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, OpenAICompletionsCompat } from "@earendil-works/pi-ai";
import YAML from "yaml";

export interface TeacherConfig {
	/** Provider name recorded in traces/models (e.g. "custom", "moonshot", "strata", "anthropic") */
	provider: string;
	/** Wire API protocol: "openai-completions" | "openai-responses" | "anthropic-messages" | "google-generative-ai" */
	api: Api;
	/** Base URL of the LLM endpoint (e.g. "http://192.168.7.90:8081/v1" or "https://api.moonshot.ai/v1") */
	base_url: string;
	/** API key (supports ${ENV_VAR} interpolation) */
	api_key?: string;
	/** Served model ID */
	model: string;
	/** Optional display name */
	name?: string;
	/** Whether model supports reasoning/thinking tokens */
	reasoning: boolean;
	/** Thinking effort level: off | minimal | low | medium | high | xhigh | max */
	thinking: ThinkingLevel;
	/** Sampling temperature */
	temperature: number;
	/** Max output tokens per LLM turn */
	max_tokens: number;
	/** Context window size */
	context_window: number;
	/** Optional per-endpoint max concurrent tasks (useful to stay under provider RPM limits) */
	max_concurrency?: number;
	/** Optional minimum delay in ms between consecutive LLM requests on this teacher profile */
	min_request_interval_ms?: number;
	/** Extra HTTP headers sent to the teacher endpoint */
	headers?: Record<string, string>;
	/** OpenAI-compatible protocol tweaks (supportsDeveloperRole, maxTokensField, thinkingFormat, etc.) */
	compat?: OpenAICompletionsCompat;
}

export interface McpServerYamlConfig {
	/** Transport type: "stdio" or "http" */
	transport?: "stdio" | "http";
	/** Stdio command */
	command?: string;
	/** Stdio arguments */
	args?: string[];
	/** Extra env vars for stdio server */
	env?: Record<string, string>;
	/** Working directory for stdio server */
	cwd?: string;
	/** HTTP/SSE endpoint URL */
	url?: string;
	/** Extra headers for HTTP MCP */
	headers?: Record<string, string>;
	/** Request timeout in ms */
	timeout_ms?: number;
}

export interface SandboxConfig {
	/**
	 * Execution backend for the `bash` tool:
	 * - "gondolin": persistent local Linux microVM (libkrun/KVM, zero Docker daemon, harness pass-through)
	 * - "docker": disposable container per command
	 * - "host": direct bash in workspace cwd
	 */
	mode: "host" | "gondolin" | "docker";
	/** Optional image selector / path (Gondolin asset dir or tag, or Docker image) */
	image?: string;
	/** Network policy ("none" blocks all outbound internet access to prevent web-search cheating) */
	network: string;
	/** Optional allowlisted hosts when mode === "gondolin" and network !== "none" */
	allowed_hosts?: string[];
	/** MicroVM memory size for gondolin (default: "2G") */
	memory?: string;
	/** MicroVM vCPU count for gondolin (default: 2) */
	cpus?: number;
	/** Optional extra docker flags */
	extra_args?: string[];
}

export interface AgentYamlConfig {
	/** Default working directory for single-task runs */
	cwd?: string;
	/** Base system prompt (overrides default coding/audit prompt if set) */
	system_prompt?: string;
	/** Extra text appended to the system prompt */
	append_system_prompt?: string;
	/** Allowed built-in tool names: read, write, edit, bash, grep, find, ls, ask_question_to_human */
	tools: string[];
	/** Maximum assistant turns per task (loop protection) */
	max_turns: number;
	/** Hard wall-clock timeout per task in seconds */
	timeout_s: number;
	/** Paths to Pi skill files (.md) or directories containing skills */
	skills: string[];
	/** How skills are injected into the system prompt: "inline" (full skill text) or "index" (Pi catalog) */
	skill_mode: "inline" | "index";
	/** MCP servers to connect and expose as tools */
	mcp_servers: Record<string, McpServerYamlConfig>;
	/** Bash execution sandbox */
	sandbox: SandboxConfig;
}

export interface RecordingConfig {
	/** Save full raw Pi event/message JSONL per task in <output_dir>/sessions/<id>.jsonl */
	save_raw_session: boolean;
	/** Export SFT training JSONL to <output_dir>/sft.jsonl */
	save_sft_jsonl: boolean;
	/** Only export tasks whose external verifier passed (when a verifier is configured) */
	only_verified_pass_for_sft: boolean;
	/** Probability [0..1] of stripping the skill block from system prompt in exported SFT (Context Distillation) */
	skill_dropout: number;
	/** Deterministic seed for skill_dropout */
	skill_dropout_seed: number;
	/** Set train_mask=0 on system, user, and toolResult turns (1 only on assistant turns) */
	mask_tool_results: boolean;
	/** Max repeated identical tool calls before flagging loop=true */
	max_repeated_tool_calls: number;
	/** Minimum number of non-escalation tool calls required to export a trace to SFT (default 1) */
	min_tool_calls: number;
	/** Exclude traces that invoked `ask_question_to_human` from sft.jsonl (default true) */
	reject_asked_human_for_sft: boolean;
}

export interface TaskSpec {
	id: string;
	prompt: string;
	cwd?: string;
	skills?: string[];
	domain?: string;
	mode?: string;
	/** Optional named teacher profile from config `teachers.<name>` (e.g. "blue" or "red") */
	teacher?: string;
	thinking?: ThinkingLevel;
	max_turns?: number;
	timeout_s?: number;
	/** External verifier command executed OUTSIDE the workspace after the agent finishes (exit 0 = pass) */
	verifier?: string;
	/** Per-task environment variables merged into stdio MCP servers (never placed inside workspace) */
	mcp_env?: Record<string, string>;
	/** Optional allowlist of configured MCP server names to attach for this task (e.g. ["re", "web"]) */
	mcp_servers?: string[];
	/** Optional denylist of configured MCP server names to exclude for this task (e.g. ["web"]) */
	disable_mcp?: string[];
	/** Private metadata stored only in manifest/oracle logs (never shown to agent) */
	meta?: Record<string, unknown>;
}

export interface BatchConfig {
	/** Path to a JSONL file of TaskSpec objects, or a directory containing <id>/task.json files */
	tasks_path?: string;
	/** Number of parallel task workers */
	concurrency: number;
	/** Skip tasks whose ID already appears in <output_dir>/manifest.jsonl */
	resume: boolean;
}

export interface PiTeenConfig {
	output_dir: string;
	teacher: TeacherConfig;
	/** Optional named teacher endpoints (e.g. `{ blue: ..., red: ... }`) selected per task via `TaskSpec.teacher` */
	teachers?: Record<string, TeacherConfig>;
	agent: AgentYamlConfig;
	recording: RecordingConfig;
	batch: BatchConfig;
	/** Optional default prompt for single-run mode */
	prompt?: string;
	/** Optional task ID for single-run mode */
	task_id?: string;
	/** Optional external verifier command for single-run mode */
	verifier?: string;
}

/**
 * Resolve the effective Teacher endpoint for a task.
 * If `task.teacher` is set, it MUST exist in `cfg.teachers` (never silently falls back to default,
 * so a red-team task can never accidentally leak to a blue-team endpoint).
 */
export function resolveTaskTeacher(
	cfg: PiTeenConfig,
	task: Pick<TaskSpec, "id" | "teacher">,
): { profile: string; teacher: TeacherConfig } {
	const requested = task.teacher?.trim();
	if (!requested) {
		return { profile: "default", teacher: cfg.teacher };
	}
	const found = cfg.teachers?.[requested];
	if (!found) {
		const avail = cfg.teachers ? Object.keys(cfg.teachers).join(", ") : "(none)";
		throw new Error(
			`Task "${task.id}" requests teacher profile "${requested}", but cfg.teachers only defines: ${avail}`,
		);
	}
	return { profile: requested, teacher: found };
}

/**
 * Filter configured MCP servers for a specific task (`mcp_servers` allowlist and/or `disable_mcp` denylist)
 * and merge any per-task `mcp_env` variables into remaining stdio servers.
 */
export function selectTaskMcpServers(
	servers: Record<string, McpServerYamlConfig>,
	task: Pick<TaskSpec, "mcp_servers" | "disable_mcp" | "mcp_env">,
): Record<string, McpServerYamlConfig> {
	const allow = task.mcp_servers ? new Set(task.mcp_servers) : undefined;
	const deny = task.disable_mcp ? new Set(task.disable_mcp) : undefined;
	const taskEnv = task.mcp_env;
	const hasEnv = Boolean(taskEnv && Object.keys(taskEnv).length > 0);
	const out: Record<string, McpServerYamlConfig> = {};

	for (const [serverName, serverCfg] of Object.entries(servers)) {
		if (allow && !allow.has(serverName)) continue;
		if (deny?.has(serverName)) continue;
		const transportKind = serverCfg.transport ?? (serverCfg.url ? "http" : "stdio");
		if (hasEnv && transportKind === "stdio") {
			out[serverName] = {
				...serverCfg,
				env: {
					...(serverCfg.env ?? {}),
					...taskEnv,
				},
			};
		} else {
			out[serverName] = serverCfg;
		}
	}
	return out;
}

/** Plain `${VAR}` reference, no default. */
const ENV_PLAIN_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
/** `${VAR:-default}` where the default cannot itself contain braces (resolve inner refs first). */
const ENV_DEFAULT_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*):-([^${}]*)\}/g;
/** `${VAR:-default}` left with unresolved braces inside the default (last-resort tolerant match). */
const ENV_DEFAULT_LOOSE_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*):-([^{}]*)\}/g;

/**
 * Resolve `${VAR}` and `${VAR:-fallback}`. Nested defaults such as
 * `${TEACHER_API_KEY:-${STRATA_API_KEY}}` work too: inner references are
 * substituted first (iteratively), then the enclosing default is evaluated.
 */
function interpolateString(input: string): string {
	let out = input;
	for (let pass = 0; pass < 8; pass++) {
		const before = out;
		out = out.replace(ENV_PLAIN_RE, (_m, varName: string) => process.env[varName] ?? "");
		out = out.replace(ENV_DEFAULT_RE, (_m, varName: string, fallback: string) => {
			const v = process.env[varName];
			return v !== undefined && v !== "" ? v : fallback;
		});
		out = out.replace(ENV_DEFAULT_LOOSE_RE, (_m, varName: string, fallback: string) => {
			const v = process.env[varName];
			const clean = fallback.replace(/^\$\{?/, "").replace(/\}?$/, "");
			return v !== undefined && v !== "" ? v : clean;
		});
		if (out === before) break;
	}
	return out;
}

function interpolateEnv(value: unknown): unknown {
	if (typeof value === "string") {
		return interpolateString(value);
	}
	if (Array.isArray(value)) {
		return value.map((item) => interpolateEnv(item));
	}
	if (value !== null && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			out[k] = interpolateEnv(v);
		}
		return out;
	}
	return value;
}

function resolveMaybeRelative(baseDir: string, p: string): string {
	return isAbsolute(p) ? p : resolve(baseDir, p);
}

function parseTeacherConfig(
	raw: Record<string, unknown>,
	label: string,
	absConfigPath: string,
	defaults?: TeacherConfig,
): TeacherConfig {
	const modelRaw = typeof raw.model === "string" && raw.model.trim() ? raw.model.trim() : defaults?.model;
	if (!modelRaw) {
		throw new Error(`Missing required field "${label}.model" in ${absConfigPath}`);
	}
	const baseUrlRaw = typeof raw.base_url === "string" && raw.base_url.trim() ? raw.base_url.trim() : defaults?.base_url;
	if (!baseUrlRaw) {
		throw new Error(`Missing required field "${label}.base_url" in ${absConfigPath}`);
	}
	const apiKey =
		typeof raw.api_key === "string"
			? raw.api_key.length > 0
				? raw.api_key
				: undefined
			: defaults?.api_key;
	const rawMaxConc = raw.max_concurrency === undefined ? undefined : Number(raw.max_concurrency);
	if (rawMaxConc !== undefined && (!Number.isInteger(rawMaxConc) || rawMaxConc < 1)) {
		throw new Error(`Invalid ${label}.max_concurrency: expected a positive integer`);
	}
	const maxConcurrency = rawMaxConc ?? defaults?.max_concurrency;
	const rawMinInterval =
		raw.min_request_interval_ms === undefined ? undefined : Number(raw.min_request_interval_ms);
	if (rawMinInterval !== undefined && (!Number.isFinite(rawMinInterval) || rawMinInterval < 0)) {
		throw new Error(`Invalid ${label}.min_request_interval_ms: expected a non-negative number`);
	}
	const minRequestIntervalMs =
		rawMinInterval !== undefined ? Math.floor(rawMinInterval) : defaults?.min_request_interval_ms;
	return {
		provider:
			typeof raw.provider === "string" && raw.provider.trim()
				? raw.provider.trim()
				: (defaults?.provider ?? "custom"),
		api: (
			typeof raw.api === "string" && raw.api.trim()
				? raw.api.trim()
				: (defaults?.api ?? "openai-completions")
		) as Api,
		base_url: baseUrlRaw,
		api_key: apiKey,
		model: modelRaw,
		name: typeof raw.name === "string" ? raw.name : defaults?.name,
		reasoning: typeof raw.reasoning === "boolean" ? raw.reasoning : (defaults?.reasoning ?? true),
		thinking: (typeof raw.thinking === "string" ? raw.thinking : (defaults?.thinking ?? "high")) as ThinkingLevel,
		temperature: typeof raw.temperature === "number" ? raw.temperature : (defaults?.temperature ?? 0.2),
		max_tokens: typeof raw.max_tokens === "number" ? raw.max_tokens : (defaults?.max_tokens ?? 8192),
		context_window: typeof raw.context_window === "number" ? raw.context_window : (defaults?.context_window ?? 131072),
		max_concurrency: maxConcurrency,
		min_request_interval_ms: minRequestIntervalMs,
		headers:
			raw.headers && typeof raw.headers === "object"
				? (raw.headers as Record<string, string>)
				: defaults?.headers,
		compat:
			raw.compat && typeof raw.compat === "object"
				? (raw.compat as OpenAICompletionsCompat)
				: defaults?.compat,
	};
}

export function loadPiTeenConfig(configPath: string): PiTeenConfig {
	const absConfigPath = resolve(configPath);
	const configDir = dirname(absConfigPath);
	const rawText = readFileSync(absConfigPath, "utf-8");
	const parsed = interpolateEnv(YAML.parse(rawText)) as Record<string, unknown>;
	if (!parsed || typeof parsed !== "object") {
		throw new Error(`Invalid YAML configuration in ${absConfigPath}`);
	}

	const outputDirRaw = parsed.output_dir;
	if (typeof outputDirRaw !== "string" || !outputDirRaw.trim()) {
		throw new Error(`Missing required field "output_dir" in ${absConfigPath}`);
	}

	const t = (parsed.teacher ?? {}) as Record<string, unknown>;
	const teacher = parseTeacherConfig(t, "teacher", absConfigPath);

	let teachers: Record<string, TeacherConfig> | undefined;
	if (parsed.teachers && typeof parsed.teachers === "object" && !Array.isArray(parsed.teachers)) {
		teachers = {};
		for (const [profileName, rawProfile] of Object.entries(parsed.teachers as Record<string, unknown>)) {
			if (!rawProfile || typeof rawProfile !== "object") continue;
			teachers[profileName] = parseTeacherConfig(
				rawProfile as Record<string, unknown>,
				`teachers.${profileName}`,
				absConfigPath,
				teacher,
			);
		}
		if (Object.keys(teachers).length === 0) teachers = undefined;
	}

	const a = (parsed.agent ?? {}) as Record<string, unknown>;
	const s = (a.sandbox ?? {}) as Record<string, unknown>;
	const rawSkills = Array.isArray(a.skills) ? (a.skills as string[]) : [];

	const agent: AgentYamlConfig = {
		cwd: typeof a.cwd === "string" && a.cwd.trim() ? resolveMaybeRelative(configDir, a.cwd.trim()) : undefined,
		system_prompt: typeof a.system_prompt === "string" ? a.system_prompt : undefined,
		append_system_prompt: typeof a.append_system_prompt === "string" ? a.append_system_prompt : undefined,
		tools: Array.isArray(a.tools)
			? (a.tools as string[]).map(String)
			: ["read", "bash", "edit", "write", "grep", "find", "ls", "ask_question_to_human"],
		max_turns: typeof a.max_turns === "number" ? a.max_turns : 12,
		timeout_s: typeof a.timeout_s === "number" ? a.timeout_s : 300,
		skills: rawSkills.map((p) => resolveMaybeRelative(configDir, String(p))),
		skill_mode: a.skill_mode === "index" ? "index" : "inline",
		mcp_servers:
			a.mcp_servers && typeof a.mcp_servers === "object"
				? (a.mcp_servers as Record<string, McpServerYamlConfig>)
				: {},
		sandbox: {
			mode: s.mode === "gondolin" ? "gondolin" : s.mode === "docker" ? "docker" : "host",
			image: typeof s.image === "string" && s.image.trim() ? s.image.trim() : undefined,
			network: typeof s.network === "string" && s.network.trim() ? s.network.trim() : "none",
			allowed_hosts: Array.isArray(s.allowed_hosts) ? (s.allowed_hosts as string[]).map(String) : undefined,
			memory: typeof s.memory === "string" && s.memory.trim() ? s.memory.trim() : undefined,
			cpus: typeof s.cpus === "number" && s.cpus > 0 ? Math.floor(s.cpus) : undefined,
			extra_args: Array.isArray(s.extra_args) ? (s.extra_args as string[]).map(String) : undefined,
		},
	};

	const r = (parsed.recording ?? {}) as Record<string, unknown>;
	const recording: RecordingConfig = {
		save_raw_session: r.save_raw_session !== false,
		save_sft_jsonl: r.save_sft_jsonl !== false,
		only_verified_pass_for_sft: r.only_verified_pass_for_sft !== false,
		skill_dropout: typeof r.skill_dropout === "number" ? r.skill_dropout : 0.8,
		skill_dropout_seed: typeof r.skill_dropout_seed === "number" ? r.skill_dropout_seed : 42,
		mask_tool_results: r.mask_tool_results !== false,
		max_repeated_tool_calls: typeof r.max_repeated_tool_calls === "number" ? r.max_repeated_tool_calls : 3,
		min_tool_calls: typeof r.min_tool_calls === "number" && r.min_tool_calls >= 0 ? Math.floor(r.min_tool_calls) : 1,
		reject_asked_human_for_sft: r.reject_asked_human_for_sft !== false,
	};

	const b = (parsed.batch ?? {}) as Record<string, unknown>;
	const batch: BatchConfig = {
		tasks_path:
			typeof b.tasks_path === "string" && b.tasks_path.trim()
				? resolveMaybeRelative(configDir, b.tasks_path.trim())
				: undefined,
		concurrency: typeof b.concurrency === "number" && b.concurrency > 0 ? Math.floor(b.concurrency) : 1,
		resume: b.resume !== false,
	};

	return {
		output_dir: resolveMaybeRelative(configDir, outputDirRaw.trim()),
		teacher,
		teachers,
		agent,
		recording,
		batch,
		prompt: typeof parsed.prompt === "string" ? parsed.prompt : undefined,
		task_id: typeof parsed.task_id === "string" ? parsed.task_id : undefined,
		verifier: typeof parsed.verifier === "string" ? parsed.verifier : undefined,
	};
}
