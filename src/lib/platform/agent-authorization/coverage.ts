import getMessage from "@/constants/messages";
import { leastPrivilege, type AccessIssue } from "@/lib/platform/agent-gateway/least-privilege";
import { getInventory } from "@/lib/platform/governance/inventory";
import { M365_COPILOT_ASSET } from "@/lib/platform/governance/inventory/assemble";
import { alertSafeName } from "@/lib/platform/governance/inventory/display";
import { isAssetKey, toolKey } from "@/lib/platform/governance/inventory/keys";
import { saveRecord } from "@/lib/platform/governance/inventory/records";
import type { InventoryAsset } from "@/lib/platform/governance/inventory/types";
import prisma from "@/lib/prisma";
import { activeOwnerIds, organisationOfTenant } from "./members";
import { agentList, peopleOf, type Person } from "./overview";
import { AuthorizationError, assertOwnerIsMember } from "./profiles";

// SHIELD: agent identity coverage — every AI agent the environment runs, in
// one list, with the person accountable for it.
//
// Two kinds of agent are seen. Agents registered in the MCP gateway are
// principals: they hold grants, are enrolled with an owner (a member) and are
// reviewed (overview.ts). Everything else is seen only as evidence in the AI
// inventory: coding agents (the collector and coding-agent traces), agents
// sending traces with tool calls, and Microsoft 365 Copilot. Their owner is
// the inventory record's: a member when one was assigned here (ownerUserId),
// else the free-text owner typed in the inventory, kept as it was.
//
// Permissions are shown only where Shield360 enforces them (gateway grants
// and data authorizations); for the rest the list says they are not governed
// by the gateway rather than guessing. Flags: no owner, an owner who is no
// longer an active member (orphaned), unused access the least-privilege view
// found (agent-gateway/least-privilege.ts), and an access review past due.

export const AGENT_SOURCES = ["gateway", "coding_agent", "telemetry_agent", "copilot"] as const;
export type AgentSource = (typeof AGENT_SOURCES)[number];

/** active: a current member; orphaned: a member no longer; none: nobody; unlinked: a name typed as text, not a member. */
export type CoverageOwnerState = "active" | "orphaned" | "none" | "unlinked";

export type CoverageRow = {
	/** The inventory key: `gateway:<agent id>` for a gateway agent. */
	key: string;
	/** The gateway agent's id; null for an agent seen only in the inventory. */
	agentId: string | null;
	name: string;
	source: AgentSource;
	owner: { state: CoverageOwnerState; userId: string | null; text: string };
	/** Gateway agents: what they hold. Others: not governed by the gateway. */
	permissions: { governed: true; enrolled: boolean; grants: number; dataAuthorizations: number } | { governed: false };
	lastSeen: string | null;
	/** Unused access the least-privilege view found (gateway agents only). */
	overPrivilege: AccessIssue[];
	reviewOverdue: boolean;
};

export type CoverageSummary = {
	agents: number;
	owned: number;
	ownerless: number;
	orphaned: number;
	unlinked: number;
	overPrivileged: number;
	reviewOverdue: number;
	bySource: Record<AgentSource, number>;
};

/** A gateway agent as the coverage reads it. Revoked or killed agents are not running and are left out. */
export type GatewayAgent = {
	id: string;
	name: string;
	lastUsedAt: string | null;
	live: boolean;
	enrolled: boolean;
	ownerUserId: string | null;
	grants: number;
	dataAuthorizations: number;
	reviewOverdue: boolean;
};

const COPILOT_KEY = toolKey(M365_COPILOT_ASSET);

/** Which kind of agent an inventory asset is, or null when it is not one (or is a gateway agent, listed as a principal). */
export function agentSourceOf(asset: Pick<InventoryAsset, "key" | "type" | "evidence" | "status">): AgentSource | null {
	if (asset.status === "retired" || asset.key.startsWith("gateway:")) return null;
	if (asset.key === COPILOT_KEY) return "copilot";
	if (asset.type === "agent") return "telemetry_agent";
	if (asset.type === "tool" && asset.evidence.some((e) => e.source === "collector_usage" || (e.source === "traces" && e.detail === "coding"))) return "coding_agent";
	return null;
}

/** Keys an owner may be assigned to here: agents seen in the inventory, never a gateway agent (enrolled instead). */
export const isClaimableKey = (key: unknown): key is string => isAssetKey(key) && (key.startsWith("otel:") || key.startsWith("tool:"));

const ownerOf = (userId: string | null | undefined, text: string, active: Set<string>): CoverageRow["owner"] => {
	if (userId) return { state: active.has(userId) ? "active" : "orphaned", userId, text };
	return text.trim() ? { state: "unlinked", userId: null, text: text.trim() } : { state: "none", userId: null, text: "" };
};

/** The list and its counts, from what was read. Pure: the screens' and the controls' one definition. */
export function buildCoverage(input: {
	gateway: GatewayAgent[];
	assets: InventoryAsset[];
	active: Set<string>;
	overPrivilege?: Map<string, AccessIssue[]>;
}): { rows: CoverageRow[]; summary: CoverageSummary } {
	const rows: CoverageRow[] = [];
	for (const a of input.gateway) {
		if (!a.live) continue;
		rows.push({
			key: `gateway:${a.id}`,
			agentId: a.id,
			name: a.name,
			source: "gateway",
			owner: ownerOf(a.ownerUserId, "", input.active),
			permissions: { governed: true, enrolled: a.enrolled, grants: a.grants, dataAuthorizations: a.dataAuthorizations },
			lastSeen: a.lastUsedAt,
			overPrivilege: input.overPrivilege?.get(a.id) ?? [],
			reviewOverdue: a.reviewOverdue,
		});
	}
	for (const asset of input.assets) {
		const source = agentSourceOf(asset);
		// Seen in the lookback period: an entry kept from before is not an agent running now.
		if (!source || !asset.active) continue;
		rows.push({
			key: asset.key,
			agentId: null,
			name: asset.name,
			source,
			owner: ownerOf(asset.record?.ownerUserId, asset.record?.owner ?? "", input.active),
			permissions: { governed: false },
			lastSeen: asset.lastSeen,
			overPrivilege: [],
			reviewOverdue: false,
		});
	}
	rows.sort((a, b) => AGENT_SOURCES.indexOf(a.source) - AGENT_SOURCES.indexOf(b.source) || a.name.localeCompare(b.name));
	const count = (state: CoverageOwnerState) => rows.filter((r) => r.owner.state === state).length;
	const bySource = Object.fromEntries(AGENT_SOURCES.map((s) => [s, rows.filter((r) => r.source === s).length])) as Record<AgentSource, number>;
	return {
		rows,
		summary: {
			agents: rows.length,
			owned: count("active") + count("unlinked"),
			ownerless: count("none"),
			orphaned: count("orphaned"),
			unlinked: count("unlinked"),
			overPrivileged: rows.filter((r) => r.overPrivilege.length > 0).length,
			reviewOverdue: rows.filter((r) => r.reviewOverdue).length,
			bySource,
		},
	};
}

/** The rows without an accountable person: no owner, or one who left. */
export const ownershipGaps = (rows: CoverageRow[]) => rows.filter((r) => r.owner.state === "none" || r.owner.state === "orphaned");

// ---------------------------------------------------------------- reads

export type AgentCoverage = {
	rows: CoverageRow[];
	summary: CoverageSummary;
	people: Record<string, Person>;
	/** Sources that could not be read; the rest of the list is still shown. */
	unavailable: ("inventory" | "least_privilege")[];
};

/** Every agent of one environment, for the coverage screen. */
export async function agentCoverage(tenantId: string, now = new Date()): Promise<AgentCoverage> {
	const [list, inventory, access] = await Promise.all([
		agentList(tenantId, now),
		getInventory(tenantId, now).catch(() => null),
		leastPrivilege(tenantId, now).catch(() => null),
	]);
	const gateway: GatewayAgent[] = list.agents.map((a) => ({
		id: a.id,
		name: a.name,
		lastUsedAt: a.lastUsedAt,
		live: !a.tokenRevoked && !a.profile?.killedAt,
		enrolled: !!a.profile,
		ownerUserId: a.profile?.ownerUserId ?? null,
		grants: a.grants,
		dataAuthorizations: a.dataAuthorizations,
		reviewOverdue: a.reviewOverdue,
	}));
	const assets = inventory?.assets ?? [];
	const owners = [...gateway.map((g) => g.ownerUserId), ...assets.map((a) => a.record?.ownerUserId)];
	const active = await activeOwnerIds(owners.some(Boolean) ? await organisationOfTenant(tenantId) : null, owners);
	const overPrivilege = new Map<string, AccessIssue[]>();
	for (const f of access?.findings ?? []) overPrivilege.set(f.agentId, Array.from(new Set([...(overPrivilege.get(f.agentId) ?? []), f.issue])));
	const { rows, summary } = buildCoverage({ gateway, assets, active, overPrivilege });
	const unavailable: AgentCoverage["unavailable"] = [];
	if (!inventory) unavailable.push("inventory");
	if (!access) unavailable.push("least_privilege");
	return { rows, summary, people: await peopleOf(tenantId, owners), unavailable };
}

export type AgentOwnershipEvidence = {
	agents: number;
	owned: number;
	ownerless: number;
	orphaned: number;
	unlinked: number;
	/** False when the inventory could not be read: only gateway agents were checked. */
	inventoryRead: boolean;
	/** The agents without an accountable person, by name (plain names only), at most 20. */
	gaps: { name: string; state: "none" | "orphaned" }[];
};

/**
 * For the controls (agents.owned): every agent and whether someone active is
 * accountable for it. `assets` is the inventory the controls already read;
 * null when it could not be.
 */
export async function agentOwnershipEvidence(tenantId: string, assets: InventoryAsset[] | null): Promise<AgentOwnershipEvidence> {
	const agents = await prisma.agentIdentity.findMany({
		where: { databaseConfigId: tenantId, revokedAt: null },
		select: { id: true, name: true, authorizationProfile: { select: { ownerUserId: true, killedAt: true } } },
	});
	const gateway: GatewayAgent[] = agents.map((a) => ({
		id: a.id,
		name: a.name,
		lastUsedAt: null,
		live: !a.authorizationProfile?.killedAt,
		enrolled: !!a.authorizationProfile,
		ownerUserId: a.authorizationProfile?.ownerUserId ?? null,
		grants: 0,
		dataAuthorizations: 0,
		reviewOverdue: false,
	}));
	const owners = [...gateway.map((g) => g.ownerUserId), ...(assets ?? []).map((a) => a.record?.ownerUserId)];
	const active = await activeOwnerIds(owners.some(Boolean) ? await organisationOfTenant(tenantId) : null, owners);
	const { rows, summary } = buildCoverage({ gateway, assets: assets ?? [], active });
	return {
		agents: summary.agents,
		owned: summary.owned,
		ownerless: summary.ownerless,
		orphaned: summary.orphaned,
		unlinked: summary.unlinked,
		inventoryRead: !!assets,
		// Names plain enough to quote in a report (telemetry names are the sender's); the counts include the rest.
		gaps: ownershipGaps(rows)
			.map((r) => ({ name: alertSafeName(r.name), state: r.owner.state as "none" | "orphaned" }))
			.filter((g) => g.name)
			.slice(0, 20),
	};
}

// ---------------------------------------------------------------- assigning

export function parseAssignInput(body: unknown): { key: string; ownerUserId: string } {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new AuthorizationError(m.MALFORMED_INPUTS);
	const raw = body as Record<string, unknown>;
	if (!isClaimableKey(raw.key)) throw new AuthorizationError(m.AGENT_AUTHZ_COVERAGE_INVALID_KEY);
	const ownerUserId = typeof raw.ownerUserId === "string" ? raw.ownerUserId.trim() : "";
	if (!/^[A-Za-z0-9_-]{1,64}$/.test(ownerUserId)) throw new AuthorizationError(m.AGENT_AUTHZ_OWNER_REQUIRED);
	return { key: raw.key, ownerUserId };
}

/**
 * Makes an active member the owner of an agent seen in the inventory: its
 * record (in this environment only) links the member and keeps their name as
 * the owner text, so the inventory's owner filter and checks read it as before.
 */
export async function assignInventoryOwner(tenantId: string, key: string, ownerUserId: string, userId: string): Promise<{ previousOwnerUserId: string | null; previousOwnerText: boolean }> {
	await assertOwnerIsMember(tenantId, ownerUserId);
	const person = (await peopleOf(tenantId, [ownerUserId]))[ownerUserId];
	const before = await prisma.aiInventoryRecord.findUnique({
		where: { databaseConfigId_assetKey: { databaseConfigId: tenantId, assetKey: key } },
		select: { owner: true, ownerUserId: true },
	});
	const [err] = await saveRecord(tenantId, key, { owner: person?.name || person?.email || ownerUserId, ownerUserId }, userId);
	if (err) throw new AuthorizationError(err);
	return { previousOwnerUserId: before?.ownerUserId ?? null, previousOwnerText: !!before?.owner && !before?.ownerUserId };
}
