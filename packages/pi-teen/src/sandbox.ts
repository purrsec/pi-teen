import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { createHttpHooks, RealFSProvider, VM } from "@earendil-works/gondolin";
import type { SandboxConfig } from "./config.ts";

export interface ExecResult {
	exitCode: number | null;
	stdout: string;
	stderr: string;
	timedOut: boolean;
}

export interface TaskSandbox {
	readonly mode: SandboxConfig["mode"];
	exec(command: string, timeoutMs: number, signal?: AbortSignal): Promise<ExecResult>;
	close(): Promise<void>;
}

function runHostProcess(
	cmd: string,
	args: string[],
	cwd: string,
	timeoutMs: number,
	signal?: AbortSignal,
): Promise<ExecResult> {
	return new Promise((resolvePromise) => {
		const child = spawn(cmd, args, {
			cwd,
			stdio: ["ignore", "pipe", "pipe"],
			env: { ...process.env },
		});
		let stdout = "";
		let stderr = "";
		let timedOut = false;

		const timer = setTimeout(() => {
			timedOut = true;
			child.kill("SIGKILL");
		}, timeoutMs);

		const onAbort = () => child.kill("SIGKILL");
		signal?.addEventListener("abort", onAbort, { once: true });

		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf-8");
		});
		child.stderr.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf-8");
		});
		child.on("error", (err) => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			resolvePromise({ exitCode: -1, stdout, stderr: `${stderr}\n${err.message}`, timedOut });
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", onAbort);
			resolvePromise({ exitCode: code, stdout, stderr, timedOut });
		});
	});
}

/**
 * Create a per-task execution sandbox.
 *
 * - "gondolin": boots ONE persistent local Linux microVM (libkrun/KVM on Linux & Apple Silicon)
 *   for the duration of the task, mounting ONLY the task workspace at /workspace, with host
 *   secrets excluded and network blocked by default (network === "none").
 *   Zero agent runs inside the VM — completely invisible in teacher tool calls and SFT traces.
 * - "docker": runs each bash command in a disposable container.
 * - "host": runs bash directly in workspace cwd.
 */
export async function createTaskSandbox(cfg: SandboxConfig, workspaceCwd: string): Promise<TaskSandbox> {
	const root = resolve(workspaceCwd);

	if (cfg.mode === "gondolin") {
		const blockNetwork = cfg.network === "none";
		const { httpHooks } = createHttpHooks(
			blockNetwork
				? { allowedHosts: [], blockInternalRanges: true }
				: cfg.allowed_hosts
					? { allowedHosts: cfg.allowed_hosts, blockInternalRanges: true }
					: { blockInternalRanges: true },
		);

		const guestWorkspace = "/tmp/workspace";
		const vm = await VM.create({
			sandbox: {
				vmm: "krun",
				...(cfg.image ? { imagePath: cfg.image } : {}),
			},
			rootfs: { mode: "readonly" },
			memory: cfg.memory ?? "1G",
			cpus: cfg.cpus ?? 2,
			httpHooks,
			allowWebSockets: !blockNetwork,
			vfs: {
				mounts: {
					[guestWorkspace]: new RealFSProvider(root),
				},
			},
		});

		return {
			mode: "gondolin",
			exec: async (command, timeoutMs, signal) => {
				const ac = new AbortController();
				const onAbort = () => ac.abort();
				signal?.addEventListener("abort", onAbort, { once: true });
				let timedOut = false;
				const timer = setTimeout(() => {
					timedOut = true;
					ac.abort();
				}, timeoutMs);

				try {
					// Prefer bash when installed in the guest image, fall back transparently to /bin/sh
					const shellCmd = `if command -v bash >/dev/null 2>&1; then exec bash -c "$1"; else exec /bin/sh -c "$1"; fi`;
					const r = await vm.exec(["/bin/sh", "-c", shellCmd, "_", command], {
						cwd: guestWorkspace,
						signal: ac.signal,
					});
					return {
						exitCode: r.exitCode,
						stdout: r.stdout,
						stderr: r.stderr,
						timedOut,
					};
				} catch (err) {
					if (timedOut) {
						return { exitCode: -1, stdout: "", stderr: "command timed out", timedOut: true };
					}
					const msg = err instanceof Error ? err.message : String(err);
					return { exitCode: -1, stdout: "", stderr: msg, timedOut: false };
				} finally {
					clearTimeout(timer);
					signal?.removeEventListener("abort", onAbort);
				}
			},
			close: async () => {
				await vm.close();
			},
		};
	}

	if (cfg.mode === "docker") {
		return {
			mode: "docker",
			exec: (command, timeoutMs, signal) =>
				runHostProcess(
					"docker",
					[
						"run",
						"--rm",
						"--network",
						cfg.network,
						"--cap-drop",
						"ALL",
						"--security-opt",
						"no-new-privileges",
						"-v",
						`${root}:/workspace`,
						"-w",
						"/workspace",
						...(cfg.extra_args ?? []),
						cfg.image ?? "ubuntu:24.04",
						"bash",
						"-c",
						command,
					],
					root,
					timeoutMs,
					signal,
				),
			close: async () => {},
		};
	}

	return {
		mode: "host",
		exec: (command, timeoutMs, signal) => runHostProcess("bash", ["-c", command], root, timeoutMs, signal),
		close: async () => {},
	};
}
