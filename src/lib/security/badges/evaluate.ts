import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { writeAuditEvent } from "@/lib/audit/record";
import { withLease } from "@/lib/scheduler/lease";
import { consoleLog } from "@/utils/log";
import { liveEvidence, type Evidence } from "./evidence";
import { BADGE_CHECKS, isBadgeCheck, statusOf, type BadgeCheck, type BadgeStatus, type CheckResult } from "./model";
import { holdsSecurityModule, onPaidPlan } from "./plan";

// SHIELD: "Secured by Shield360" badge — evaluating a badge's checks.
//
// Every enabled badge is evaluated every 15 minutes (cron.ts) and on demand
// from its settings. The outcome (each check's result, the status, when) is
// stored on the badge; the public endpoints read only that, so a visitor
// never triggers a ClickHouse read.
//
// A badge that was verified and stops (a check fails, the module lapses) is
// revoked at once: the next image, page or statement shows "verification
// unavailable". The change is written to the audit log and raised as an alert
// to the organisation, once per failing run. Coming back is audited too.
// A check whose evidence cannot be read does not pass: the badge never claims
// what was not checked.

export type EvaluateDeps = {
	evidence: Evidence;
	paidPlan: (organisationId: string) => Promise<boolean>;
	moduleHeld: (organisationId: string) => Promise<boolean>;
	emit: typeof emitAlertEvent;
	audit: (input: { organisationId: string; databaseConfigId: string; action: string; badgeId: string; metadata: Record<string, unknown> }) => Promise<void>;
};

async function liveAudit(input: Parameters<EvaluateDeps["audit"]>[0]) {
	await writeAuditEvent(
		{ category: "change", action: input.action, outcome: "success", targetType: "app_badge", targetId: input.badgeId, metadata: input.metadata },
		{ actorType: "system", organisationId: input.organisationId, databaseConfigId: input.databaseConfigId }
	);
}

export const liveEvaluateDeps: EvaluateDeps = {
	evidence: liveEvidence,
	paidPlan: onPaidPlan,
	moduleHeld: holdsSecurityModule,
	emit: emitAlertEvent,
	audit: liveAudit,
};

type BadgeRow = {
	id: string;
	databaseConfigId: string;
	app: string;
	enabled: boolean;
	checks: string[];
	status: string;
	failingSince: Date | null;
};

const SELECT = { id: true, databaseConfigId: true, app: true, enabled: true, checks: true, status: true, failingSince: true } as const;

/** Each selected check's result. A read that fails is recorded as an error and does not pass. */
export async function runChecks(
	checks: readonly BadgeCheck[],
	scope: { tenantId: string; organisationId: string; app: string },
	deps: Pick<EvaluateDeps, "evidence" | "paidPlan">,
	now: Date
): Promise<CheckResult[]> {
	const one = async (id: BadgeCheck): Promise<CheckResult> => {
		try {
			if (id === "plan") return { id, passed: await deps.paidPlan(scope.organisationId) };
			const read =
				id === "reporting"
					? deps.evidence.lastSpan
					: id === "guard"
						? deps.evidence.lastGuardDecision
						: deps.evidence.lastInjectionCheck;
			const last = await read(scope.tenantId, scope.app, now);
			return { id, passed: !!last, lastSeen: last ? last.toISOString() : null };
		} catch (err) {
			consoleLog(`Badge check ${id} could not be read: ${err instanceof Error ? err.name : "error"}`);
			return { id, passed: false, error: true };
		}
	};
	return Promise.all(BADGE_CHECKS.filter((c) => checks.includes(c)).map(one));
}

export type EvaluationOutcome = { status: BadgeStatus; results: CheckResult[]; revoked: boolean; restored: boolean };

/** Evaluates one badge now, stores the outcome, and audits and alerts on a change. */
export async function evaluateBadge(badgeId: string, now: Date = new Date(), deps: EvaluateDeps = liveEvaluateDeps): Promise<EvaluationOutcome | null> {
	const badge = (await prisma.appBadge.findUnique({ where: { id: badgeId }, select: SELECT })) as BadgeRow | null;
	if (!badge) return null;
	const config = await prisma.databaseConfig.findUnique({
		where: { id: badge.databaseConfigId },
		select: { projectId: true, project: { select: { organisationId: true } } },
	});
	const organisationId = config?.project?.organisationId;
	if (!organisationId) return null;

	const checks = badge.checks.filter(isBadgeCheck);
	const moduleHeld = await deps.moduleHeld(organisationId).catch(() => false);
	const results = moduleHeld ? await runChecks(checks, { tenantId: badge.databaseConfigId, organisationId, app: badge.app }, deps, now) : [];
	const status = statusOf(checks, results, moduleHeld);
	const verified = status === "verified";
	const wasVerified = badge.status === "verified";
	const revoked = badge.enabled && wasVerified && !verified;
	const restored = badge.enabled && !wasVerified && badge.status !== "pending" && verified;

	await prisma.appBadge.update({
		where: { id: badge.id },
		data: {
			status,
			results: results as unknown as object,
			evaluatedAt: now,
			...(verified ? { lastVerifiedAt: now, failingSince: null } : { failingSince: badge.failingSince ?? now }),
		},
	});

	const failed = results.filter((r) => !r.passed).map((r) => r.id);
	if (revoked) {
		const m = getMessage();
		const reason = moduleHeld ? failed : ["module"];
		await deps.audit({ organisationId, databaseConfigId: badge.databaseConfigId, action: "app_badge.revoked", badgeId: badge.id, metadata: { app: badge.app, failed: reason.join(",") } });
		await deps.emit({
			organisationId,
			projectId: config?.projectId || undefined,
			databaseConfigId: badge.databaseConfigId,
			kind: "badge.revoked",
			severity: "warning",
			title: m.APP_BADGE_REVOKED_TITLE(badge.app),
			body: moduleHeld ? m.APP_BADGE_REVOKED_BODY(failed.map((c) => m.APP_BADGE_CHECK_LABELS[c] || c).join(", ")) : m.APP_BADGE_REVOKED_MODULE_BODY,
			link: "/agents",
			dedupeKey: `badge:${badge.id}:${(badge.failingSince ?? now).toISOString()}`,
			occurredAt: now,
			attributes: { app: badge.app, failed: reason.join(",") },
		});
	} else if (restored) {
		await deps.audit({ organisationId, databaseConfigId: badge.databaseConfigId, action: "app_badge.restored", badgeId: badge.id, metadata: { app: badge.app } });
	}
	return { status, results, revoked, restored };
}

const LEASE = "app-badge-evaluation";
const LEASE_TTL_MS = 10 * 60_000;
const BATCH = 500;

export type RunResult = { evaluated: number; revoked: number; failed: number };

/** One pass over every enabled badge, oldest evaluation first. */
export async function evaluateAllBadges(now: Date = new Date(), deps: EvaluateDeps = liveEvaluateDeps): Promise<RunResult> {
	const result: RunResult = { evaluated: 0, revoked: 0, failed: 0 };
	const badges = await prisma.appBadge.findMany({
		where: { enabled: true },
		select: { id: true },
		orderBy: { evaluatedAt: { sort: "asc", nulls: "first" } },
		take: BATCH,
	});
	for (const { id } of badges) {
		try {
			const outcome = await evaluateBadge(id, now, deps);
			if (!outcome) continue;
			result.evaluated += 1;
			if (outcome.revoked) result.revoked += 1;
		} catch (err) {
			result.failed += 1;
			consoleLog(`Badge evaluation failed: ${err instanceof Error ? err.name : "error"}`);
		}
	}
	return result;
}

/** The scheduled run, once across the fleet. */
export async function runBadgeEvaluation(now: Date = new Date(), deps: EvaluateDeps = liveEvaluateDeps) {
	const outcome = await withLease(LEASE, LEASE_TTL_MS, () => evaluateAllBadges(now, deps));
	return outcome.ran ? { ran: true, ...outcome.result } : { ran: false, reason: "lease-held" };
}
