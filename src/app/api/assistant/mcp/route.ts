import { assistantMcpMethodNotAllowed, serveAssistantMcp } from "@/lib/platform/assistant-mcp/serve";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/assistant/mcp — the Shield360 MCP server for AI
// assistants (Claude Code, Cursor, Claude Desktop): read-only tools over this
// project's services, problems, traces, logs, SLOs, alerts, security events,
// AI spend and resources, as the person whose API key connects. Each tool is
// checked as the screen it reads is (lib/platform/assistant-mcp/serve.ts).
// Not the agent gateway (/api/mcp), which lets agents reach other systems.

export async function POST(request: Request) {
	return serveAssistantMcp(request);
}

export async function GET() {
	return assistantMcpMethodNotAllowed();
}

export async function DELETE() {
	return assistantMcpMethodNotAllowed();
}
