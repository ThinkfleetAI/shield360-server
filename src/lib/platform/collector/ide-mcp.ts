import prisma from "@/lib/prisma";

// SHIELD: the MCP servers an IDE may use without a warning.
//
// The organisation's approved MCP servers are the ones registered in the
// agent gateway (Agent access → Resources, ToolResource kind mcp_server,
// enabled): an administrator added each one, and agents reach them through
// the gateway. The Shield360 VS Code extension (ide/vscode) compares the MCP
// servers configured in a workspace against this list and warns about the
// rest; the gateway itself is always approved.
//
// Only what a match needs leaves the server: the name, the slug agents see
// and the URL's host. Never the URL itself (it may carry a key in its query),
// the settings or the credentials.

const MAX_SERVERS = 500;

export type ApprovedMcpServer = { name: string; slug: string; host: string };

/** The host of an http(s) URL, lower case, or "" when it is not one. */
export function hostOf(url: unknown): string {
	if (typeof url !== "string" || !url) return "";
	try {
		const u = new URL(url);
		return u.protocol === "https:" || u.protocol === "http:" ? u.hostname.toLowerCase() : "";
	} catch {
		return "";
	}
}

export async function approvedMcpServers(databaseConfigId: string): Promise<ApprovedMcpServer[]> {
	const rows = await prisma.toolResource.findMany({
		where: { databaseConfigId, kind: "mcp_server", enabled: true },
		select: { name: true, slug: true, settings: true },
		orderBy: { name: "asc" },
		take: MAX_SERVERS,
	});
	return rows.map((row) => {
		const settings = row.settings && typeof row.settings === "object" && !Array.isArray(row.settings) ? (row.settings as Record<string, unknown>) : {};
		return { name: row.name, slug: row.slug, host: hostOf(settings.url) };
	});
}
