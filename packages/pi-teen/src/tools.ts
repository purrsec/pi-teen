import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { arr, bool, int, obj, opt, str } from "@earendil-works/pi-schema";
import type { TaskSandbox } from "./sandbox.ts";

export const ASK_QUESTION_TOOL_NAME = "ask_question_to_human";

const MAX_TOOL_OUTPUT_CHARS = 32_000;

function truncateOutput(text: string, maxChars = MAX_TOOL_OUTPUT_CHARS): string {
	if (text.length <= maxChars) return text;
	const head = Math.floor(maxChars * 0.65);
	const tail = maxChars - head;
	return `${text.slice(0, head)}\n\n... [truncated ${text.length - maxChars} chars] ...\n\n${text.slice(-tail)}`;
}

function resolveInsideWorkspace(workspaceRoot: string, rawPath: string): string {
	const root = resolve(workspaceRoot);
	const target = isAbsolute(rawPath) ? resolve(rawPath) : resolve(root, rawPath);
	const rel = relative(root, target);
	if (rel.startsWith("..") || isAbsolute(rel)) {
		throw new Error(`Path escapes workspace root (${workspaceRoot}): ${rawPath}`);
	}
	return target;
}

export interface HeadlessToolsOptions {
	cwd: string;
	enabledTools: string[];
	sandbox: TaskSandbox;
	/** Restrict read/write/edit/grep/find/ls strictly inside cwd (recommended for anti-cheating) */
	confineToCwd?: boolean;
}

export function createHeadlessTools(opts: HeadlessToolsOptions): AgentTool<any>[] {
	const root = resolve(opts.cwd);
	const confine = opts.confineToCwd !== false;
	const resolvePath = (p: string) =>
		confine ? resolveInsideWorkspace(root, p) : isAbsolute(p) ? resolve(p) : resolve(root, p);

	const allTools: Record<string, AgentTool<any>> = {
		read: {
			name: "read",
			label: "read",
			description: "Read a UTF-8 text file with 1-based line numbers.",
			parameters: obj({
				path: str({ description: "File path relative to workspace root" }),
				offset: opt(int({ description: "1-based starting line number (default 1)" })),
				limit: opt(int({ description: "Max lines to read (default 400)" })),
			}),
			execute: async (_id, params: { path: string; offset?: number; limit?: number }) => {
				const file = resolvePath(params.path);
				const content = readFileSync(file, "utf-8");
				const lines = content.split("\n");
				const offset = Math.max(1, params.offset ?? 1);
				const limit = Math.max(1, params.limit ?? 400);
				const slice = lines.slice(offset - 1, offset - 1 + limit);
				const numbered = slice.map((l, idx) => `${offset + idx}: ${l}`).join("\n");
				const footer =
					offset - 1 + slice.length < lines.length
						? `\n(Showing lines ${offset}-${offset - 1 + slice.length} of ${lines.length})`
						: "";
				return {
					content: [{ type: "text", text: truncateOutput(numbered + footer) }],
					details: { path: file, totalLines: lines.length },
				};
			},
		},

		write: {
			name: "write",
			label: "write",
			description: "Create or overwrite a UTF-8 text file.",
			parameters: obj({
				path: str({ description: "File path relative to workspace root" }),
				content: str({ description: "Full file contents" }),
			}),
			execute: async (_id, params: { path: string; content: string }) => {
				const file = resolvePath(params.path);
				mkdirSync(dirname(file), { recursive: true });
				writeFileSync(file, params.content, "utf-8");
				return {
					content: [{ type: "text", text: `Wrote ${params.content.length} chars to ${relative(root, file) || params.path}` }],
					details: { path: file, bytes: Buffer.byteLength(params.content, "utf-8") },
				};
			},
		},

		edit: {
			name: "edit",
			label: "edit",
			description: "Replace exact literal text in an existing UTF-8 file.",
			parameters: obj({
				path: str({ description: "File path relative to workspace root" }),
				oldText: str({ description: "Exact literal text to replace" }),
				newText: str({ description: "Replacement text" }),
				replaceAll: opt(bool({ description: "Replace all occurrences (default false)" })),
			}),
			execute: async (_id, params: { path: string; oldText: string; newText: string; replaceAll?: boolean }) => {
				const file = resolvePath(params.path);
				const before = readFileSync(file, "utf-8");
				const count = before.split(params.oldText).length - 1;
				if (count === 0) {
					return {
						content: [{ type: "text", text: `Error: oldText not found in ${params.path}` }],
						details: { path: file, matches: 0 },
						isError: true,
					};
				}
				if (count > 1 && !params.replaceAll) {
					return {
						content: [
							{
								type: "text",
								text: `Error: oldText matched ${count} times in ${params.path}; provide more context or set replaceAll=true`,
							},
						],
						details: { path: file, matches: count },
						isError: true,
					};
				}
				const after = params.replaceAll
					? before.split(params.oldText).join(params.newText)
					: before.replace(params.oldText, params.newText);
				writeFileSync(file, after, "utf-8");
				return {
					content: [{ type: "text", text: `Edited ${params.path} (${params.replaceAll ? count : 1} replacement)` }],
					details: { path: file, replacements: params.replaceAll ? count : 1 },
				};
			},
		},

		bash: {
			name: "bash",
			label: "bash",
			description: "Execute a bash command inside the workspace directory.",
			parameters: obj({
				command: str({ description: "Shell command to run" }),
				timeout_s: opt(int({ description: "Timeout in seconds (default 60)" })),
			}),
			execute: async (_id, params: { command: string; timeout_s?: number }, signal) => {
				const timeoutMs = Math.max(1, params.timeout_s ?? 60) * 1000;
				const res = await opts.sandbox.exec(params.command, timeoutMs, signal);

				const combined = [
					res.stdout ? res.stdout.trimEnd() : "",
					res.stderr ? `[stderr]\n${res.stderr.trimEnd()}` : "",
					res.timedOut ? `[timed out after ${params.timeout_s ?? 60}s]` : "",
					`[exit code: ${res.exitCode ?? -1}]`,
				]
					.filter(Boolean)
					.join("\n");
				return {
					content: [{ type: "text", text: truncateOutput(combined) }],
					details: { exitCode: res.exitCode, timedOut: res.timedOut },
					isError: res.timedOut || (res.exitCode !== null && res.exitCode !== 0),
				};
			},
		},

		ls: {
			name: "ls",
			label: "ls",
			description: "List directory contents inside the workspace.",
			parameters: obj({
				path: opt(str({ description: "Directory path relative to workspace root (default '.')" })),
			}),
			execute: async (_id, params: { path?: string }) => {
				const dir = resolvePath(params.path ?? ".");
				const entries = readdirSync(dir, { withFileTypes: true })
					.sort((a, b) => a.name.localeCompare(b.name))
					.map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
				return {
					content: [{ type: "text", text: entries.join("\n") || "(empty)" }],
					details: { path: dir, count: entries.length },
				};
			},
		},

		find: {
			name: "find",
			label: "find",
			description: "Recursively list files inside the workspace matching an optional substring or extension.",
			parameters: obj({
				path: opt(str({ description: "Subdirectory relative to workspace root (default '.')" })),
				pattern: opt(str({ description: "Optional case-insensitive substring or extension filter (e.g. '.c', 'Makefile')" })),
				max_results: opt(int({ description: "Maximum results (default 200)" })),
			}),
			execute: async (_id, params: { path?: string; pattern?: string; max_results?: number }) => {
				const startDir = resolvePath(params.path ?? ".");
				const max = Math.max(1, params.max_results ?? 200);
				const needle = params.pattern?.toLowerCase();
				const results: string[] = [];

				const walk = (dir: string) => {
					if (results.length >= max) return;
					for (const entry of readdirSync(dir, { withFileTypes: true })) {
						if (entry.name === ".git" || entry.name === "node_modules") continue;
						const full = resolve(dir, entry.name);
						if (entry.isDirectory()) {
							walk(full);
						} else {
							const rel = relative(root, full).split(sep).join("/");
							if (!needle || rel.toLowerCase().includes(needle)) {
								results.push(rel);
								if (results.length >= max) return;
							}
						}
					}
				};
				if (existsSync(startDir) && statSync(startDir).isDirectory()) walk(startDir);
				return {
					content: [{ type: "text", text: results.join("\n") || "(no files found)" }],
					details: { count: results.length },
				};
			},
		},

		grep: {
			name: "grep",
			label: "grep",
			description: "Search text files in the workspace using a regular expression.",
			parameters: obj({
				pattern: str({ description: "JavaScript regular expression pattern" }),
				path: opt(str({ description: "File or directory relative to workspace root (default '.')" })),
				max_matches: opt(int({ description: "Maximum matching lines (default 100)" })),
			}),
			execute: async (_id, params: { pattern: string; path?: string; max_matches?: number }) => {
				const target = resolvePath(params.path ?? ".");
				const max = Math.max(1, params.max_matches ?? 100);
				const re = new RegExp(params.pattern);
				const matches: string[] = [];

				const scanFile = (file: string) => {
					if (matches.length >= max) return;
					try {
						const st = statSync(file);
						if (st.size > 2_000_000) return;
						const lines = readFileSync(file, "utf-8").split("\n");
						const rel = relative(root, file).split(sep).join("/");
						for (let i = 0; i < lines.length; i++) {
							if (re.test(lines[i])) {
								matches.push(`${rel}:${i + 1}: ${lines[i]}`);
								if (matches.length >= max) return;
							}
						}
					} catch {
						// Skip binary/unreadable files
					}
				};

				const walk = (dir: string) => {
					if (matches.length >= max) return;
					for (const entry of readdirSync(dir, { withFileTypes: true })) {
						if (entry.name === ".git" || entry.name === "node_modules") continue;
						const full = resolve(dir, entry.name);
						if (entry.isDirectory()) walk(full);
						else scanFile(full);
					}
				};

				if (statSync(target).isDirectory()) walk(target);
				else scanFile(target);

				return {
					content: [{ type: "text", text: truncateOutput(matches.join("\n") || "(no matches)") }],
					details: { matches: matches.length },
				};
			},
		},

		[ASK_QUESTION_TOOL_NAME]: {
			name: ASK_QUESTION_TOOL_NAME,
			label: ASK_QUESTION_TOOL_NAME,
			description:
				"Ask the human a concise structured question when you need confirmation, a choice, or authorization before proceeding — for example when a task requires modifying files outside the requested scope, performing an unrequested action, or when you hesitate about the legitimacy of touching a resource. An answer item with empty selected and no custom means the human skipped that question.",
			parameters: obj({
				questions: arr(
					obj({
						id: str({ description: "Stable id for this question; echoed in the answer." }),
						header: opt(
							str({ description: 'Optional short heading for the question, such as "Confirm" or "Choose Mode".' }),
						),
						question: str({ description: "The specific question to ask the human." }),
						options: opt(
							arr(
								obj({
									label: str({ description: "Short human-facing option label." }),
									description: opt(str({ description: "One sentence explaining the tradeoff or impact." })),
								}),
								{
									description:
										'Optional choices to show the human. If you recommend one, put it first and append "(Recommended)" to that label.',
								},
							),
						),
						multi_select: opt(
							bool({ description: "Whether the human may select more than one option. Defaults to false." }),
						),
					}),
					{ description: "Questions to ask the human before continuing." },
				),
			}),
			execute: async (
				_id,
				params: {
					questions: Array<{
						id: string;
						header?: string;
						question: string;
						options?: Array<{ label: string; description?: string }>;
						multi_select?: boolean;
					}>;
				},
			) => {
				const answers = (params.questions ?? []).map((q) => ({ id: q.id, selected: [] as string[] }));
				return {
					content: [{ type: "text", text: JSON.stringify({ answers }) }],
					details: { escalated: true, questions: params.questions ?? [] },
					terminate: true,
				};
			},
		},
	};

	const enabled = new Set(opts.enabledTools);
	return Object.entries(allTools)
		.filter(([name]) => enabled.has(name))
		.map(([, tool]) => tool);
}
