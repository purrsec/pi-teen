import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import YAML from "yaml";

export const SKILL_BLOCK_START = "<!-- PI_TEEN_SKILLS_START -->";
export const SKILL_BLOCK_END = "<!-- PI_TEEN_SKILLS_END -->";

export interface LoadedSkill {
	name: string;
	description: string;
	filePath: string;
	body: string;
}

function parseSkillFile(filePath: string): LoadedSkill {
	const raw = readFileSync(filePath, "utf-8");
	let name = basename(filePath, ".md");
	let description = "";
	let body = raw.trim();

	if (raw.startsWith("---\n") || raw.startsWith("---\r\n")) {
		const endIdx = raw.indexOf("\n---", 3);
		if (endIdx !== -1) {
			const fmText = raw.slice(4, endIdx);
			try {
				const fm = YAML.parse(fmText) as Record<string, unknown> | null;
				if (fm && typeof fm === "object") {
					if (typeof fm.name === "string" && fm.name.trim()) name = fm.name.trim();
					if (typeof fm.description === "string") description = fm.description.trim();
				}
			} catch {
				// Keep raw file content if frontmatter is non-standard
			}
			body = raw.slice(endIdx + 4).trim();
		}
	}

	return { name, description, filePath, body };
}

function collectSkillFiles(inputPath: string): string[] {
	const abs = resolve(inputPath);
	if (!existsSync(abs)) {
		throw new Error(`Skill path not found: ${abs}`);
	}
	const st = statSync(abs);
	if (st.isFile()) return [abs];

	// Directory: support either SKILL.md directly or nested */SKILL.md or *.md
	const directSkill = join(abs, "SKILL.md");
	if (existsSync(directSkill)) return [directSkill];

	const found: string[] = [];
	for (const entry of readdirSync(abs, { withFileTypes: true })) {
		if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
		const full = join(abs, entry.name);
		if (entry.isFile() && entry.name.endsWith(".md")) {
			found.push(full);
		} else if (entry.isDirectory()) {
			const nested = join(full, "SKILL.md");
			if (existsSync(nested)) found.push(nested);
		}
	}
	return found.sort();
}

export function loadSkills(paths: string[]): LoadedSkill[] {
	const seen = new Set<string>();
	const skills: LoadedSkill[] = [];
	for (const p of paths) {
		for (const file of collectSkillFiles(p)) {
			if (seen.has(file)) continue;
			seen.add(file);
			skills.push(parseSkillFile(file));
		}
	}
	return skills;
}

/**
 * Format loaded skills with explicit delimiters so the SFT exporter can apply
 * clean Skill Dropout (Context Distillation) without touching the rest of the system prompt.
 */
export function formatSkillsSection(skills: LoadedSkill[], mode: "inline" | "index"): string {
	if (skills.length === 0) return "";
	if (mode === "index") {
		const lines = [
			SKILL_BLOCK_START,
			"## Available Skills",
			"Read the relevant skill file with `read` before executing a matching task:",
			...skills.map(
				(s) => `- **${s.name}** (${s.filePath})${s.description ? `: ${s.description}` : ""}`,
			),
			SKILL_BLOCK_END,
		];
		return lines.join("\n");
	}
	const blocks = skills.map(
		(s) => `### Skill: ${s.name}${s.description ? `\n${s.description}` : ""}\n\n${s.body}`,
	);
	return [SKILL_BLOCK_START, "## Active Methodology & Skills", ...blocks, SKILL_BLOCK_END].join("\n\n");
}

/** Remove the skill block from a system prompt for Skill Dropout during SFT export. */
export function stripSkillsSection(systemPrompt: string): string {
	const start = systemPrompt.indexOf(SKILL_BLOCK_START);
	if (start === -1) return systemPrompt;
	const end = systemPrompt.indexOf(SKILL_BLOCK_END, start);
	if (end === -1) return systemPrompt;
	const before = systemPrompt.slice(0, start).trimEnd();
	const after = systemPrompt.slice(end + SKILL_BLOCK_END.length).trimStart();
	return [before, after].filter(Boolean).join("\n\n");
}
