import { createHash } from "crypto";
import getMessage from "@/constants/messages";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { actionOfTool } from "@/lib/platform/agent-authorization/actions";
import { signJws } from "@/lib/platform/agent-authorization/signing";
import { alertSafeName } from "@/lib/platform/governance/inventory/display";
import { consoleLog } from "@/utils/log";
import { AgentGatewayError } from "./identity";
import type { CatalogEntry } from "./resources";
import { MCP_SERVER_CATALOG } from "./server-catalog-list";

// SHIELD: verified MCP. An administrator checks a service's tools and pins
// them: the tool list is hashed (names, descriptions and input schemas) and
// a statement naming the service, its host, the hash and each tool is signed
// as a JWS under the environment's attestation key. While pinned, a refresh
// that reads different tools does not replace them: the new list is kept as
// pending, agents keep the pinned tools, and an alert says the service
// changed (a "rug pull": a server that turns a tool into something else after
// it was approved). The administrator approves the change or keeps the pin.
// A service can be pinned only when it passes the checks: tools to pin, none
// flagged as tool poisoning, and HTTPS for an MCP server.

export const PIN_TYPE = "shield360-mcp-pin+jws";

/** JSON with object keys sorted, so equal tool lists hash equal. */
export function stableStringify(v: unknown): string {
	if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
	if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
	const o = v as Record<string, unknown>;
	return `{${Object.keys(o)
		.filter((k) => o[k] !== undefined)
		.sort()
		.map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`)
		.join(",")}}`;
}

/** The hash of what agents are shown: each tool's name, description and input schema. */
export function catalogHash(tools: CatalogEntry[]): string {
	const shown = [...tools].sort((a, b) => a.name.localeCompare(b.name)).map((t) => ({ name: t.name, description: t.description ?? "", inputSchema: t.inputSchema ?? {} }));
	return createHash("sha256").update(stableStringify(shown)).digest("hex");
}

export type CatalogDiff = { added: string[]; removed: string[]; changed: string[] };

export function diffCatalog(before: CatalogEntry[], after: CatalogEntry[]): CatalogDiff {
	const a = new Map(before.map((t) => [t.name, catalogHash([t])]));
	const b = new Map(after.map((t) => [t.name, catalogHash([t])]));
	return {
		added: [...b.keys()].filter((n) => !a.has(n)).sort(),
		removed: [...a.keys()].filter((n) => !b.has(n)).sort(),
		changed: [...b.keys()].filter((n) => a.has(n) && a.get(n) !== b.get(n)).sort(),
	};
}

export type Verification = {
	hash: string;
	tools: number;
	writeTools: number;
	deleteTools: number;
	flagged: number;
	https: boolean;
	/** The well-known catalog entry whose host this service uses, when one does. */
	knownProvider: string | null;
	pinned: { at: string; hash: string; current: boolean } | null;
	pending: ({ at: string } & CatalogDiff) | null;
	/** Why it cannot be pinned now; empty when it can. */
	blockers: ("no_tools" | "flagged" | "not_https")[];
};

type PinRow = {
	kind: string;
	settings: unknown;
	toolCatalog: unknown;
	pinnedHash?: string | null;
	pinnedAt?: Date | null;
	pendingCatalog?: unknown;
	pendingAt?: Date | null;
};

const asTools = (v: unknown): CatalogEntry[] => (Array.isArray(v) ? (v as CatalogEntry[]) : []);

function hostOf(row: { kind: string; settings: unknown }): { host: string; https: boolean } {
	const s = (row.settings as Record<string, unknown>) || {};
	const raw = String(row.kind === "api" ? s.resolvedBaseUrl || s.baseUrl || s.specUrl || "" : s.url || "");
	try {
		const u = new URL(raw);
		return { host: u.hostname.toLowerCase(), https: u.protocol === "https:" };
	} catch {
		return { host: "", https: false };
	}
}

export function verificationOf(row: PinRow): Verification {
	const tools = asTools(row.toolCatalog);
	const { host, https } = hostOf(row);
	const known = host ? MCP_SERVER_CATALOG.find((c) => new URL(c.url).hostname.toLowerCase() === host) : undefined;
	let writeTools = 0;
	let deleteTools = 0;
	for (const t of tools) {
		const action = actionOfTool({ name: t.name, http: t.http, annotations: t.annotations } as Parameters<typeof actionOfTool>[0]);
		if (action === "write") writeTools++;
		if (action === "delete") deleteTools++;
	}
	const flagged = tools.filter((t) => t.injection).length;
	const hash = catalogHash(tools);
	const blockers: Verification["blockers"] = [];
	if (!tools.length) blockers.push("no_tools");
	if (flagged) blockers.push("flagged");
	if (row.kind === "mcp_server" && !https) blockers.push("not_https");
	const pending = row.pendingCatalog && row.pendingAt ? { at: row.pendingAt.toISOString(), ...diffCatalog(tools, asTools(row.pendingCatalog)) } : null;
	return {
		hash,
		tools: tools.length,
		writeTools,
		deleteTools,
		flagged,
		https,
		knownProvider: known?.name ?? null,
		pinned: row.pinnedHash && row.pinnedAt ? { at: row.pinnedAt.toISOString(), hash: row.pinnedHash, current: row.pinnedHash === hash } : null,
		pending,
		blockers,
	};
}

async function resourceIn(tenantId: string, id: string) {
	const row = await prisma.toolResource.findFirst({ where: { id, databaseConfigId: tenantId } });
	if (!row) throw new AgentGatewayError("Resource not found.", 404);
	return row;
}

/** Pins the service's tools as they are now, with a signed statement. */
export async function pinResource(tenantId: string, id: string, userId: string, now = new Date()) {
	const m = getMessage();
	const row = await resourceIn(tenantId, id);
	const v = verificationOf(row);
	if (v.blockers.length) throw new AgentGatewayError(m.MCP_PIN_BLOCKED(v.blockers.map((b) => m.MCP_PIN_BLOCKERS[b]).join(", ")), 409);
	const { getAttestationKey } = await import("@/lib/platform/ai-code/attestation");
	const key = await getAttestationKey(tenantId);
	const { host } = hostOf(row);
	const tools = asTools(row.toolCatalog)
		.map((t) => t.name)
		.sort();
	const attestation = signJws(PIN_TYPE, { env: tenantId, resource: { id: row.id, slug: row.slug, name: row.name, kind: row.kind, host }, hash: v.hash, tools, by: userId, at: now.toISOString() }, key);
	return prisma.toolResource.update({
		where: { id: row.id },
		data: { pinnedHash: v.hash, pinnedAt: now, pinnedByUserId: userId, pinAttestation: attestation, pendingCatalog: Prisma.DbNull, pendingHash: null, pendingAt: null },
	});
}

/** Takes the pending tools and pins them. */
export async function approvePending(tenantId: string, id: string, userId: string, now = new Date()) {
	const m = getMessage();
	const row = await resourceIn(tenantId, id);
	if (!row.pendingCatalog || !row.pendingHash) throw new AgentGatewayError(m.MCP_PIN_NOTHING_PENDING, 409);
	await prisma.toolResource.update({ where: { id: row.id }, data: { toolCatalog: row.pendingCatalog as object[], catalogRefreshedAt: now } });
	return pinResource(tenantId, id, userId, now);
}

/** Removes the pin: refreshes replace the tools again. */
export async function unpinResource(tenantId: string, id: string) {
	const row = await resourceIn(tenantId, id);
	return prisma.toolResource.update({
		where: { id: row.id },
		data: { pinnedHash: null, pinnedAt: null, pinnedByUserId: null, pinAttestation: null, pendingCatalog: Prisma.DbNull, pendingHash: null, pendingAt: null },
	});
}

type Emit = (input: import("@/lib/alerts/emit").AlertEventInput) => Promise<void>;
type AlertDeps = { emit: Emit };
// Loaded when an alert is raised: resources.ts imports this module, and the alert path is heavy.
const liveEmit: Emit = async (input) => (await import("@/lib/alerts/emit")).emitAlertEvent(input);

/**
 * What a refresh does with a pinned service's new tools: the same as pinned,
 * nothing is pending; different, they are kept aside and an alert is raised
 * once per new list. Answers the data for the resource update.
 */
export async function pinnedRefresh(
	tenantId: string,
	row: { id: string; name: string; pinnedHash: string | null; pendingHash: string | null },
	tools: CatalogEntry[],
	now = new Date(),
	deps: AlertDeps = { emit: liveEmit }
): Promise<Record<string, unknown> | null> {
	if (!row.pinnedHash) return null;
	const hash = catalogHash(tools);
	if (hash === row.pinnedHash) return { pendingCatalog: Prisma.DbNull, pendingHash: null, pendingAt: null };
	if (hash !== row.pendingHash) {
		try {
			const { scopeOf } = await import("@/lib/platform/agent-authorization/alerts");
			const scope = await scopeOf(tenantId);
			if (scope) {
				const m = getMessage();
				await deps.emit({
					...scope,
					databaseConfigId: tenantId,
					kind: "mcp_server.changed",
					severity: "warning",
					title: m.MCP_PIN_ALERT_TITLE(alertSafeName(row.name)),
					body: m.MCP_PIN_ALERT_BODY,
					link: "/agent-access",
					dedupeKey: `mcp-pin:changed:${row.id}:${hash.slice(0, 16)}`,
					attributes: { resourceId: row.id },
				});
			}
		} catch (err) {
			consoleLog(`MCP change alert failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`);
		}
	}
	return { pendingCatalog: tools as object[], pendingHash: hash, pendingAt: hash === row.pendingHash ? undefined : now };
}

/**
 * Reads every pinned service's tools again, so a change upstream is caught
 * even when nobody refreshes. Per-person OAuth services are skipped: their
 * tools are read with a person's own account. Run once a day.
 */
export async function recheckPinned(refresh: (tenantId: string, id: string) => Promise<unknown>): Promise<{ checked: number; failed: number }> {
	const rows = await prisma.toolResource.findMany({ where: { enabled: true, pinnedHash: { not: null } }, select: { id: true, databaseConfigId: true, credentials: true }, take: 2000 });
	let checked = 0;
	let failed = 0;
	const { describeResourceAuth } = await import("./resources");
	for (const row of rows) {
		if (describeResourceAuth(row.credentials) === "user_oauth") continue;
		try {
			await refresh(row.databaseConfigId, row.id);
			checked++;
		} catch {
			failed++;
		}
	}
	return { checked, failed };
}
