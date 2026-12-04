import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import {
	createMcpToolName,
	McpClient,
	normalizeMcpInputSchema,
	StdioTransport,
	StreamableHttpTransport,
	toMcpModelContent,
} from "@earendil-works/pi-mcp";
import type { McpServerYamlConfig } from "./config.ts";

export interface ActiveMcpRuntime {
	tools: AgentTool<any>[];
	close(): Promise<void>;
}

const MAX_MCP_TOOL_OUTPUT_CHARS = 24_000;

function truncateMcpText(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	const head = Math.floor(maxChars * 0.65);
	const tail = Math.max(0, maxChars - head);
	return `${text.slice(0, head)}\n\n... [truncated MCP output: ${text.length - maxChars} chars omitted] ...\n\n${text.slice(-tail)}`;
}

/**
 * Cap total text emitted by a single MCP tool call (default 24k chars) so huge
 * tx traces / contract bundles / web extracts cannot overflow the model context window.
 */
export function truncateMcpContent(
	items: (TextContent | ImageContent)[],
	maxTotalChars = MAX_MCP_TOOL_OUTPUT_CHARS,
): (TextContent | ImageContent)[] {
	let remaining = Math.max(200, maxTotalChars);
	const out: (TextContent | ImageContent)[] = [];
	for (const item of items) {
		if (item.type !== "text") {
			out.push(item);
			continue;
		}
		if (remaining <= 0) {
			continue;
		}
		if (item.text.length <= remaining) {
			out.push(item);
			remaining -= item.text.length;
		} else {
			out.push({ ...item, text: truncateMcpText(item.text, remaining) });
			remaining = 0;
		}
	}
	return out;
}

/**
 * Connect all MCP servers configured in pi-teen.yaml (stdio or Streamable HTTP)
 * and expose their discovered tools as native Pi AgentTool instances.
 */
export async function connectMcpServers(
	servers: Record<string, McpServerYamlConfig>,
): Promise<ActiveMcpRuntime> {
	const entries = Object.entries(servers);
	if (entries.length === 0) {
		return { tools: [], close: async () => {} };
	}

	const clients: Array<{ name: string; client: McpClient }> = [];
	const tools: AgentTool<any>[] = [];

	for (const [serverName, cfg] of entries) {
		const transportKind = cfg.transport ?? (cfg.url ? "http" : "stdio");
		const transport =
			transportKind === "http"
				? new StreamableHttpTransport({
						url: (() => {
							if (!cfg.url) throw new Error(`MCP server "${serverName}" missing "url"`);
							return cfg.url;
						})(),
						headers: cfg.headers,
					})
				: new StdioTransport({
						command: (() => {
							if (!cfg.command) throw new Error(`MCP server "${serverName}" missing "command"`);
							return cfg.command;
						})(),
						args: cfg.args ?? [],
						env: cfg.env,
						cwd: cfg.cwd,
					});

		const client = new McpClient({
			name: "pi-teen",
			version: "0.1.0",
			requestTimeoutMs: cfg.timeout_ms ?? 60_000,
		});

		await client.connect(transport);
		clients.push({ name: serverName, client });

		const mcpTools = await client.listTools();
		for (const tool of mcpTools) {
			const toolName = createMcpToolName(serverName, tool.name);
			const parameters = normalizeMcpInputSchema(tool.inputSchema) as Record<string, unknown>;
			tools.push({
				name: toolName,
				label: `${serverName}:${tool.name}`,
				description: tool.description ?? `MCP tool ${tool.name} from ${serverName}`,
				parameters,
				execute: async (_toolCallId, params, signal) => {
					const args =
						params && typeof params === "object" ? (params as Record<string, unknown>) : {};
					const res = await client.callTool(tool.name, args, {
						signal,
						timeoutMs: cfg.timeout_ms ?? 60_000,
					});
					const converted = (await toMcpModelContent(serverName, res)) as (TextContent | ImageContent)[];
					const rawContent: (TextContent | ImageContent)[] =
						converted.length > 0
							? converted
							: [{ type: "text", text: JSON.stringify(res.structuredContent ?? {}) }];
					return {
						content: truncateMcpContent(rawContent),
						details: { server: serverName, tool: tool.name, isError: Boolean(res.isError) },
						isError: Boolean(res.isError),
					};
				},
			});
		}
	}

	return {
		tools,
		close: async () => {
			for (const { client } of clients) {
				try {
					await client.close();
				} catch {
					// Best-effort cleanup
				}
			}
		},
	};
}
