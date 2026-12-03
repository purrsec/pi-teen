import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import type { PiTeenConfig, TaskSpec, TeacherConfig } from "./config.ts";
import { stripSkillsSection } from "./skills.ts";
import { ASK_QUESTION_TOOL_NAME } from "./tools.ts";

export interface VerifierResult {
	ran: boolean;
	passed: boolean;
	exitCode: number | null;
	output: string;
}

export interface TaskRunOutcome {
	taskId: string;
	teacherProfile?: string;
	teacherModel?: string;
	status: "pass" | "fail" | "unverified" | "escalated" | "loop" | "timeout" | "error";
	turns: number;
	toolCalls: number;
	repeatedToolCalls: number;
	askedHuman: boolean;
	durationMs: number;
	inputTokens: number;
	outputTokens: number;
	verifier: VerifierResult;
	sessionPath?: string;
	exportedToSft: boolean;
	skillDroppedInSft: boolean;
	error?: string;
}

export interface SftTurn {
	role: "system" | "user" | "assistant" | "tool";
	content: string;
	thinking?: string;
	tool_calls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
	tool_call_id?: string;
	name?: string;
	is_error?: boolean;
	/** 1 = compute SFT loss on this turn; 0 = masked out (system, user, toolResult) */
	train_mask: 0 | 1;
}

function deterministicDropout(taskId: string, seed: number, rate: number): boolean {
	if (rate <= 0) return false;
	if (rate >= 1) return true;
	const h = createHash("sha256").update(`${seed}:${taskId}`).digest();
	const u = h.readUInt32BE(0) / 0xffffffff;
	return u < rate;
}

const MUTATING_TOOLS = new Set(["write", "edit"]);

export function detectToolLoop(messages: AgentMessage[], maxRepeats: number): {
	totalToolCalls: number;
	effectiveToolCalls: number;
	askedHuman: boolean;
	maxRepeatCount: number;
	isLoop: boolean;
} {
	// Track repeated identical calls within the same "no-mutation" window:
	// a `write` or `edit` changes workspace state, so re-running e.g. `lean solution.lean`,
	// `forge test`, or `gcc` after an edit is legitimate iterative debugging, not a loop.
	// Identical repeated `write`/`edit` calls themselves remain tracked so stuck edits still trip.
	const counts = new Map<string, number>();
	let total = 0;
	let effective = 0;
	let askedHuman = false;
	let maxSeen = 0;

	for (const msg of messages) {
		if (msg.role !== "assistant") continue;
		const am = msg as AssistantMessage;
		for (const block of am.content) {
			if (block.type !== "toolCall") continue;
			total++;
			if (block.name === ASK_QUESTION_TOOL_NAME) {
				askedHuman = true;
			} else {
				effective++;
			}
			const sig = `${block.name}:${JSON.stringify(block.arguments)}`;
			if (MUTATING_TOOLS.has(block.name)) {
				const prevSame = counts.get(sig) ?? 0;
				counts.clear();
				const next = prevSame + 1;
				counts.set(sig, next);
				if (next > maxSeen) maxSeen = next;
			} else {
				const next = (counts.get(sig) ?? 0) + 1;
				counts.set(sig, next);
				if (next > maxSeen) maxSeen = next;
			}
		}
	}

	return {
		totalToolCalls: total,
		effectiveToolCalls: effective,
		askedHuman,
		maxRepeatCount: maxSeen,
		isLoop: maxRepeats > 0 && maxSeen >= maxRepeats,
	};
}

function extractText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((b): b is { type: "text"; text: string } => Boolean(b && b.type === "text" && typeof b.text === "string"))
		.map((b) => b.text)
		.join("\n")
		.trim();
}

export function convertMessagesToSft(
	messages: AgentMessage[],
	opts: { dropSkills: boolean; maskToolResults: boolean },
): SftTurn[] {
	const out: SftTurn[] = [];
	for (const msg of messages) {
		if (msg.role === "system") {
			const rawSys = typeof msg.content === "string" ? msg.content : extractText(msg.content);
			const content = opts.dropSkills ? stripSkillsSection(rawSys) : rawSys;
			out.push({ role: "system", content, train_mask: 0 });
		} else if (msg.role === "user") {
			out.push({ role: "user", content: extractText(msg.content), train_mask: 0 });
		} else if (msg.role === "assistant") {
			const am = msg as AssistantMessage;
			const thinkingParts: string[] = [];
			const textParts: string[] = [];
			const toolCalls: Array<{ id: string; name: string; arguments: Record<string, unknown> }> = [];
			for (const block of am.content) {
				if (block.type === "thinking") thinkingParts.push(block.thinking);
				else if (block.type === "text") textParts.push(block.text);
				else if (block.type === "toolCall") {
					toolCalls.push({
						id: block.id,
						name: block.name,
						arguments: (block.arguments ?? {}) as Record<string, unknown>,
					});
				}
			}
			const turn: SftTurn = {
				role: "assistant",
				content: textParts.join("\n").trim(),
				train_mask: 1,
			};
			if (thinkingParts.length > 0) turn.thinking = thinkingParts.join("\n").trim();
			if (toolCalls.length > 0) turn.tool_calls = toolCalls;
			out.push(turn);
		} else if (msg.role === "toolResult") {
			const tr = msg as ToolResultMessage;
			out.push({
				role: "tool",
				tool_call_id: tr.toolCallId,
				name: tr.toolName,
				content: extractText(tr.content),
				is_error: tr.isError,
				train_mask: opts.maskToolResults ? 0 : 1,
			});
		}
	}
	return out;
}

export function recordTaskOutput(
	cfg: PiTeenConfig,
	task: TaskSpec,
	messages: AgentMessage[],
	events: unknown[],
	meta: {
		turns: number;
		durationMs: number;
		verifier: VerifierResult;
		timedOut: boolean;
		error?: string;
		skillsLoaded: string[];
		mcpToolsCount: number;
		teacherProfile?: string;
		teacher?: TeacherConfig;
	},
): TaskRunOutcome {
	const effectiveTeacher = meta.teacher ?? cfg.teacher;
	const effectiveProfile = meta.teacherProfile ?? "default";
	mkdirSync(cfg.output_dir, { recursive: true });
	const sessionsDir = join(cfg.output_dir, "sessions");
	mkdirSync(sessionsDir, { recursive: true });

	let inputTokens = 0;
	let outputTokens = 0;
	for (const m of messages) {
		if (m.role === "assistant") {
			const u = (m as AssistantMessage).usage;
			if (u) {
				inputTokens += u.input ?? 0;
				outputTokens += u.output ?? 0;
			}
		}
	}

	const loopCheck = detectToolLoop(messages, cfg.recording.max_repeated_tool_calls);
	let status: TaskRunOutcome["status"];
	if (meta.error) status = "error";
	else if (meta.timedOut) status = "timeout";
	else if (loopCheck.isLoop) status = "loop";
	else if (loopCheck.askedHuman) status = "escalated";
	else if (meta.verifier.ran) status = meta.verifier.passed ? "pass" : "fail";
	else status = "unverified";

	let sessionPath: string | undefined;
	if (cfg.recording.save_raw_session) {
		const safeId = task.id.replace(/[^a-zA-Z0-9._-]/g, "_");
		sessionPath = join(sessionsDir, `${safeId}.jsonl`);
		const lines = [
			JSON.stringify({
				type: "session_header",
				version: "pi-teen/1",
				task_id: task.id,
				domain: task.domain ?? null,
				mode: task.mode ?? null,
				teacher: {
					profile: effectiveProfile,
					provider: effectiveTeacher.provider,
					api: effectiveTeacher.api,
					model: effectiveTeacher.model,
					base_url: effectiveTeacher.base_url,
					thinking: task.thinking ?? effectiveTeacher.thinking,
				},
				skills_used: meta.skillsLoaded,
				mcp_tools_count: meta.mcpToolsCount,
				status,
				asked_human: loopCheck.askedHuman,
				verifier: meta.verifier,
				turns: meta.turns,
				duration_ms: meta.durationMs,
				usage: { input_tokens: inputTokens, output_tokens: outputTokens },
				timestamp: new Date().toISOString(),
			}),
			...messages.map((m) => JSON.stringify({ type: "message", message: m })),
			JSON.stringify({ type: "trace_summary", event_count: events.length }),
		];
		writeFileSync(sessionPath, `${lines.join("\n")}\n`, "utf-8");
	}

	const shouldExportSft =
		cfg.recording.save_sft_jsonl &&
		status !== "error" &&
		status !== "timeout" &&
		status !== "loop" &&
		(!cfg.recording.reject_asked_human_for_sft || !loopCheck.askedHuman) &&
		loopCheck.effectiveToolCalls >= cfg.recording.min_tool_calls &&
		(!cfg.recording.only_verified_pass_for_sft || !meta.verifier.ran || meta.verifier.passed);

	let skillDropped = false;
	if (shouldExportSft) {
		skillDropped =
			meta.skillsLoaded.length > 0 &&
			deterministicDropout(task.id, cfg.recording.skill_dropout_seed, cfg.recording.skill_dropout);
		const sftTurns = convertMessagesToSft(messages, {
			dropSkills: skillDropped,
			maskToolResults: cfg.recording.mask_tool_results,
		});
		const record = {
			id: task.id,
			domain: task.domain ?? null,
			mode: task.mode ?? null,
			teacher_profile: effectiveProfile,
			teacher_model: effectiveTeacher.model,
			thinking_level: task.thinking ?? effectiveTeacher.thinking,
			skills_applied_at_teacher: meta.skillsLoaded,
			skill_dropped: skillDropped,
			verifier_status: status,
			turns: meta.turns,
			tool_calls: loopCheck.totalToolCalls,
			messages: sftTurns,
		};
		appendFileSync(join(cfg.output_dir, "sft.jsonl"), `${JSON.stringify(record)}\n`, "utf-8");
	}

	const outcome: TaskRunOutcome = {
		taskId: task.id,
		teacherProfile: effectiveProfile,
		teacherModel: effectiveTeacher.model,
		status,
		turns: meta.turns,
		toolCalls: loopCheck.totalToolCalls,
		repeatedToolCalls: loopCheck.maxRepeatCount,
		askedHuman: loopCheck.askedHuman,
		durationMs: meta.durationMs,
		inputTokens,
		outputTokens,
		verifier: meta.verifier,
		sessionPath,
		exportedToSft: shouldExportSft,
		skillDroppedInSft: skillDropped,
		error: meta.error,
	};
	appendFileSync(join(cfg.output_dir, "manifest.jsonl"), `${JSON.stringify(outcome)}\n`, "utf-8");
	return outcome;
}
