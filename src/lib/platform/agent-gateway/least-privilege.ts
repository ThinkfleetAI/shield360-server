import prisma from "@/lib/prisma";
import { dataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { consoleLog } from "@/utils/log";
import { AGENT_TOOL_CALLS_TABLE } from "./table-details";

// Granted against used: what each agent may do that it does not.
//
// Every grant is a standing permission, and the gateway records every call an
// agent makes. The difference between the two is access nobody needs — an
// agent whose token still works but that has gone quiet, a grant it never
// calls, tools on a grant it never touches, a grant to every tool of a service
// when it uses three. Each is something an administrator can take away without
// breaking anything that happened in the period looked at.

export const LOOKBACK_DAYS = 90;
/** A new agent or grant gets this long to be put to use before it is called unused. */
export const GRACE_DAYS = 14;

export type AccessIssue =
	/** The agent's token is live but it has made no call in the period. */
	| "idle-agent"
	/** Nothing was called on the granted resource in the period. */
	| "unused-grant"
	/** The grant names tools that were never called. */
	| "unused-tools"
	/** The grant allows every tool of the service, and only some were called. */
	| "all-tools";

export type AccessFinding = {
	agentId: string;
	agentName: string;
	issue: AccessIssue;
	/** Present for grant findings. */
	grantId?: string;
	resourceKind?: string;
	resourceId?: string;
	/** A person-readable name for the resource. */
	resourceName?: string;
	/** Tools never called (unused-tools), or the tools that were (all-tools): what to narrow to. */
	tools?: string[];
	lastUsedAt: string | null;
};

export type LeastPrivilegeReport = {
	lookbackDays: number;
	agents: number;
	grants: number;
	findings: AccessFinding[];
};

export type AgentInput = {
	id: string;
	name: string;
	createdAt: Date;
	lastUsedAt: Date | null;
	grants: { id: string; resourceKind: string; resourceId: string; tools: string[]; allTools?: boolean; createdAt: Date }[];
};

/** Calls in the period, per agent and resource: the tools called and the last call. */
export type CallInput = { agentId: string; resourceKind: string; resourceId: string; tool: string; lastAt: string };

const DAY_MS = 86_400_000;

/**
 * A granted tool's own name. The gateway records calls as `<service slug>.<tool>`
 * while a grant lists the service's own tool names.
 */
export function grantedToolName(called: string): string {
	const dot = called.indexOf(".");
	return dot < 0 ? called : called.slice(dot + 1);
}

function isoOf(value: string | Date | null | undefined): string | null {
	if (!value) return null;
	const t = value instanceof Date ? value.getTime() : new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`).getTime();
	return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

const latest = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);

/** What to take away, per agent and grant. Revoked agents and expired grants are not passed in. */
export function assessAccess(
	agents: AgentInput[],
	calls: CallInput[],
	resourceNames: Map<string, string>,
	now: Date,
	lookbackDays = LOOKBACK_DAYS
): AccessFinding[] {
	const findings: AccessFinding[] = [];
	const since = now.getTime() - lookbackDays * DAY_MS;
	const settled = (created: Date) => now.getTime() - created.getTime() > GRACE_DAYS * DAY_MS;

	for (const agent of agents) {
		const own = calls.filter((c) => c.agentId === agent.id);
		const lastCall = own.reduce<string | null>((max, c) => latest(max, isoOf(c.lastAt)), null);
		const lastUsed = latest(isoOf(agent.lastUsedAt), lastCall);

		if (settled(agent.createdAt) && (!lastUsed || new Date(lastUsed).getTime() < since)) {
			// An idle agent's grants are all unused; the agent is the one thing to act on.
			findings.push({ agentId: agent.id, agentName: agent.name, issue: "idle-agent", lastUsedAt: lastUsed });
			continue;
		}

		for (const grant of agent.grants) {
			// Context calls do not say which context they read, so a contexts grant
			// is used when any context tool was called.
			const onGrant = own.filter((c) =>
				grant.resourceKind === "contexts" ? c.resourceKind === "contexts" : c.resourceKind === grant.resourceKind && c.resourceId === grant.resourceId
			);
			const base = {
				agentId: agent.id,
				agentName: agent.name,
				grantId: grant.id,
				resourceKind: grant.resourceKind,
				resourceId: grant.resourceId,
				resourceName: resourceNames.get(grant.resourceId) || grant.resourceId,
				lastUsedAt: onGrant.reduce<string | null>((max, c) => latest(max, isoOf(c.lastAt)), null),
			};
			if (!onGrant.length) {
				if (settled(grant.createdAt)) findings.push({ ...base, issue: "unused-grant" });
				continue;
			}
			if (grant.resourceKind !== "tool_resource") continue;
			const used = new Set(onGrant.map((c) => grantedToolName(c.tool)));
			if (!grant.allTools) {
				const unused = grant.tools.filter((tool) => !used.has(tool));
				if (unused.length && settled(grant.createdAt)) findings.push({ ...base, issue: "unused-tools", tools: unused.sort() });
			} else {
				findings.push({ ...base, issue: "all-tools", tools: Array.from(used).sort() });
			}
		}
	}

	const order: Record<AccessIssue, number> = { "idle-agent": 0, "unused-grant": 1, "unused-tools": 2, "all-tools": 3 };
	return findings.sort((a, b) => order[a.issue] - order[b.issue] || a.agentName.localeCompare(b.agentName));
}

/** Calls the gateway recorded for the tenant in the period. A tenant without the table has none. */
async function recentCalls(tenantId: string, now: Date, lookbackDays: number): Promise<CallInput[]> {
	const t = tenantPredicate(tenantId);
	const start = new Date(now.getTime() - lookbackDays * DAY_MS).toISOString().slice(0, 19).replace("T", " ");
	const { data, err } = await dataCollector(
		{
			query: `SELECT agent_id, resource_kind, resource_id, tool, toString(max(created_at)) AS last_at
				FROM ${AGENT_TOOL_CALLS_TABLE}
				WHERE ${t} AND method = 'call_tool' AND outcome IN ('ok', 'error')
					AND created_at >= parseDateTimeBestEffort('${start}')
				GROUP BY agent_id, resource_kind, resource_id, tool`,
		},
		"query",
		tenantId
	);
	if (err) {
		if (!/UNKNOWN_TABLE|doesn't exist/i.test(String(err))) consoleLog(`Agent access review query failed: ${String(err).slice(0, 300)}`);
		return [];
	}
	return (Array.isArray(data) ? data : []).map((row: Record<string, unknown>) => ({
		agentId: String(row.agent_id ?? ""),
		resourceKind: String(row.resource_kind ?? ""),
		resourceId: String(row.resource_id ?? ""),
		tool: String(row.tool ?? ""),
		lastAt: String(row.last_at ?? ""),
	}));
}

/** Reviews every live agent's grants in one tenant. */
export async function leastPrivilege(tenantId: string, now = new Date(), lookbackDays = LOOKBACK_DAYS): Promise<LeastPrivilegeReport> {
	const [agents, resources, calls] = await Promise.all([
		prisma.agentIdentity.findMany({
			where: { databaseConfigId: tenantId, revokedAt: null },
			select: {
				id: true,
				name: true,
				createdAt: true,
				lastUsedAt: true,
				grants: {
					where: { databaseConfigId: tenantId, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
					select: { id: true, resourceKind: true, resourceId: true, tools: true, allTools: true, createdAt: true },
				},
			},
		}),
		prisma.toolResource.findMany({ where: { databaseConfigId: tenantId }, select: { id: true, name: true } }),
		recentCalls(tenantId, now, lookbackDays),
	]);
	return {
		lookbackDays,
		agents: agents.length,
		grants: agents.reduce((sum, a) => sum + a.grants.length, 0),
		findings: assessAccess(agents, calls, new Map(resources.map((r) => [r.id, r.name])), now, lookbackDays),
	};
}
