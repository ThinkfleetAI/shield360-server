import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import type { InventoryAsset, InventoryReport } from "@/lib/platform/governance/inventory/types";
import type { FindingView } from "@/lib/platform/governance/findings/types";
import type { AiRiskView } from "@/lib/platform/governance/risk/types";
import type { ComplianceOverview } from "@/lib/platform/compliance/overview";
import type { AccountRow } from "@/lib/platform/ai-accounts/read";
import type { LeastPrivilegeReport } from "@/lib/platform/agent-gateway/least-privilege";
import { cached } from "@/lib/platform/command-center/cache";
import type { ComplianceAppItem, ComplianceAuditItem, ComplianceCommandCenter, ComplianceFindingItem, FrameworkReadiness } from "@/lib/platform/command-center/types";
import { consoleLog } from "@/utils/log";

// SHIELD: business command centers — Compliance & Risk. What a risk, legal or
// audit reader needs to see now and act on, for the caller's own database
// config, in one read:
//
//   - readiness by framework, from the daily control status history (the
//     stored snapshot, not a fresh evaluation), open high risks, legal holds
//     in force and audits coming up;
//   1. who is using AI (the AI inventory: people, tools, agents, apps);
//   2. whether it does what it should (data protection and prompt injection
//      outcomes, policy violations, agent decisions refused, Blueprint drift);
//   3. whether it is gaining access it should not (over-privileged and
//      ownerless agents, elevation requests, new MCP servers and agents);
//   4. whether people use the proper accounts (personal and other
//      organisations' AI accounts).
//
// Then what needs attention: AI apps awaiting a decision, findings past due,
// audits with evidence gaps, high risks. Detection-side data (Security's) is
// summarised as counts; nothing here links to it.
//
// The reads are cached per database config for a short while; what the
// person may see (names) and do is worked out on every request.

const COMPLIANCE_TTL_MS = 2 * 60_000;
// Past its ttl a figure is still shown for this long while one refresh runs behind it.
const STALE_MS = 60 * 60_000;
const BEHAVIOR_WINDOW_DAYS = 7;
const AUDIT_HORIZON_DAYS = 45;
const DAY_MS = 86_400_000;
const TOP = 6;

const DECIDED = new Set(["approved", "exception", "rejected", "retired"]);

/** Assets that want a decision: not approved and not decided, newest first. */
export function awaitingDecision(assets: InventoryAsset[], lifecycle: Map<string, string> | null): ComplianceAppItem[] {
	return assets
		.filter((a) => a.active && !DECIDED.has(a.status))
		.map((a) => ({ key: a.key, name: a.name, type: a.type, vendor: a.vendor, status: a.status, people: a.people.length + (a.reportedUsers || 0), isNew: lifecycle?.get(a.key) === "new" }))
		.sort((a, b) => Number(b.isNew) - Number(a.isNew) || b.people - a.people || a.name.localeCompare(b.name));
}

/** Readiness per framework from the stored statuses of one day. */
export function readinessOf(rows: { framework: string; status: string; count: number }[], day: string | null, labels: Record<string, string>, order: string[]): FrameworkReadiness[] {
	const by = new Map<string, FrameworkReadiness>();
	for (const row of rows) {
		const f = by.get(row.framework) ?? { id: row.framework, name: labels[row.framework] || row.framework, readiness: null, met: 0, gap: 0, noEvidence: 0, notApplicable: 0, day };
		if (row.status === "met") f.met += row.count;
		else if (row.status === "gap") f.gap += row.count;
		else if (row.status === "no_evidence") f.noEvidence += row.count;
		else if (row.status === "not_applicable") f.notApplicable += row.count;
		by.set(row.framework, f);
	}
	for (const f of Array.from(by.values())) {
		const applicable = f.met + f.gap + f.noEvidence;
		f.readiness = applicable > 0 ? f.met / applicable : null;
	}
	return Array.from(by.values()).sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
}

export function findingItem(f: FindingView): ComplianceFindingItem {
	return { id: f.id, title: f.title, severity: f.severity, owner: f.owner, dueDate: f.dueDate, overdue: f.overdue, framework: f.framework, status: f.status };
}

/** Who uses AI, from the inventory: counts only, never names of people. */
export function usageOf(report: InventoryReport): NonNullable<ComplianceCommandCenter["usage"]> {
	const active = report.assets.filter((a) => a.active);
	const people = new Set<string>();
	for (const a of active) for (const p of a.people) people.add(p.toLowerCase());
	const count = (type: string) => active.filter((a) => a.type === type).length;
	return {
		people: people.size,
		tools: count("tool"),
		agents: count("agent"),
		apps: count("application"),
		models: count("model"),
		mcpServers: count("mcp_server"),
		top: active
			.filter((a) => a.type === "tool" || a.type === "agent" || a.type === "application")
			.map((a) => ({ key: a.key, name: a.name, type: a.type, people: a.people.length + (a.reportedUsers || 0) }))
			.sort((a, b) => b.people - a.people)
			.slice(0, TOP),
	};
}

export function accountsOf(rows: Pick<AccountRow, "kind" | "userName" | "hostName" | "tool">[]): NonNullable<ComplianceCommandCenter["accounts"]> {
	const people = new Set<string>();
	const tools = new Map<string, { tool: string; personal: number; otherOrg: number }>();
	const out = { total: rows.length, company: 0, personal: 0, otherOrg: 0, unknown: 0 };
	for (const r of rows) {
		if (r.kind === "company") out.company++;
		else if (r.kind === "personal") out.personal++;
		else if (r.kind === "other_org") out.otherOrg++;
		else out.unknown++;
		if (r.kind === "personal" || r.kind === "other_org") {
			people.add(r.userName.toLowerCase());
			const t = tools.get(r.tool) ?? { tool: r.tool, personal: 0, otherOrg: 0 };
			if (r.kind === "personal") t.personal++;
			else t.otherOrg++;
			tools.set(r.tool, t);
		}
	}
	return { ...out, riskPeople: people.size, tools: Array.from(tools.values()).sort((a, b) => b.personal + b.otherOrg - (a.personal + a.otherOrg)).slice(0, TOP) };
}

// ------------------------------------------------------------------ reads

type AgentSummary = { agents: number; enrolled: number; overdue: number; orphaned: number; pending: number; denied7d: number };

export type ComplianceReadDeps = {
	inventory: (tenantId: string) => Promise<InventoryReport>;
	lifecycle: (tenantId: string, assets: InventoryAsset[]) => Promise<Map<string, string>>;
	findings: (tenantId: string) => Promise<FindingView[]>;
	risks: (tenantId: string) => Promise<AiRiskView[]>;
	overview: (tenantId: string, window: { start: Date; end: Date }) => Promise<ComplianceOverview>;
	agents: (tenantId: string) => Promise<AgentSummary>;
	leastPrivilege: (tenantId: string) => Promise<LeastPrivilegeReport>;
	accounts: (tenantId: string) => Promise<AccountRow[]>;
	blueprintDrift: (tenantId: string) => Promise<number>;
	snapshots: (tenantId: string) => Promise<{ day: string | null; rows: { framework: string; controlId: string; status: string }[] }>;
	audits: (tenantId: string, until: Date) => Promise<{ id: string; title: string; framework: string; controlIds: string[]; plannedDate: Date; status: string }[]>;
	holds: (tenantId: string) => Promise<{ id: string; name: string; reference: string | null; createdAt: Date; custodians: unknown }[]>;
	pendingRequests: (tenantId: string) => Promise<number>;
	frameworkOrder: () => Promise<string[]>;
};

export const liveComplianceDeps: ComplianceReadDeps = {
	inventory: async (tenantId) => (await import("@/lib/platform/governance/inventory")).getInventory(tenantId),
	lifecycle: async (tenantId, assets) => (await import("@/lib/platform/governance/inventory/lifecycle/store")).lifecycleStates(tenantId, assets),
	findings: async (tenantId) => (await import("@/lib/platform/governance/findings")).listFindings(tenantId),
	risks: async (tenantId) => (await (await import("@/lib/platform/governance/risk")).getRiskRegister(tenantId)).risks,
	overview: async (tenantId, window) => (await import("@/lib/platform/compliance/overview")).getComplianceOverview(tenantId, window, null),
	agents: async (tenantId) => (await (await import("@/lib/platform/agent-authorization/overview")).agentList(tenantId)).summary,
	leastPrivilege: async (tenantId) => (await import("@/lib/platform/agent-gateway/least-privilege")).leastPrivilege(tenantId),
	accounts: async (tenantId) => (await import("@/lib/platform/ai-accounts/signals")).readAccountRows(tenantId),
	blueprintDrift: (tenantId) => prisma.agentBlueprint.count({ where: { databaseConfigId: tenantId, status: "approved", driftAlertedFor: { not: "" } } }),
	snapshots: async (tenantId) => {
		const latest = await prisma.controlStatusSnapshot.findFirst({ where: { databaseConfigId: tenantId }, orderBy: { day: "desc" }, select: { day: true } });
		if (!latest) return { day: null, rows: [] };
		const rows = await prisma.controlStatusSnapshot.findMany({
			where: { databaseConfigId: tenantId, day: latest.day },
			select: { framework: true, controlId: true, status: true },
			take: 5000,
		});
		return { day: latest.day.toISOString().slice(0, 10), rows };
	},
	audits: (tenantId, until) =>
		prisma.internalAudit.findMany({
			where: { databaseConfigId: tenantId, status: { in: ["planned", "in_progress"] }, plannedDate: { lte: until } },
			select: { id: true, title: true, framework: true, controlIds: true, plannedDate: true, status: true },
			orderBy: { plannedDate: "asc" },
			take: 20,
		}),
	holds: (tenantId) =>
		prisma.legalHold.findMany({
			where: { databaseConfigId: tenantId, status: "active" },
			select: { id: true, name: true, reference: true, createdAt: true, custodians: true },
			orderBy: { createdAt: "desc" },
			take: 20,
		}),
	pendingRequests: (tenantId) => prisma.aiIntakeRequest.count({ where: { databaseConfigId: tenantId, status: { in: ["submitted", "in_review", "more_info"] } } }),
	frameworkOrder: async () => (await import("@/lib/platform/governance/policy-packs")).POLICY_PACKS.map((p) => p.framework as string),
};

export type ComplianceViewer = {
	auditor: boolean;
	canReadRisks: boolean;
	canReadInventory: boolean;
	canViewHolds: boolean;
	canDecideApps: boolean;
	canManageFindings: boolean;
	canPlaceHold: boolean;
	canReleaseHold: boolean;
	canExportEvidence: boolean;
};

function soft<T>(what: string, unavailable: string[], promise: Promise<T>): Promise<T | null> {
	return promise.catch((err) => {
		unavailable.push(what);
		consoleLog(`Compliance command center: ${what} could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return null;
	});
}

const once = <T>(tenantId: string, part: string, now: Date, read: () => Promise<T>) => cached(`compliance:${tenantId}:${part}`, COMPLIANCE_TTL_MS, read, now.getTime(), STALE_MS);

export async function complianceCommandCenter(tenantId: string, viewer: ComplianceViewer, now = new Date(), deps: ComplianceReadDeps = liveComplianceDeps): Promise<ComplianceCommandCenter> {
	const m = getMessage();
	const unavailable: string[] = [];
	const window = { start: new Date(now.getTime() - BEHAVIOR_WINDOW_DAYS * DAY_MS), end: now };
	const until = new Date(now.getTime() + AUDIT_HORIZON_DAYS * DAY_MS);

	const inventoryRead = viewer.canReadInventory ? soft("inventory", unavailable, once(tenantId, "inventory", now, () => deps.inventory(tenantId))) : Promise.resolve(null);
	const [inventory, findings, risks, overview, agents, privilege, accounts, drift, snapshots, audits, holds, pending, order] = await Promise.all([
		inventoryRead,
		soft("findings", unavailable, deps.findings(tenantId)),
		viewer.canReadRisks ? soft("risks", unavailable, deps.risks(tenantId)) : Promise.resolve(null),
		soft("behavior", unavailable, once(tenantId, "overview", now, () => deps.overview(tenantId, window))),
		soft("agents", unavailable, once(tenantId, "agents", now, () => deps.agents(tenantId))),
		soft("access", unavailable, once(tenantId, "least-privilege", now, () => deps.leastPrivilege(tenantId))),
		soft("accounts", unavailable, once(tenantId, "accounts", now, () => deps.accounts(tenantId))),
		soft("drift", unavailable, deps.blueprintDrift(tenantId)),
		soft("frameworks", unavailable, deps.snapshots(tenantId)),
		soft("audits", unavailable, deps.audits(tenantId, until)),
		soft("holds", unavailable, deps.holds(tenantId)),
		soft("requests", unavailable, deps.pendingRequests(tenantId)),
		deps.frameworkOrder().catch(() => [] as string[]),
	]);
	const lifecycle = inventory ? await soft("lifecycle", unavailable, once(tenantId, "lifecycle", now, () => deps.lifecycle(tenantId, inventory.assets))) : null;

	// Readiness by framework, from the latest recorded day.
	const counted = new Map<string, { framework: string; status: string; count: number }>();
	for (const r of snapshots?.rows ?? []) {
		const key = `${r.framework}\u0000${r.status}`;
		const row = counted.get(key) ?? { framework: r.framework, status: r.status, count: 0 };
		row.count += 1;
		counted.set(key, row);
	}
	const frameworks = readinessOf(Array.from(counted.values()), snapshots?.day ?? null, m.CONTROLS_FRAMEWORK_LABELS, order);

	// Audits due, each with the controls in scope that have a gap or no evidence.
	const missing = new Map<string, string[]>();
	for (const r of snapshots?.rows ?? []) {
		if (r.status !== "gap" && r.status !== "no_evidence") continue;
		missing.set(r.framework, [...(missing.get(r.framework) ?? []), r.controlId]);
	}
	const auditItems: ComplianceAuditItem[] = (audits ?? []).map((a) => {
		const gaps = (missing.get(a.framework) ?? []).filter((c) => !a.controlIds.length || a.controlIds.includes(c)).sort();
		return {
			id: a.id,
			title: a.title,
			framework: a.framework,
			frameworkName: m.CONTROLS_FRAMEWORK_LABELS[a.framework] || a.framework,
			plannedDate: a.plannedDate.toISOString().slice(0, 10),
			status: a.status,
			gaps: gaps.length,
			gapControls: gaps.slice(0, 10),
		};
	});

	const liveRisks = (risks ?? []).filter((r) => (r.status === "open" || r.status === "treating") && (r.level === "high" || r.level === "critical"));
	const overdue = (findings ?? []).filter((f) => f.overdue).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
	const apps = inventory ? awaitingDecision(inventory.assets, lifecycle) : [];
	const overPrivileged = privilege ? new Set(privilege.findings.map((f) => f.agentId)).size : 0;
	const newConnectors = inventory
		? inventory.assets
				.filter((a) => (a.type === "mcp_server" || a.type === "agent") && lifecycle?.get(a.key) === "new")
				.map((a) => ({ key: a.key, name: a.name, type: a.type, vendor: a.vendor, status: a.status, people: a.people.length + (a.reportedUsers || 0), isNew: true }))
				.slice(0, TOP)
		: [];

	return {
		generatedAt: now.toISOString(),
		window: { start: window.start.toISOString(), end: window.end.toISOString() },
		frameworks,
		posture: {
			highRisks: risks ? liveRisks.length : null,
			activeHolds: overview?.holds.active ?? holds?.length ?? 0,
			auditsDue: auditItems.length,
			overdueFindings: overdue.length,
		},
		usage: inventory ? usageOf(inventory) : null,
		behavior: overview
			? {
					dataBlocked: overview.dataProtection.blocked,
					dataRedacted: overview.dataProtection.redacted,
					dataWarned: overview.dataProtection.warned,
					injectionBlocked: overview.injection.blocked,
					policyViolations: overview.policies?.violations ?? 0,
					agentDenied7d: agents ? agents.denied7d : null,
					blueprintDrift: drift,
				}
			: null,
		access: agents
			? {
					agents: agents.agents,
					overPrivileged,
					ownerless: agents.orphaned + Math.max(0, agents.agents - agents.enrolled),
					reviewOverdue: agents.overdue,
					pendingElevations: agents.pending,
					newConnectors,
				}
			: null,
		accounts: accounts ? accountsOf(accounts) : null,
		attention: {
			apps: apps.slice(0, TOP),
			findings: overdue.slice(0, TOP).map(findingItem),
			reviewDue: (findings ?? []).filter((f) => f.reviewDue).length,
			audits: auditItems.slice(0, TOP),
			risks: liveRisks.slice(0, TOP).map((r) => ({ id: r.id, title: r.title, level: r.level, owner: viewer.auditor ? "" : r.owner })),
			pendingRequests: pending ?? 0,
		},
		holds: viewer.canViewHolds
			? (holds ?? []).map((h) => ({ id: h.id, name: h.name, reference: h.reference, createdAt: h.createdAt.toISOString(), custodians: Array.isArray(h.custodians) ? h.custodians.length : 0 }))
			: null,
		setup: {
			inventory: !!inventory && inventory.assets.length > 0,
			frameworks: frameworks.length > 0,
			findings: (findings ?? []).length > 0,
			audits: (audits ?? []).length > 0,
		},
		can: {
			decideApps: viewer.canDecideApps,
			manageFindings: viewer.canManageFindings,
			placeHold: viewer.canPlaceHold,
			releaseHold: viewer.canReleaseHold,
			exportEvidence: viewer.canExportEvidence,
			readOnly: viewer.auditor,
		},
		unavailable,
	};
}
