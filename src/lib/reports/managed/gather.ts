import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import type { MetricParams } from "@/lib/platform/common";
import { environmentName } from "@/lib/platform/governance/report-format";
import type { ReportCaller } from "@/lib/reports/ai-spend-risk/caller";
import type { ReportPeriod } from "@/lib/reports/ai-spend-risk/period";
import { managedProvider } from "@/lib/managed/providers";
import { currentGrantTier } from "@/lib/managed/targets";
import type { ManagedTier } from "@/lib/managed/tiers";
import type { ActionStats, FindingStats, ManagedReportData } from "./managed-report";

// SHIELD: managed tiers — the data behind the monthly managed service report
// (managed-report.ts). The AI spend & risk report's own gather for its
// sections, the security posture summary's for virtual-patch coverage (one
// bounded Known CVEs read), and indexed Postgres reads for the rest. Each part
// is read on its own: one that fails leaves only its section "unavailable".
// Only what the tier shows is read.

const DAY_MS = 86_400_000;
const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;

async function settle<T>(read: () => Promise<T>): Promise<T | null> {
	try {
		return await read();
	} catch {
		return null;
	}
}

const median = (values: number[]) => {
	if (!values.length) return null;
	const sorted = [...values].sort((a, b) => a - b);
	const mid = Math.floor(sorted.length / 2);
	return Math.round(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
};

type FindingRow = { severity: string; createdAt: Date; dueAt: Date | null; firstResponseAt: Date | null; resolvedAt: Date | null };

/** Counts over findings opened in a window, plus what is open and overdue now. Pure. */
export function findingStats(rows: FindingRow[], current: { open: number; acknowledged: number; overdueNow: number }): FindingStats {
	const opened = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
	for (const r of rows) {
		const key = (SEVERITIES as readonly string[]).includes(r.severity) ? (r.severity as keyof typeof opened) : "info";
		opened[key] += 1;
	}
	const targeted = rows.filter((r) => r.dueAt);
	const responded = rows.filter((r) => r.firstResponseAt);
	const resolved = rows.filter((r) => r.resolvedAt);
	return {
		...current,
		opened,
		withTarget: targeted.length,
		metTarget: targeted.filter((r) => r.firstResponseAt && r.firstResponseAt.getTime() <= r.dueAt!.getTime()).length,
		medianResponseMinutes: median(responded.map((r) => (r.firstResponseAt!.getTime() - r.createdAt.getTime()) / 60_000)),
		resolved: resolved.length,
		medianResolveMinutes: median(resolved.map((r) => (r.resolvedAt!.getTime() - r.createdAt.getTime()) / 60_000)),
	};
}

/** Counts of action requests made in a window, by what became of them. Pure. */
export function actionStats(rows: { status: string; source: string; decidedAt: Date | null }[]): ActionStats {
	const count = (status: string) => rows.filter((r) => r.status === status).length;
	return {
		requested: rows.filter((r) => r.source === "request").length,
		approved: rows.filter((r) => r.source === "request" && r.decidedAt && r.status !== "declined").length,
		declined: count("declined"),
		expired: count("expired"),
		executed: rows.filter((r) => ["executed", "undone", "reverted"].includes(r.status)).length,
		undone: count("undone"),
		reverted: count("reverted"),
		failed: count("failed"),
		playbookRuns: rows.filter((r) => r.source === "playbook").length,
	};
}

/** An address as a report shows it to somebody who may not see client addresses: its /24 (IPv4) or /48 (IPv6). */
export function maskAddress(target: string): string {
	const [ip] = target.split("/");
	if (ip.includes(":")) return `${ip.split(":").slice(0, 3).join(":")}::/48`;
	const parts = ip.split(".");
	return parts.length === 4 ? `${parts.slice(0, 3).join(".")}.0/24` : target;
}

/** SHIELD: managed relay — exported for the relay's monthly counts (lib/managed/relay/summary.ts). */
export async function findingsIn(organisationId: string, start: Date, end: Date, now: Date): Promise<FindingStats> {
	const [rows, open, acknowledged, overdueNow] = await Promise.all([
		prisma.managedFinding.findMany({
			where: { organisationId, createdAt: { gte: start, lt: end } },
			select: { severity: true, createdAt: true, dueAt: true, firstResponseAt: true, resolvedAt: true },
			take: 5000,
		}),
		prisma.managedFinding.count({ where: { organisationId, status: "open" } }),
		prisma.managedFinding.count({ where: { organisationId, status: "acknowledged" } }),
		prisma.managedFinding.count({ where: { organisationId, status: { in: ["open", "acknowledged"] }, firstResponseAt: null, dueAt: { lt: now } } }),
	]);
	return findingStats(rows, { open, acknowledged, overdueNow });
}

export async function actionsIn(organisationId: string, start: Date, end: Date): Promise<ActionStats> {
	const rows = await prisma.managedActionRequest.findMany({ where: { organisationId, createdAt: { gte: start, lt: end } }, select: { status: true, source: true, decidedAt: true }, take: 5000 });
	return actionStats(rows);
}

export async function gatherManagedReportData(
	caller: ReportCaller & { provider?: boolean },
	period: ReportPeriod,
	options: { now: Date; params?: Partial<MetricParams> }
): Promise<ManagedReportData> {
	const m = getMessage();
	const now = options.now;
	const grant = await currentGrantTier(caller.organisationId, now);
	if (!grant) {
		// Loaded here: the schedule module pulls in the session stack.
		const { ScheduleError } = await import("@/lib/reports/ai-spend-risk/schedule");
		throw new ScheduleError(m.MMR_NO_GRANT, 409);
	}
	const tier: ManagedTier = grant.tier;
	const security = tier !== "watch";
	const range = { gte: period.start, lt: period.end };
	const [organisation, config] = await Promise.all([
		prisma.organisation.findUnique({ where: { id: caller.organisationId }, select: { name: true } }),
		prisma.databaseConfig.findUnique({ where: { id: caller.databaseConfigId }, select: { environment: true, project: { select: { name: true } } } }),
	]);

	const spendSections = await settle(async () => {
		const { gatherAiSpendRiskData } = await import("@/lib/reports/ai-spend-risk/gather");
		const { buildAiSpendRiskModel } = await import("@/lib/reports/ai-spend-risk/model");
		const params = { ...(options.params ?? {}), timeLimit: { start: period.start.toISOString(), end: period.end.toISOString(), type: "CUSTOM" } } as MetricParams;
		const data = await gatherAiSpendRiskData(caller, period, { showPeople: caller.showPeople, params, now });
		return buildAiSpendRiskModel(data, { showPeople: caller.showPeople }).model.sections;
	});
	const findings = await settle(() => findingsIn(caller.organisationId, period.start, period.end, now));
	const actions = await settle(() => actionsIn(caller.organisationId, period.start, period.end));

	const attacks = security
		? await settle(async () => {
				const groups = await prisma.responseAction.groupBy({ by: ["outcome"], where: { databaseConfigId: caller.databaseConfigId, createdAt: range }, _count: { _all: true } });
				const of = (outcome: string) => groups.find((g) => g.outcome === outcome)?._count._all ?? 0;
				return { blocked: of("blocked"), challenged: of("challenged"), alerted: of("alerted") };
			})
		: null;
	const posture = security
		? await settle(async () => {
				const { gatherPostureData } = await import("@/lib/reports/posture/posture");
				return gatherPostureData(caller, 30, now);
			})
		: null;
	const masked = !!caller.provider || !caller.showPeople;
	const attackers = security
		? await settle(async () => {
				const groups = await prisma.responseAction.groupBy({
					by: ["target"],
					where: { databaseConfigId: caller.databaseConfigId, targetKind: "client_ip", outcome: { in: ["blocked", "challenged"] }, createdAt: range },
					_count: { _all: true },
					_max: { createdAt: true },
					orderBy: { _count: { target: "desc" } },
					take: 10,
				});
				return groups.map((g) => ({ target: masked ? maskAddress(g.target) : g.target, actions: g._count._all, lastAction: g._max.createdAt?.toISOString() ?? "" }));
			})
		: null;

	const plus = tier === "guard_plus";
	const evidence = plus
		? await settle(async () => {
				const audit = (action?: string) => prisma.auditEvent.count({ where: { organisationId: caller.organisationId, createdAt: range, ...(action ? { action } : {}) } });
				const [auditEvents, approvals, declines, undos, playbooksActive] = await Promise.all([
					audit(),
					audit("managed.action.approve"),
					audit("managed.action.decline"),
					audit("managed.action.undo"),
					prisma.managedPlaybook.count({ where: { organisationId: caller.organisationId, revokedAt: null } }),
				]);
				return { auditEvents, approvals, declines, undos, playbooksActive };
			})
		: null;
	const quarter = plus
		? await settle(async () => {
				const start = new Date(now.getTime() - 90 * DAY_MS);
				const [qf, qa] = await Promise.all([findingsIn(caller.organisationId, start, now, now), actionsIn(caller.organisationId, start, now)]);
				return { findings: qf, actions: qa };
			})
		: null;

	return {
		tier,
		providerName: managedProvider(grant.providerKey)?.name ?? grant.providerKey,
		organisationName: organisation?.name || "",
		environmentName: environmentName(config?.project?.name, config?.environment) || caller.databaseConfigId,
		period: { key: period.key, start: period.start, end: period.end },
		generatedAt: now,
		spendSections,
		findings,
		actions,
		attacks,
		posture,
		attackers,
		evidence,
		quarter,
	};
}
