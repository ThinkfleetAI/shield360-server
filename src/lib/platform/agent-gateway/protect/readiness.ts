import prisma from "@/lib/prisma";
import { catalogOf } from "../resources";
import { listApprovals } from "../approvals/requests";
import { protectSettings, type ProtectMode, type ProtectSettings } from "./mode";
import { unsupportedKeywords } from "./schema";
import { actionCounts, unsettledActions, type ActionCounts, type ActionView } from "./ledger";
import { listActionPolicies } from "./policies";
import { baselineStatus, type BaselineStatus } from "./baseline";

// SHIELD: Shield Protect — what the environment's enforcement looks like
// right now, for the Protect screen and the readiness check before turning
// enforced mode on. Says what is governed by the gateway and what is only
// monitored: telemetry arriving is never shown as protection.

export type ToolReadiness = {
	resourceId: string;
	resourceName: string;
	slug: string;
	tool: string;
	/** Schema keywords the argument check cannot apply: in enforced mode, calls to this tool are refused. */
	unsupported: string[];
	grantedTo: number;
};

/** The enforcement surfaces and what each one can honestly claim. */
export type SurfaceStatus = {
	surface: "mcp_gateway" | "data_gateway" | "ai_proxy" | "sdk_guards" | "coding_hooks" | "browser_extension";
	/** enforced: no protected action runs without a decision here; monitored: detection and telemetry, bypassable by the code it runs in. */
	level: "enforced" | "partially_protected" | "monitored";
	note: string;
};

export type ProtectReadiness = {
	settings: ProtectSettings;
	agents: { total: number; enrolled: number; revoked: number; killed: number };
	tools: { governed: number; unsupportedSchemas: ToolReadiness[] };
	policies: { total: number; enabled: number; invalid: number };
	approvals: { pending: number; stale: number };
	actions: ActionCounts & { unsettled: ActionView[] };
	/** What blocks turning enforced mode on, in order. Empty means ready. */
	blockers: string[];
	/** What is advised but does not block: no_high_risk_policy when no enabled policy holds, refuses or caps anything. */
	recommendations: string[];
	/** The high-risk actions baseline (baseline.ts): how much of it this environment holds. */
	baseline: BaselineStatus;
	surfaces: SurfaceStatus[];
};

export function surfaceStatuses(mode: ProtectMode): SurfaceStatus[] {
	const gateway: SurfaceStatus["level"] = mode === "enforced" ? "enforced" : "partially_protected";
	return [
		{ surface: "mcp_gateway", level: gateway, note: mode === "enforced" ? "Every tool call is validated, authorized, reserved and recorded before it runs; a failure refuses it." : "Grants, approvals, injection and sequence policies refuse; schema, action-policy, limit and evidence findings are recorded but do not refuse until the mode is enforced." },
		{ surface: "data_gateway", level: "enforced", note: "Every governed read is decided per table and class before it runs." },
		{ surface: "ai_proxy", level: "partially_protected", note: "Model and destination calls are decided when they pass through a Shield360 proxy; a process that reaches a provider directly is not seen." },
		{ surface: "sdk_guards", level: "monitored", note: "In-process guards stop supported provider calls before they leave, but code that can disable the SDK can bypass them. Enforced mode makes a missing guard fail the process, not the boundary." },
		{ surface: "coding_hooks", level: "monitored", note: "Vendor hooks refuse what the vendor lets them see; a vendor without a pre-execution hook, or a user who removes the hook, is not covered." },
		{ surface: "browser_extension", level: "monitored", note: "Managed browsers are covered; unmanaged browsers and native apps are not." },
	];
}

export async function protectReadiness(tenantId: string, now = new Date()): Promise<ProtectReadiness> {
	const settings = await protectSettings(tenantId, now.getTime());
	const [agents, profiles, grants, resources, policies, pending, stale, counts, unsettled, baseline] = await Promise.all([
		prisma.agentIdentity.findMany({ where: { databaseConfigId: tenantId }, select: { id: true, revokedAt: true } }),
		prisma.agentAuthorizationProfile.findMany({ where: { databaseConfigId: tenantId }, select: { agentId: true, killedAt: true } }),
		prisma.agentGrant.findMany({ where: { databaseConfigId: tenantId, resourceKind: "tool_resource", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }, select: { agentId: true, resourceId: true, tools: true, allTools: true } }),
		prisma.toolResource.findMany({ where: { databaseConfigId: tenantId, enabled: true }, select: { id: true, name: true, slug: true, toolCatalog: true } }),
		listActionPolicies(tenantId),
		listApprovals(tenantId, { status: "open" }, now),
		listApprovals(tenantId, { status: "stale" }, now),
		actionCounts(tenantId, new Date(now.getTime() - 86_400_000)),
		unsettledActions(tenantId, now),
		baselineStatus(tenantId),
	]);

	const unsupportedSchemas: ToolReadiness[] = [];
	let governed = 0;
	for (const resource of resources) {
		const onResource = grants.filter((g) => g.resourceId === resource.id);
		if (!onResource.length) continue;
		for (const entry of catalogOf(resource)) {
			const grantedTo = onResource.filter((g) => g.allTools || g.tools.includes(entry.name)).length;
			if (!grantedTo) continue;
			governed++;
			const unsupported = unsupportedKeywords(entry.inputSchema || { type: "object" });
			if (unsupported.length) unsupportedSchemas.push({ resourceId: resource.id, resourceName: resource.name, slug: resource.slug, tool: entry.name, unsupported, grantedTo });
		}
	}
	const { conditionProblem, limitProblem } = await import("./policies");
	const invalid = policies.filter((p) => p.conditions.some((c) => conditionProblem(c)) || p.limits.some((l) => limitProblem(l))).length;

	const blockers: string[] = [];
	if (settings.unavailable) blockers.push("settings_unavailable");
	if (unsupportedSchemas.length) blockers.push("unsupported_schemas");
	if (invalid) blockers.push("invalid_policies");
	if (unsettled.length) blockers.push("unsettled_actions");
	// With no policy that holds, refuses or caps a call, nothing high-risk is gated: grants alone decide.
	const recommendations: string[] = [];
	if (!policies.some((p) => p.enabled && (p.effect !== "allow" || p.limits.length > 0))) recommendations.push("no_high_risk_policy");

	return {
		settings,
		agents: {
			total: agents.length,
			enrolled: profiles.length,
			revoked: agents.filter((a) => a.revokedAt).length,
			killed: profiles.filter((p) => p.killedAt).length,
		},
		tools: { governed, unsupportedSchemas },
		policies: { total: policies.length, enabled: policies.filter((p) => p.enabled).length, invalid },
		approvals: { pending: pending.length, stale: stale.length },
		actions: { ...counts, unsettled },
		blockers,
		recommendations,
		baseline,
		surfaces: surfaceStatuses(settings.mode),
	};
}
