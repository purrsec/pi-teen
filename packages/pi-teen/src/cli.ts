#!/usr/bin/env node
import { loadPiTeenConfig, type TaskSpec } from "./config.ts";
import { loadTasksFromPath, runBatch, runSingleTask } from "./runner.ts";

function printHelp(): void {
	console.log(`pi-teen — Headless Pi harness driven by YAML for verified reasoning traces & SFT datasets

Usage:
  pi-teen --config <pi-teen.yaml> [options]

Options:
  -c, --config <path>     Path to YAML config file (required)
  -p, --prompt <text>     Run a single prompt (overrides config.prompt)
  --task-id <id>          Task identifier for single-prompt mode
  --cwd <dir>             Override working directory for single-prompt mode
  --verifier <cmd>        Override external verifier command (exit 0 = pass)
  --tasks <path>          Run batch from JSONL file or directory of */task.json
  --concurrency <n>       Override batch concurrency
  -h, --help              Show this help
`);
}

async function main(): Promise<void> {
	const argv = process.argv.slice(2);
	let configPath: string | undefined;
	let promptOverride: string | undefined;
	let taskIdOverride: string | undefined;
	let cwdOverride: string | undefined;
	let verifierOverride: string | undefined;
	let tasksOverride: string | undefined;
	let concurrencyOverride: number | undefined;

	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === "-h" || a === "--help") {
			printHelp();
			process.exit(0);
		} else if (a === "-c" || a === "--config") {
			configPath = argv[++i];
		} else if (a === "-p" || a === "--prompt") {
			promptOverride = argv[++i];
		} else if (a === "--task-id") {
			taskIdOverride = argv[++i];
		} else if (a === "--cwd") {
			cwdOverride = argv[++i];
		} else if (a === "--verifier") {
			verifierOverride = argv[++i];
		} else if (a === "--tasks") {
			tasksOverride = argv[++i];
		} else if (a === "--concurrency") {
			concurrencyOverride = Number(argv[++i]);
		} else {
			console.error(`Unknown argument: ${a}`);
			process.exit(2);
		}
	}

	if (!configPath) {
		printHelp();
		console.error("Error: --config <path> is required.");
		process.exit(2);
	}

	const cfg = loadPiTeenConfig(configPath);
	if (concurrencyOverride && Number.isFinite(concurrencyOverride) && concurrencyOverride > 0) {
		cfg.batch.concurrency = Math.floor(concurrencyOverride);
	}

	const tasksPath = tasksOverride ?? cfg.batch.tasks_path;
	if (tasksPath && !promptOverride) {
		const tasks = loadTasksFromPath(tasksPath);
		const outcomes = await runBatch(cfg, tasks);
		const summary = {
			total: outcomes.length,
			pass: outcomes.filter((o) => o.status === "pass").length,
			fail: outcomes.filter((o) => o.status === "fail").length,
			escalated: outcomes.filter((o) => o.status === "escalated").length,
			unverified: outcomes.filter((o) => o.status === "unverified").length,
			loop: outcomes.filter((o) => o.status === "loop").length,
			timeout: outcomes.filter((o) => o.status === "timeout").length,
			error: outcomes.filter((o) => o.status === "error").length,
			exported_to_sft: outcomes.filter((o) => o.exportedToSft).length,
			output_dir: cfg.output_dir,
		};
		console.log(JSON.stringify(summary, null, 2));
		return;
	}

	const prompt = promptOverride ?? cfg.prompt;
	if (!prompt) {
		console.error("Error: provide either --prompt, config.prompt, or --tasks / batch.tasks_path.");
		process.exit(2);
	}

	const task: TaskSpec = {
		id: taskIdOverride ?? cfg.task_id ?? `task_${Date.now()}`,
		prompt,
		cwd: cwdOverride ?? cfg.agent.cwd,
		verifier: verifierOverride ?? cfg.verifier,
	};
	const outcome = await runSingleTask(cfg, task);
	console.log(JSON.stringify(outcome, null, 2));
	if (outcome.status === "error" || outcome.status === "timeout") {
		process.exit(1);
	}
}

main().catch((err) => {
	console.error(err instanceof Error ? err.stack ?? err.message : String(err));
	process.exit(1);
});
