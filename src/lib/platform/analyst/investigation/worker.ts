import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { isAlertSeverity } from "@/lib/alerts/kinds";
import { consoleLog } from "@/utils/log";
import { upsertFinding } from "../findings";
import { environmentForAlert } from "../model";
import { type Pseudonymiser } from "../privacy";
import { runAnalystTask } from "../service";
import type { EvidenceRef } from "../types";
import { queueInvestigationReady } from "./notify";
import { INVESTIGATION_SYSTEM_PROMPT, INVESTIGATION_WRAP_UP, cleanSummary, investigationBrief, parseConfidence, type SimilarForBrief } from "./prompt";
import { investigationTools, type InvestigationToolContext } from "./tools";
// SHIELD: the app an alert names, for the investigation's telemetry tools.
import { appOfAlert } from "./telemetry";
// SHIELD: one investigation per incident.
import { groupedFinding } from "./group";

// The investigation job: run by the analyst cron every couple of minutes.
//
// It claims pending investigations oldest first — moving each from pending
// to running with a lease, only if still pending and unleased, so two workers
// never run the same one — and runs at most a few per tick, one at a time,
// each bounded by the analyst service's step cap and timeout. Then:
//
//   done      the finding is stored (keyed by the alert, so a retry updates
//             it), the alert records the finding, and the channels told about
//             the alert are queued an "Investigation ready" follow-up
//   skipped   the analyst is off, no model is configured for the environment,
//             the alert has no environment, or the daily budget is spent
//   deferred  the hourly run cap is reached: it stays pending for a later tick
//   failed    the run failed; a timeout, rate limit or provider error is tried
//             once more a few minutes later
//
// Pending work older than a day is dropped as expired rather than run late.

const LEASE_MS = 5 * 60_000;
const RETRY_DELAY_MS = 10 * 60_000;
const EXPIRE_MS = 24 * 3_600_000;
const MAX_ATTEMPTS = 2;
const RETRYABLE = new Set(["timeout", "rate_limited", "provider_error"]);

export type WorkerSummary = { claimed: number; done: number; skipped: number; deferred: number; failed: number; expired: number };

type Investigation = NonNullable<Awaited<ReturnType<typeof prisma.analystInvestigation.findFirst>>>;
type Outcome = "done" | "skipped" | "deferred" | "failed";

async function finish(id: string, status: "skipped" | "failed", reason: string, now: Date) {
	await prisma.analystInvestigation.update({ where: { id }, data: { status, reason, lockedUntil: null, finishedAt: now } });
}

/** SHIELD: incident memory — similar past incidents of the alert's project, best first. */
async function similarForAlert(
	alert: { organisationId: string; projectId: string | null; kind: string; ruleId: string | null; attributes: unknown },
	databaseConfigId: string,
	now: Date
): Promise<SimilarForBrief[]> {
	const projectId =
		alert.projectId ?? (await prisma.databaseConfig.findFirst({ where: { id: databaseConfigId }, select: { projectId: true } }))?.projectId ?? null;
	if (!projectId) return [];
	const { signatureOf, similarResolutions } = await import("@/lib/incidents/memory");
	return similarResolutions({ organisationId: alert.organisationId, projectId }, [signatureOf(alert)], { now });
}

/** Runs one claimed investigation to an outcome. Never throws. */
export async function investigate(inv: Investigation, now: Date): Promise<Outcome> {
	const m = getMessage();
	try {
		const alert = await prisma.alertEvent.findFirst({ where: { id: inv.alertEventId, organisationId: inv.organisationId } });
		if (!alert) {
			await finish(inv.id, "skipped", "error", now);
			return "skipped";
		}
		const databaseConfigId = await environmentForAlert(alert);
		if (!databaseConfigId) {
			await finish(inv.id, "skipped", "no_environment", now);
			return "skipped";
		}
		const rule = alert.ruleId
			? await prisma.alertRule.findFirst({ where: { id: alert.ruleId, organisationId: alert.organisationId }, select: { type: true, severity: true, params: true } })
			: null;

		// SHIELD: one investigation per incident — another alert of the same incident was investigated within the hour.
		const grouped = await groupedFinding(alert.id, alert.organisationId, now).catch(() => null);
		if (grouped) {
			await prisma.analystInvestigation.update({
				where: { id: inv.id },
				data: { status: "done", reason: "grouped", findingId: grouped, lockedUntil: null, finishedAt: now },
			});
			await prisma.alertEvent.updateMany({ where: { id: alert.id, organisationId: alert.organisationId }, data: { analystFindingId: grouped } });
			return "done";
		}
		// SHIELD: error messages are free text: read only when the organization keeps free text.
		const { mayStoreContent } = await import("@/lib/platform/retention/apply");
		const contentAllowed = await mayStoreContent(databaseConfigId, "free_text").catch(() => false);

		// SHIELD: incident memory — how similar past incidents of the project were fixed, for the brief.
		const similar = await similarForAlert(alert, databaseConfigId, now).catch(() => []);

		const seen: InvestigationToolContext["seen"] = { relatedAlerts: 0, earlierOccurrences: 0 };
		let pseudonymiser: Pseudonymiser | null = null;
		const result = await runAnalystTask({
			organisationId: alert.organisationId,
			databaseConfigId,
			feature: "analyst.investigation",
			subject: { type: "alert", id: alert.id },
			now: () => now,
			prepare: async ({ pseudonymiser: p }) => {
				pseudonymiser = p;
				const brief = investigationBrief(alert, rule, p, now, similar);
				const attributes = alert.attributes && typeof alert.attributes === "object" ? Object.keys(alert.attributes as object) : [];
				return {
					system: INVESTIGATION_SYSTEM_PROMPT,
					brief,
					wrapUp: INVESTIGATION_WRAP_UP,
					tools: investigationTools(
						{
							organisationId: alert.organisationId,
							projectId: alert.projectId,
							databaseConfigId,
							alert: { id: alert.id, kind: alert.kind, dedupeKey: alert.dedupeKey, firedAt: alert.firedAt },
							app: appOfAlert(alert.attributes),
							contentAllowed,
							seen,
						},
						p
					),
					inputSummary: {
						alertKind: alert.kind,
						severity: alert.severity,
						trigger: inv.trigger,
						attributeCount: attributes.length,
						raisedByRule: !!rule,
						occurrences: alert.occurrences,
						similarIncidents: similar.length,
					},
				};
			},
		});

		if (result.status === "refused") {
			if (result.reason === "hourly_cap") {
				// Not now: back in the queue, unchanged, for a later tick.
				await prisma.analystInvestigation.update({
					where: { id: inv.id },
					data: { status: "pending", lockedUntil: null, attempts: Math.max(0, inv.attempts - 1) },
				});
				return "deferred";
			}
			await finish(inv.id, "skipped", result.reason, now);
			return "skipped";
		}

		if (result.status === "failed") {
			const reason = result.errorCode === "timeout" ? "timeout" : "error";
			if (RETRYABLE.has(result.errorCode) && inv.attempts < MAX_ATTEMPTS) {
				await prisma.analystInvestigation.update({
					where: { id: inv.id },
					data: { status: "pending", reason, lockedUntil: new Date(now.getTime() + RETRY_DELAY_MS) },
				});
				return "deferred";
			}
			await finish(inv.id, "failed", reason, now);
			return "failed";
		}

		const p = pseudonymiser as Pseudonymiser | null;
		const title = m.ANALYST_INVESTIGATION_TITLE(p ? p.text(alert.title) : alert.title);
		const aliases = result.subjects.map((s) => s.alias);
		const evidence: EvidenceRef = {
			links: [
				{ label: m.ANALYST_EVIDENCE_ALERT, href: `/alerts?status=all#${alert.id}` },
				...(alert.link && alert.link.startsWith("/") && !alert.link.startsWith("//") ? [{ label: m.ANALYST_EVIDENCE_SOURCE, href: alert.link }] : []),
				...(rule ? [{ label: m.ANALYST_EVIDENCE_RULE, href: "/alerts/rules" }] : []),
			],
			counts: [
				{ label: m.ANALYST_EVIDENCE_OCCURRENCES, value: alert.occurrences },
				{ label: m.ANALYST_EVIDENCE_RELATED, value: seen.relatedAlerts },
				{ label: m.ANALYST_EVIDENCE_EARLIER, value: seen.earlierOccurrences },
				// SHIELD: correlated context the investigation read.
				...(seen.changes !== undefined ? [{ label: m.ANALYST_EVIDENCE_CHANGES, value: seen.changes }] : []),
				...(seen.behaviorFindings !== undefined ? [{ label: m.ANALYST_EVIDENCE_BEHAVIOR, value: seen.behaviorFindings }] : []),
				...(seen.errorIssues !== undefined ? [{ label: m.ANALYST_EVIDENCE_ERROR_ISSUES, value: seen.errorIssues }] : []),
				// SHIELD: incident memory.
				...(similar.length ? [{ label: m.ANALYST_EVIDENCE_SIMILAR, value: similar.length }] : []),
			],
			timeRange: { start: new Date(alert.firedAt.getTime() - 24 * 3_600_000).toISOString(), end: alert.lastSeenAt.toISOString() },
			subjects: aliases,
		};
		const finding = await upsertFinding({
			organisationId: alert.organisationId,
			databaseConfigId,
			kind: "investigation",
			title,
			summary: cleanSummary(result.text),
			severity: isAlertSeverity(alert.severity) ? alert.severity : "warning",
			confidence: parseConfidence(result.text),
			evidence,
			subjects: result.subjects,
			sourceType: "alert",
			sourceId: alert.id,
			alertEventId: alert.id,
			ruleId: alert.ruleId,
			dedupeKey: `investigation:${alert.id}`,
			runId: result.runId,
			provider: result.provider,
			model: result.model,
		});
		await prisma.analystInvestigation.update({
			where: { id: inv.id },
			data: { status: "done", reason: null, findingId: finding.id, lockedUntil: null, finishedAt: now },
		});
		await prisma.alertEvent.updateMany({ where: { id: alert.id, organisationId: alert.organisationId }, data: { analystFindingId: finding.id } });
		await prisma.analystRun.updateMany({ where: { id: result.runId, organisationId: alert.organisationId }, data: { findingId: finding.id } });
		// The follow-up is a courtesy: the finding is already in the app if it cannot be queued.
		await queueInvestigationReady(alert, now).catch((err: unknown) => {
			consoleLog(`AI analyst follow-up not queued: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		});
		return "done";
	} catch (err) {
		consoleLog(`AI analyst investigation failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		await finish(inv.id, "failed", "error", now).catch(() => undefined);
		return "failed";
	}
}

export async function processInvestigations({ now = new Date(), limit = 3 }: { now?: Date; limit?: number } = {}): Promise<WorkerSummary> {
	const summary: WorkerSummary = { claimed: 0, done: 0, skipped: 0, deferred: 0, failed: 0, expired: 0 };
	const expired = await prisma.analystInvestigation.updateMany({
		where: { status: "pending", queuedAt: { lt: new Date(now.getTime() - EXPIRE_MS) } },
		data: { status: "skipped", reason: "expired", lockedUntil: null, finishedAt: now },
	});
	summary.expired = expired.count;

	const unleased = { OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] };
	// A run left "running" past its lease (a worker that died) is picked up again.
	const due = await prisma.analystInvestigation.findMany({
		where: { OR: [{ status: "pending", ...unleased }, { status: "running", lockedUntil: { lt: now } }] },
		orderBy: { queuedAt: "asc" },
		take: limit * 4,
	});
	// SHIELD: product modules — the analyst is Security's; another organisation's investigations wait.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("security");
	for (const inv of due) {
		if (summary.claimed >= limit) break;
		if (!(await gate.allows(inv.organisationId))) continue;
		if (inv.status === "running" && inv.attempts >= MAX_ATTEMPTS) {
			// It has died mid-run before: stop trying.
			const { count } = await prisma.analystInvestigation.updateMany({
				where: { id: inv.id, status: "running", lockedUntil: { lt: now } },
				data: { status: "failed", reason: "error", lockedUntil: null, finishedAt: now },
			});
			summary.failed += count;
			continue;
		}
		const { count } = await prisma.analystInvestigation.updateMany({
			where: { id: inv.id, status: inv.status, ...(inv.status === "pending" ? unleased : { lockedUntil: { lt: now } }) },
			data: { status: "running", lockedUntil: new Date(now.getTime() + LEASE_MS), attempts: { increment: 1 }, startedAt: now },
		});
		if (!count) continue;
		summary.claimed += 1;
		summary[await investigate({ ...inv, status: "running", attempts: inv.attempts + 1 }, now)] += 1;
	}
	return summary;
}
