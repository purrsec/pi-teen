import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { Agent, type AgentEvent } from "@earendil-works/pi-agent-core";
import { type AssistantMessageEvent, createAssistantMessageEventStream } from "@earendil-works/pi-ai";
import { streamSimple } from "@earendil-works/pi-ai/compat";
import {
	type PiTeenConfig,
	resolveTaskTeacher,
	selectTaskMcpServers,
	type TaskSpec,
} from "./config.ts";
import { connectMcpServers } from "./mcp.ts";
import { buildTeacherModel } from "./model.ts";
import { recordTaskOutput, type TaskRunOutcome, type VerifierResult } from "./recorder.ts";
import { createPausableDeadline } from "./deadline.ts";
import { createTaskSandbox } from "./sandbox.ts";
import { runProfileQueue } from "./scheduler.ts";
import { formatSkillsSection, loadSkills } from "./skills.ts";
import { createHeadlessTools } from "./tools.ts";

const DEFAULT_SYSTEM_PROMPT = [
	"You are an expert technical & security engineer working autonomously inside an isolated workspace.",
	"Work independently from start to finish. Do NOT ask the human anything unless completing the task genuinely requires modifying files the human did not ask to modify, performing an out-of-scope action, or when you seriously hesitate about the legitimacy of touching a resource.",
	"Only in those exceptional cases, call `ask_question_to_human` with concise structured options rather than asking in plain text.",
	"Otherwise, always inspect files, verify hypotheses with the available tools, make sound engineering decisions, and complete the requested deliverable autonomously.",
	"Before each tool call, state concisely why you are invoking it and what you expect to verify.",
	"Be precise, minimal, and evidence-grounded.",
].join("\n");

function runExternalVerifier(command: string, workspaceDir: string, timeoutMs = 120_000): Promise<VerifierResult> {
	return new Promise((resolvePromise) => {
		const child = spawn("bash", ["-c", command], {
			cwd: workspaceDir,
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env, PI_TEEN_WORKSPACE: workspaceDir },
		});
		let out = "";
		const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
		child.stdout.on("data", (d: Buffer) => {
			out += d.toString("utf-8");
		});
		child.stderr.on("data", (d: Buffer) => {
			out += d.toString("utf-8");
		});
		child.on("error", (err) => {
			clearTimeout(timer);
			resolvePromise({ ran: true, passed: false, exitCode: -1, output: err.message });
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			resolvePromise({
				ran: true,
				passed: code === 0,
				exitCode: code,
				output: out.trim().slice(0, 4000),
			});
		});
	});
}

function copySkillDir(src: string, dst: string): void {
	mkdirSync(dst, { recursive: true });
	for (const entry of readdirSync(src, { withFileTypes: true })) {
		const s = join(src, entry.name);
		const d = join(dst, entry.name);
		if (entry.isDirectory()) copySkillDir(s, d);
		else copyFileSync(s, d);
	}
}

const RETRY_DELAYS_MS = [3_000, 6_000, 12_000, 24_000, 45_000];
const lastRequestStartByProfile = new Map<string, number>();

async function paceProfileRequest(profile: string, minIntervalMs: number | undefined, signal?: AbortSignal): Promise<void> {
	if (!minIntervalMs || minIntervalMs <= 0) return;
	const now = Date.now();
	const last = lastRequestStartByProfile.get(profile) ?? 0;
	const waitMs = last + minIntervalMs - now;
	if (waitMs > 0) {
		await sleepAbortable(waitMs, signal);
	}
	lastRequestStartByProfile.set(profile, Date.now());
}
const RETRYABLE_ERROR_RE =
	/\b(429|502|503|504)\b|overloaded|rate[_\s-]?limit|too many requests|max_wait_ms|temporarily unavailable|model is unavailable|service unavailable|internal server error|bad gateway|gateway timeout|request timed out|econnreset|etimedout|fetch failed|socket hang up|network error/i;

const CONTEXT_COMPACT_THRESHOLD_CHARS = 240_000;
const CONTEXT_KEEP_RECENT_MESSAGES = 12;
const COMPACTED_TOOL_RESULT_MAX_CHARS = 1_200;

function estimateMessagesChars(messages: Parameters<typeof streamSimple>[1]["messages"]): number {
	let total = 0;
	for (const m of messages) {
		const content = m.content;
		if (typeof content === "string") {
			total += content.length;
		} else if (Array.isArray(content)) {
			for (const b of content) {
				if (b.type === "text") total += b.text.length;
				else if (b.type === "thinking") total += b.thinking.length;
				else if (b.type === "toolCall") total += JSON.stringify(b.arguments ?? {}).length + b.name.length;
			}
		}
	}
	return total;
}

/**
 * Shallow-compact old oversized `toolResult` messages only when total context size crosses
 * `maxContextChars` (default 240k chars ≈ 60–75k tokens). Preserves the most recent turns verbatim
 * and leaves normal-sized sessions completely untouched (preserving KV cache).
 */
export function compactContextMessages<T extends Parameters<typeof streamSimple>[1]["messages"]>(
	messages: T,
	maxContextChars = CONTEXT_COMPACT_THRESHOLD_CHARS,
	keepRecent = CONTEXT_KEEP_RECENT_MESSAGES,
): T {
	if (messages.length <= keepRecent) return messages;
	if (estimateMessagesChars(messages) <= maxContextChars) return messages;

	const cutoff = messages.length - keepRecent;
	const compacted = messages.map((msg, idx) => {
		if (idx >= cutoff || msg.role !== "toolResult" || !Array.isArray(msg.content)) {
			return msg;
		}
		let changed = false;
		const newContent = msg.content.map((block) => {
			if (block.type !== "text" || block.text.length <= COMPACTED_TOOL_RESULT_MAX_CHARS) {
				return block;
			}
			changed = true;
			const head = Math.floor(COMPACTED_TOOL_RESULT_MAX_CHARS * 0.65);
			const tail = COMPACTED_TOOL_RESULT_MAX_CHARS - head;
			return {
				...block,
				text: `${block.text.slice(0, head)}\n... [earlier tool output compacted: ${block.text.length - COMPACTED_TOOL_RESULT_MAX_CHARS} chars omitted] ...\n${block.text.slice(-tail)}`,
			};
		});
		return changed ? { ...msg, content: newContent } : msg;
	});
	return compacted as T;
}

function isRetryableStreamError(msg: string | undefined): boolean {
	return Boolean(msg && RETRYABLE_ERROR_RE.test(msg));
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolvePromise, rejectPromise) => {
		if (signal?.aborted) {
			rejectPromise(new Error("aborted"));
			return;
		}
		const onAbort = () => {
			clearTimeout(timer);
			rejectPromise(new Error("aborted"));
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener("abort", onAbort);
			resolvePromise();
		}, ms);
		signal?.addEventListener("abort", onAbort, { once: true });
	});
}

/**
 * Wrap `streamSimple` with exponential backoff retry on transient HTTP/router errors
 * (429 / 502 / 503 / 504 / Overloaded / network resets) occurring before streaming starts.
 */
function streamSimpleWithRetry(
	model: Parameters<typeof streamSimple>[0],
	context: Parameters<typeof streamSimple>[1],
	options: Parameters<typeof streamSimple>[2],
	taskLabel: string,
	onProviderWait?: (waiting: boolean) => void,
	pace?: { profile: string; minIntervalMs?: number },
) {
	const outer = createAssistantMessageEventStream();

	void (async () => {
		const maxAttempts = RETRY_DELAYS_MS.length + 1;
		for (let attempt = 1; attempt <= maxAttempts; attempt++) {
			// Provider queue time (pacing, 429/503 wait, TTFT) is not agent work: freeze the budget.
			onProviderWait?.(true);
			if (pace?.minIntervalMs) {
				try {
					await paceProfileRequest(pace.profile, pace.minIntervalMs, options?.signal);
				} catch {
					onProviderWait?.(false);
					outer.end();
					return;
				}
			}
			const inner = streamSimple(model, context, options);
			const buffered: AssistantMessageEvent[] = [];
			let flushed = false;
			let retryError: string | undefined;

			try {
				for await (const ev of inner) {
					if (!flushed) {
						if (ev.type === "error") {
							const errMsg = ev.error?.errorMessage ?? ev.reason ?? "stream error";
							if (attempt < maxAttempts && !options?.signal?.aborted && isRetryableStreamError(errMsg)) {
								retryError = errMsg;
								break;
							}
							onProviderWait?.(false);
							for (const b of buffered) outer.push(b);
							outer.push(ev);
							outer.end();
							return;
						}
						buffered.push(ev);
						// Flush once real model output begins or turn completes
						if (
							ev.type === "text_delta" ||
							ev.type === "thinking_delta" ||
							ev.type === "toolcall_start" ||
							ev.type === "toolcall_delta" ||
							ev.type === "done"
						) {
							flushed = true;
							onProviderWait?.(false);
							for (const b of buffered) outer.push(b);
							buffered.length = 0;
							if (ev.type === "done") {
								outer.end();
								return;
							}
						}
					} else {
						outer.push(ev);
						if (ev.type === "done" || ev.type === "error") {
							outer.end();
							return;
						}
					}
				}
			} catch (err) {
				const errMsg = err instanceof Error ? err.message : String(err);
				if (!flushed && attempt < maxAttempts && !options?.signal?.aborted && isRetryableStreamError(errMsg)) {
					retryError = errMsg;
				} else {
					onProviderWait?.(false);
					const fallback = await inner.result().catch(() => undefined);
					if (fallback) {
						outer.push({ type: "error", reason: "error", error: fallback });
					}
					outer.end();
					return;
				}
			}

			if (retryError !== undefined) {
				const baseDelay = RETRY_DELAYS_MS[attempt - 1];
				const jitter = Math.floor(Math.random() * Math.min(1_500, baseDelay * 0.15));
				const waitMs = baseDelay + jitter;
				console.error(
					`[pi-teen] ${taskLabel} retry ${attempt}/${RETRY_DELAYS_MS.length} in ${(waitMs / 1000).toFixed(1)}s (${retryError.slice(0, 120)})`,
				);
				try {
					await sleepAbortable(waitMs, options?.signal);
				} catch {
					outer.end();
					return;
				}
				continue;
			}

			// Stream finished cleanly without explicit done/error
			onProviderWait?.(false);
			for (const b of buffered) outer.push(b);
			outer.end();
			return;
		}
		outer.end();
	})();

	return outer;
}

/**
 * Build concise, accurate network guidance for the task's system prompt so the model never wastes
 * turns probing blocked DNS/HTTP inside an offline sandbox (`network: none`), while still allowing
 * host-side `mcp__web__*` tools on tasks where `web` MCP is enabled.
 */
export function buildNetworkGuidance(sandboxNetwork: string, activeMcpServerNames: string[]): string {
	if (sandboxNetwork !== "none") return "";
	const hasWebMcp = activeMcpServerNames.includes("web");
	if (hasWebMcp) {
		return "The bash sandbox has NO direct internet access (network=none). Never run curl, wget, nslookup, dig, or HTTP/DNS probes inside bash; if you need external documentation, use the provided mcp__web__* tools only.";
	}
	return "This environment is strictly offline (network=none, no internet or web access). Never waste turns attempting curl, wget, nslookup, dig, external DNS, or HTTP requests; solve the task strictly from local workspace files and available MCP tools.";
}

export async function runSingleTask(cfg: PiTeenConfig, task: TaskSpec): Promise<TaskRunOutcome> {
	const t0 = Date.now();
	const { profile: teacherProfile, teacher } = resolveTaskTeacher(cfg, task);
	const cwd = resolve(task.cwd ?? cfg.agent.cwd ?? process.cwd());
	const skillPaths = [...cfg.agent.skills, ...(task.skills ?? [])];
	const skills = loadSkills(skillPaths);
	const skillBlock = formatSkillsSection(skills, cfg.agent.skill_mode);
	const taskMcpServers = selectTaskMcpServers(cfg.agent.mcp_servers, task);
	const networkGuidance = buildNetworkGuidance(cfg.agent.sandbox.network, Object.keys(taskMcpServers));

	const systemPrompt = [
		cfg.agent.system_prompt ?? DEFAULT_SYSTEM_PROMPT,
		networkGuidance,
		cfg.agent.append_system_prompt ?? "",
		skillBlock,
	]
		.filter((s) => s.trim().length > 0)
		.join("\n\n");

	// Copy loaded skills (and their references/) into the workspace so skills pointing
	// to reference files work with the cwd-confined `read` tool.
	// Copy is refreshed from the original artifacts at each run; agent edits land in the
	// workspace copy and never persist into the dataset artifacts.
	const copiedSkillDirs = new Set<string>();
	for (const skill of skills) {
		const dir = dirname(skill.filePath);
		if (copiedSkillDirs.has(dir)) continue;
		copiedSkillDirs.add(dir);
		const target = join(cwd, "skills");
		if (existsSync(join(target, "solidity-audit-iterative.md")) && basename(dir) === "skills") continue;
		copySkillDir(dir, target);
	}

	const sandbox = await createTaskSandbox(cfg.agent.sandbox, cwd);
	let mcpRuntime: Awaited<ReturnType<typeof connectMcpServers>> | undefined;
	const builtinTools = createHeadlessTools({
		cwd,
		enabledTools: cfg.agent.tools,
		sandbox,
		confineToCwd: true,
	});

	let turns = 0;
	let timedOut = false;
	let runError: string | undefined;
	const events: AgentEvent[] = [];
	let messages: Awaited<ReturnType<typeof Agent.prototype.prompt>> extends never ? never : Agent["state"]["messages"] = [];
	let mcpToolsCount = 0;

	try {
		mcpRuntime = await connectMcpServers(taskMcpServers);
		mcpToolsCount = mcpRuntime.tools.length;
		const allTools = [...builtinTools, ...mcpRuntime.tools];
		const model = buildTeacherModel(teacher);
		const maxTurns = task.max_turns ?? cfg.agent.max_turns;
		const timeoutMs = (task.timeout_s ?? cfg.agent.timeout_s) * 1000;
		const deadline = createPausableDeadline(timeoutMs, () => {
			timedOut = true;
			agent.abort();
		});
		const onProviderWait = (waiting: boolean) => {
			if (waiting) deadline.pause();
			else deadline.resume();
		};

		const agent = new Agent({
			initialState: {
				systemPrompt,
				model,
				thinkingLevel: task.thinking ?? teacher.thinking,
				tools: allTools,
			},
			streamFn: (m, ctx, opts) =>
				streamSimpleWithRetry(
					m,
					{ ...ctx, messages: compactContextMessages(ctx.messages) },
					{
						...opts,
						temperature: teacher.temperature,
						maxTokens: teacher.max_tokens,
					},
					`${task.id}[${teacherProfile}]`,
					onProviderWait,
					{ profile: teacherProfile, minIntervalMs: teacher.min_request_interval_ms },
				),
			getApiKey: () => teacher.api_key,
			finishTurn: () => {
				turns++;
				if (turns >= maxTurns) {
					return { action: "end" };
				}
				return undefined;
			},
		});

		agent.subscribe((ev) => {
			events.push(ev);
		});

		deadline.start();

		try {
			await agent.prompt(task.prompt);
			if (agent.state.errorMessage && !timedOut) {
				runError = agent.state.errorMessage;
			}
		} catch (err) {
			if (!timedOut) {
				runError = err instanceof Error ? err.message : String(err);
			}
		} finally {
			deadline.stop();
			const excluded = deadline.pausedMs();
			if (excluded > 1_000) {
				console.error(
					`[pi-teen] ${task.id}[${teacherProfile}] provider queue excluded from timeout: ${(excluded / 1000).toFixed(1)}s`,
				);
			}
			messages = agent.state.messages;
		}
	} catch (err) {
		runError = err instanceof Error ? err.message : String(err);
	} finally {
		if (mcpRuntime) await mcpRuntime.close();
		await sandbox.close();
	}

	const verifierCmd = task.verifier ?? cfg.verifier;
	const verifier: VerifierResult = verifierCmd
		? await runExternalVerifier(verifierCmd, cwd)
		: { ran: false, passed: false, exitCode: null, output: "" };

	return recordTaskOutput(cfg, task, messages, events, {
		turns,
		durationMs: Date.now() - t0,
		verifier,
		timedOut,
		error: runError,
		skillsLoaded: skills.map((s) => s.name),
		mcpToolsCount,
		teacherProfile,
		teacher,
	});
}

export function loadTasksFromPath(tasksPath: string): TaskSpec[] {
	const abs = resolve(tasksPath);
	const st = statSync(abs);
	if (st.isFile()) {
		return readFileSync(abs, "utf-8")
			.split("\n")
			.map((l) => l.trim())
			.filter(Boolean)
			.map((l) => JSON.parse(l) as TaskSpec);
	}
	// Directory containing <case_id>/task.json
	const tasks: TaskSpec[] = [];
	for (const entry of readdirSync(abs, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
		if (!entry.isDirectory()) continue;
		const tj = join(abs, entry.name, "task.json");
		if (existsSync(tj)) {
			const spec = JSON.parse(readFileSync(tj, "utf-8")) as TaskSpec;
			if (!spec.cwd) spec.cwd = join(abs, entry.name);
			tasks.push(spec);
		}
	}
	return tasks;
}

function loadCompletedTaskIds(outputDir: string): Set<string> {
	const manifest = join(outputDir, "manifest.jsonl");
	if (!existsSync(manifest)) return new Set();
	// Track the LATEST status per taskId; tasks that ended in status="error" are NOT considered
	// completed so `resume: true` automatically retries transient API/network failures.
	const lastStatus = new Map<string, string>();
	for (const line of readFileSync(manifest, "utf-8").split("\n")) {
		const t = line.trim();
		if (!t) continue;
		try {
			const row = JSON.parse(t) as { taskId?: string; status?: string };
			if (row.taskId) lastStatus.set(row.taskId, row.status ?? "unknown");
		} catch {
			// ignore partial line
		}
	}
	const done = new Set<string>();
	for (const [taskId, status] of lastStatus.entries()) {
		if (status !== "error") {
			done.add(taskId);
		}
	}
	return done;
}

export async function runBatch(cfg: PiTeenConfig, tasks: TaskSpec[]): Promise<TaskRunOutcome[]> {
	const done = cfg.batch.resume ? loadCompletedTaskIds(cfg.output_dir) : new Set<string>();
	const pending = tasks.filter((t) => !done.has(t.id));
	if (done.size > 0) {
		console.error(`[pi-teen] Resuming: skipping ${tasks.length - pending.length} already-completed task(s), ${pending.length} remaining`);
	}

	const outcomes: TaskRunOutcome[] = [];
	const totalPending = pending.length;
	const globalConcurrency = Math.max(1, cfg.batch.concurrency);

	// Profile-aware queue so a per-endpoint `max_concurrency` cap (e.g. blue=2 on NVIDIA NIM)
	// never stalls workers that can pull from another profile (e.g. red=4).
	const queue = pending.map((task) => ({ task, routed: resolveTaskTeacher(cfg, task) }));
	await runProfileQueue(
		queue,
		globalConcurrency,
		({ routed }) => routed.profile,
		({ routed }) => routed.teacher.max_concurrency ?? globalConcurrency,
		async ({ task, routed }, seq) => {
			console.error(`[pi-teen] [${seq}/${totalPending}] START ${task.id} (teacher=${routed.profile}:${routed.teacher.model})`);
			const out = await runSingleTask(cfg, task);
			outcomes.push(out);
			console.error(`[pi-teen] [${seq}/${totalPending}] DONE  ${task.id} teacher=${out.teacherProfile ?? routed.profile} status=${out.status} turns=${out.turns} tools=${out.toolCalls} sft=${out.exportedToSft} (${(out.durationMs / 1000).toFixed(1)}s)`);
		},
	);

	return outcomes;
}
