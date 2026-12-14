import prisma from "@/lib/prisma";
import { ch, num, readCollector } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { hostOf } from "@/lib/platform/collector/ide-mcp";

// SHIELD: MCP server catalog and discovery — two ways to bring MCP servers
// under the gateway without typing them in.
//
//   catalog     well-known remote MCP servers: the address, transport and a
//               suggested name, filled into the "Add a service" form. Auth is
//               left to the administrator: most providers sign in with OAuth
//               dynamic client registration, which a token from the provider
//               or per-person OAuth with a registered app replaces.
//   discovered  MCP servers the collector found configured in AI clients on
//               the organisation's computers (cli/internal/collector/
//               aisoftware/mcp.go), each marked managed when a registered
//               service has its host or name. Only what the collector keeps:
//               the name, transport, command file name or URL host, the
//               client, and counts of machines and people. Never a URL path,
//               an argument, a header or an environment variable.

export { MCP_SERVER_CATALOG, type CatalogServer } from "./server-catalog-list";
import { MCP_SERVER_CATALOG, type CatalogServer } from "./server-catalog-list";

export type DiscoveredServer = {
	/** The name it was given in the AI client's configuration. */
	name: string;
	/** http, sse or stdio, as the collector read it. */
	transport: string;
	/** A remote server's host, or a local server's command file name. */
	target: string;
	remote: boolean;
	clients: string[];
	machines: number;
	people: number;
	lastSeen: string;
	/** The registered service it matches, when one does. */
	managedBy: { id: string; name: string } | null;
	/** The catalog entry its host matches, when one does. */
	catalogId: string | null;
};

const WINDOW_DAYS = 30;
const MAX_DISCOVERED = 500;

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** The catalog entry a host belongs to, when one does. */
export function catalogForHost(host: string): CatalogServer | null {
	const h = host.toLowerCase().replace(/:\d+$/, "");
	if (!h) return null;
	return MCP_SERVER_CATALOG.find((c) => hostOf(c.url) === h) ?? null;
}

const normalise = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * MCP servers the collector found in the last 30 days, one row per name,
 * most widespread first, each marked with the registered service that
 * manages it.
 */
export async function discoveredMcpServers(tenantId: string, now: Date = new Date()): Promise<DiscoveredServer[]> {
	const since = new Date(now.getTime() - WINDOW_DAYS * 86_400_000);
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT identifier AS name, argMax(transport, detected_at) AS transport, argMax(target, detected_at) AS target,
			arraySort(groupUniqArray(10)(client)) AS clients,
			uniqExact(host_name) AS machines, uniqExactIf(os_user, os_user != '') AS people,
			toString(max(detected_at)) AS last_seen
		FROM ${COLLECTOR_TABLES.aiSoftware} FINAL
		WHERE ${tenantPredicate(tenantId)} AND kind = 'mcp_server' AND identifier != '' AND detected_at >= ${ch(since)}
		GROUP BY identifier
		ORDER BY machines DESC, identifier
		LIMIT ${MAX_DISCOVERED}`,
		tenantId
	);

	const services = await prisma.toolResource.findMany({
		where: { databaseConfigId: tenantId, kind: "mcp_server" },
		select: { id: true, name: true, slug: true, settings: true },
	});
	const byHost = new Map<string, { id: string; name: string }>();
	const byName = new Map<string, { id: string; name: string }>();
	for (const s of services) {
		const settings = s.settings && typeof s.settings === "object" && !Array.isArray(s.settings) ? (s.settings as Record<string, unknown>) : {};
		const host = hostOf(settings.url);
		if (host) byHost.set(host, { id: s.id, name: s.name });
		byName.set(normalise(s.name), { id: s.id, name: s.name });
		byName.set(normalise(s.slug), { id: s.id, name: s.name });
	}

	return rows.map((r) => {
		const name = text(r.name);
		const transport = text(r.transport).toLowerCase();
		const target = text(r.target);
		const remote = transport !== "stdio" && /[.:]/.test(target) && !/\.(exe|cmd|bat|sh|js|py)$/i.test(target);
		const host = remote ? target.toLowerCase().replace(/:\d+$/, "") : "";
		const managedBy = (host && byHost.get(host)) || byName.get(normalise(name)) || null;
		return {
			name,
			transport,
			target,
			remote,
			clients: Array.isArray(r.clients) ? (r.clients as unknown[]).map(text).filter(Boolean) : [],
			machines: num(r.machines),
			people: num(r.people),
			lastSeen: text(r.last_seen),
			managedBy,
			catalogId: host ? catalogForHost(host)?.id ?? null : null,
		};
	});
}
