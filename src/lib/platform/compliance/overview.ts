import prisma from "@/lib/prisma";
import { ch, num, readCollector, Window } from "@/lib/platform/collector/queries";
import { NOT_PROXY_HEARTBEAT_SQL } from "@/lib/platform/collector/proxy-setup";
import { COLLECTOR_SCHEMA } from "@/lib/platform/collector/schema";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { getCollectorPolicy } from "@/lib/platform/collector/policy";
import { getGuardEventsReport } from "@/lib/platform/compliance/guard-events";
import { getInjectionTotals } from "@/lib/platform/compliance/injection-events";
import { getViolationTotals } from "@/lib/platform/sequence-policies/violations";
import getMessage from "@/constants/messages";
import { EMPTY_CODING_AGENTS, getCodingAgentsCompliance, type CodingAgentsCompliance } from "@/lib/platform/compliance/coding-agents";
import { OTEL_TTL_HOURS } from "@/lib/platform/otlp/schema";
import { TRACES_SOURCE_LABEL, tracesSource } from "@/lib/platform/compliance/hold-sources";
import { DATA_ACCESS_RECORD_RETENTION_DAYS } from "@/lib/platform/retention/periods";

// The Compliance overview: whether sensitive data is being stopped, what is
// being kept and for how long, what is under legal hold, and who has been
// looking at what. One screen a reviewer can be walked through, with a way
// into each report behind it.
//
// The audit part is only for owners and admins, as the audit log itself is;
// everything else is what any member of the organisation may already read.

export type ComplianceOverview = {
	guard: {
		/** off | warn | block — what coding agents may send to their models. */
		level: string;
		files: boolean;
		/** Computers that reported in the last week. */
		computers: number;
	};
	dataProtection: {
		events: number;
		blocked: number;
		redacted: number;
		warned: number;
		people: number;
		trend: { bucket: string; blocked: number; redacted: number; warned: number }[];
		topKinds: { kind: string; events: number; blocked: number }[];
		topPeople: { userName: string; events: number; blocked: number }[];
	};
	/** SHIELD: prompt injection found by coding-agent hooks and the MCP gateway. */
	injection: { agentsMode: string; gatewayMode: string; events: number; blocked: number; warned: number };
	/** SHIELD: sequence-policy violations, live and from the scan. */
	policies?: { violations: number; blocked: number; warned: number };
	holds: { active: number; released: number; recordsHeld: number; custodians: number };
	/** What the coding agents did in the window, from their sessions. */
	codingAgents: CodingAgentsCompliance;
	audit: {
		records: number;
		changes: number;
		access: number;
		failedSignIns: number;
		denied: number;
		recentAccess: { at: string; actor: string; action: string; target: string }[];
	} | null;
	/** What is kept and for how long, as the deployment is configured. */
	retention: { source: string; days: number | null; note?: string }[];
};

const SOURCE_LABELS: Record<string, string> = {
	[COLLECTOR_TABLES.usage]: "AI usage",
	[COLLECTOR_TABLES.outputSessions]: "Coding output",
	[COLLECTOR_TABLES.appActivity]: "App activity",
	[COLLECTOR_TABLES.siteActivity]: "AI site activity",
	[COLLECTOR_TABLES.appSpans]: "App sessions",
	[COLLECTOR_TABLES.machineStates]: "Computer states",
	[COLLECTOR_TABLES.browsingVisits]: "Websites visited",
	[COLLECTOR_TABLES.networkObservations]: "Network observations",
	[COLLECTOR_TABLES.heartbeats]: "Collector check-ins",
	[COLLECTOR_TABLES.guardEvents]: "Data protection events",
	[COLLECTOR_TABLES.injectionEvents]: getMessage().COMPLIANCE_RETENTION_INJECTION,
	[COLLECTOR_TABLES.policyViolations]: getMessage().COMPLIANCE_RETENTION_POLICY_VIOLATIONS,
	// SHIELD: interaction records.
	[COLLECTOR_TABLES.aiInteractions]: getMessage().AI_INTERACTIONS_SOURCE_LABEL,
	[tracesSource.table]: TRACES_SOURCE_LABEL,
};

export const sourceLabel = (table: string) => SOURCE_LABELS[table] || table;

/**
 * SHIELD: role views — the overview an Auditor reads (the page they land on):
 * totals only. An Auditor's access excludes people and their work, so the
 * names in the top list and the coding agent activity are left out.
 */
export const overviewForAuditor = (overview: ComplianceOverview): ComplianceOverview => ({
	...overview,
	dataProtection: { ...overview.dataProtection, topPeople: [] },
	codingAgents: EMPTY_CODING_AGENTS,
	audit: null,
});

export async function getComplianceOverview(
	tenantId: string,
	window: Window,
	organisationId: string | null,
	zone = "UTC"
): Promise<ComplianceOverview> {
	const [policy, computers, report, holds, audit, codingAgents, injection, policyViolations] = await Promise.all([
		getCollectorPolicy(tenantId).catch(() => null),
		readCollector<{ computers: number }>(
			// SHIELD: AI proxies are not computers.
			`SELECT uniqExact(host_name) AS computers FROM ${COLLECTOR_TABLES.heartbeats}
			WHERE ${tenantPredicate(tenantId)} AND ${NOT_PROXY_HEARTBEAT_SQL} AND timestamp >= ${ch(new Date(Date.now() - 7 * 86400000))}`,
			tenantId
		).catch(() => []),
		getGuardEventsReport(tenantId, window, {}, zone).catch(() => null),
		prisma.legalHold.findMany({
			where: { databaseConfigId: tenantId },
			select: { status: true, custodians: true, preservedCounts: true },
		}).catch(() => []),
		organisationId ? auditSummary(organisationId, window) : Promise.resolve(null),
		// Never the reason the overview fails: a tenant with no traces table
		// yet, or a slow one, still gets the rest of the page.
		getCodingAgentsCompliance(tenantId, window).catch(() => EMPTY_CODING_AGENTS),
		getInjectionTotals(tenantId, window).catch(() => ({ events: 0, blocked: 0, warned: 0 })),
		getViolationTotals(tenantId, window).catch(() => ({ violations: 0, blocked: 0, warned: 0 })),
	]);

	const active = holds.filter((h) => h.status === "active");
	const custodians = new Set<string>();
	let recordsHeld = 0;
	for (const hold of active) {
		for (const c of Array.isArray(hold.custodians) ? (hold.custodians as { type?: string; name?: string }[]) : []) {
			if (c?.name) custodians.add(`${c.type}:${c.name}`);
		}
		for (const n of Object.values((hold.preservedCounts || {}) as Record<string, unknown>)) recordsHeld += num(n);
	}

	return {
		guard: {
			level: policy?.agentGuard || "off",
			files: !!policy?.agentGuardFiles,
			computers: num(computers[0]?.computers),
		},
		dataProtection: {
			events: report?.summary.events || 0,
			blocked: report?.summary.blocked || 0,
			redacted: report?.summary.redacted || 0,
			warned: report?.summary.warned || 0,
			people: report?.summary.people || 0,
			trend: report?.trend || [],
			topKinds: (report?.byKind || []).slice(0, 6),
			topPeople: (report?.byPerson || []).slice(0, 6).map(({ userName, events, blocked }) => ({ userName, events, blocked })),
		},
		injection: {
			agentsMode: policy?.injectionMode || "warn",
			gatewayMode: policy?.gatewayInjectionMode || "warn",
			...injection,
		},
		policies: policyViolations,
		holds: {
			active: active.length,
			released: holds.length - active.length,
			recordsHeld,
			custodians: custodians.size,
		},
		codingAgents,
		audit,
		retention: [
			...COLLECTOR_SCHEMA.map((schema) => ({ source: sourceLabel(schema.table), days: schema.ttl.days })),
			{ source: TRACES_SOURCE_LABEL, days: Math.round(OTEL_TTL_HOURS / 24), note: "Coding-agent sessions and application traces" },
			// SHIELD: agent data gateway — access records, aged out by the daily retention job.
			{ source: getMessage().DATA_GATEWAY_RETENTION_SOURCE, days: DATA_ACCESS_RECORD_RETENTION_DAYS, note: getMessage().DATA_GATEWAY_RETENTION_NOTE },
			{ source: "Audit log", days: null, note: "Kept indefinitely; never edited or deleted" },
			{ source: "Records under legal hold", days: null, note: "Kept until the hold is released" },
		],
	};
}

async function auditSummary(organisationId: string, window: Window): Promise<ComplianceOverview["audit"]> {
	const where = { organisationId, createdAt: { gte: window.start, lte: window.end } };
	const [byCategory, failedSignIns, denied, recent] = await Promise.all([
		prisma.auditEvent.groupBy({ by: ["category"], where, _count: { _all: true } }),
		prisma.auditEvent.count({ where: { ...where, category: "auth", outcome: "failed" } }),
		prisma.auditEvent.count({ where: { ...where, outcome: "denied" } }),
		prisma.auditEvent.findMany({
			where: { ...where, category: "access" },
			orderBy: { createdAt: "desc" },
			take: 5,
			select: { createdAt: true, actorEmail: true, action: true, targetType: true, targetId: true },
		}),
	]);
	const count = (c: string) => byCategory.find((b) => b.category === c)?._count._all || 0;
	return {
		records: byCategory.reduce((n, b) => n + b._count._all, 0),
		changes: count("change"),
		access: count("access"),
		failedSignIns,
		denied,
		recentAccess: recent.map((r) => ({
			at: r.createdAt.toISOString(),
			actor: r.actorEmail || "",
			action: r.action,
			target: r.targetId ? `${r.targetType ? `${r.targetType}: ` : ""}${r.targetId}` : "",
		})),
	};
}
