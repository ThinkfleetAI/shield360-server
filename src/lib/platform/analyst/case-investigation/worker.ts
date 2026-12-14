import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { getCase } from "@/lib/platform/cases/records";
import { consoleLog } from "@/utils/log";
import { upsertFinding } from "../findings";
import { cleanSummary, parseConfidence } from "../investigation/prompt";
import type { Pseudonymiser } from "../privacy";
import { runAnalystTask } from "../service";
import type { EvidenceRef } from "../types";
import { CASE_INVESTIGATION_SYSTEM_PROMPT, CASE_INVESTIGATION_WRAP_UP, caseInvestigationBrief, caseReferenceTime, caseText } from "./prompt";
import { analystSeverityOfCase } from "./queue";
import { appOfCase, caseInvestigationTools, type CaseToolContext } from "./tools";

// SHIELD: AI investigator — the job, run beside the alert investigations by
// the analyst cron, with the same lease, retry and expiry rules.
//
// The finding carries no key for anyone pseudonymised (`subjects` keeps only
// names that were sent plainly because the organization turned aliases off, so
// they can be masked for viewers). An alias of a run could otherwise be turned
// back into a name wherever findings are read, around the audited reveal that
// guards who a case is about. The only change to the case is a timeline entry.

const LEASE_MS = 5 * 60_000;
const RETRY_DELAY_MS = 10 * 60_000;
const EXPIRE_MS = 24 * 3_600_000;
const MAX_ATTEMPTS = 2;
const RETRYABLE = new Set(["timeout", "rate_limited", "provider_error"]);

export type CaseWorkerSummary = { claimed: number; done: number; skipped: number; deferred: number; failed: number; expired: number };

type Investigation = NonNullable<Awaited<ReturnType<typeof prisma.analystCaseInvestigation.findFirst>>>;
type Outcome = "done" | "skipped" | "deferred" | "failed";

const finish = (id: string, status: "skipped" | "failed", reason: string, now: Date) =>
	prisma.analystCaseInvestigation.update({ where: { id }, data: { status, reason, lockedUntil: null, finishedAt: now } });

export async function investigateCase(inv: Investigation, now: Date): Promise<Outcome> {
	const m = getMessage();
	try {
		const detail = await getCase(inv.databaseConfigId, inv.caseId, now);
		if (!detail) {
			await finish(inv.id, "skipped", "error", now);
			return "skipped";
		}
		const config = await prisma.databaseConfig.findFirst({ where: { id: inv.databaseConfigId }, select: { projectId: true } });
		const { mayStoreContent } = await import("@/lib/platform/retention/apply");
		const contentAllowed = await mayStoreContent(inv.databaseConfigId, "free_text").catch(() => false);
		const app = await appOfCase(inv.databaseConfigId, detail).catch(() => null);

		const ctx: CaseToolContext = {
			organisationId: inv.organisationId,
			projectId: config?.projectId ?? null,
			databaseConfigId: inv.databaseConfigId,
			contentAllowed,
			detail,
			candidates: new Map(),
			suggestions: new Map(),
			seen: { relatedAlerts: 0, earlierOccurrences: 0 },
		};
		let pseudonymiser: Pseudonymiser | null = null;
		const result = await runAnalystTask({
			organisationId: inv.organisationId,
			databaseConfigId: inv.databaseConfigId,
			feature: "analyst.investigation",
			subject: { type: "case", id: detail.id },
			now: () => now,
			prepare: async ({ pseudonymiser: p }) => {
				pseudonymiser = p;
				return {
					system: CASE_INVESTIGATION_SYSTEM_PROMPT,
					brief: caseInvestigationBrief(detail, inv.question, p, now),
					wrapUp: CASE_INVESTIGATION_WRAP_UP,
					tools: caseInvestigationTools(ctx, app, p),
					inputSummary: { severity: detail.severity, source: detail.source, trigger: inv.trigger, evidence: detail.evidence.length, asked: !!inv.question },
				};
			},
		});

		if (result.status === "refused") {
			if (result.reason === "hourly_cap") {
				await prisma.analystCaseInvestigation.update({ where: { id: inv.id }, data: { status: "pending", lockedUntil: null, attempts: Math.max(0, inv.attempts - 1) } });
				return "deferred";
			}
			await finish(inv.id, "skipped", result.reason, now);
			return "skipped";
		}
		if (result.status === "failed") {
			const reason = result.errorCode === "timeout" ? "timeout" : "error";
			if (RETRYABLE.has(result.errorCode) && inv.attempts < MAX_ATTEMPTS) {
				await prisma.analystCaseInvestigation.update({ where: { id: inv.id }, data: { status: "pending", reason, lockedUntil: new Date(now.getTime() + RETRY_DELAY_MS) } });
				return "deferred";
			}
			await finish(inv.id, "failed", reason, now);
			return "failed";
		}

		const p = pseudonymiser as Pseudonymiser | null;
		const evidence: EvidenceRef = {
			links: [{ label: m.CASE_AI_EVIDENCE_CASE, href: `/cases?case=${encodeURIComponent(detail.id)}` }],
			counts: [
				{ label: m.CASE_AI_EVIDENCE_LINKED, value: detail.evidence.length },
				...(ctx.seen.pastCases !== undefined ? [{ label: m.CASE_AI_EVIDENCE_PAST, value: ctx.seen.pastCases }] : []),
				...(ctx.seen.related !== undefined ? [{ label: m.CASE_AI_EVIDENCE_RELATED, value: ctx.seen.related }] : []),
				{ label: m.ANALYST_EVIDENCE_RELATED, value: ctx.seen.relatedAlerts },
			],
			timeRange: { start: new Date(caseReferenceTime(detail).getTime() - 24 * 3_600_000).toISOString(), end: now.toISOString() },
			subjects: [],
		};
		const finding = await upsertFinding({
			organisationId: inv.organisationId,
			databaseConfigId: inv.databaseConfigId,
			kind: "investigation",
			title: m.CASE_AI_FINDING_TITLE(p ? caseText(detail.title, p, 200) : detail.title),
			summary: cleanSummary(result.text),
			severity: analystSeverityOfCase(detail.severity),
			confidence: parseConfidence(result.text),
			evidence,
			subjects: result.subjects.filter((s) => s.alias === s.key),
			sourceType: "case",
			sourceId: detail.id,
			dedupeKey: `case-investigation:${detail.id}`,
			runId: result.runId,
			provider: result.provider,
			model: result.model,
		});
		await prisma.analystCaseInvestigation.update({
			where: { id: inv.id },
			data: { status: "done", reason: null, findingId: finding.id, suggestions: Array.from(ctx.suggestions.values()) as object[], lockedUntil: null, finishedAt: now },
		});
		await prisma.analystRun.updateMany({ where: { id: result.runId, organisationId: inv.organisationId }, data: { findingId: finding.id } });
		await prisma.securityCaseEvent.create({
			data: { caseId: detail.id, databaseConfigId: inv.databaseConfigId, action: "ai_investigation", fromStatus: detail.status, toStatus: detail.status, changed: [], actorUserId: null },
		});
		return "done";
	} catch (err) {
		consoleLog(`AI investigator failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		await finish(inv.id, "failed", "error", now).catch(() => undefined);
		return "failed";
	}
}

export async function processCaseInvestigations({ now = new Date(), limit = 2 }: { now?: Date; limit?: number } = {}): Promise<CaseWorkerSummary> {
	const summary: CaseWorkerSummary = { claimed: 0, done: 0, skipped: 0, deferred: 0, failed: 0, expired: 0 };
	const expired = await prisma.analystCaseInvestigation.updateMany({
		where: { status: "pending", queuedAt: { lt: new Date(now.getTime() - EXPIRE_MS) } },
		data: { status: "skipped", reason: "expired", lockedUntil: null, finishedAt: now },
	});
	summary.expired = expired.count;

	const unleased = { OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] };
	const due = await prisma.analystCaseInvestigation.findMany({
		where: { OR: [{ status: "pending", ...unleased }, { status: "running", lockedUntil: { lt: now } }] },
		orderBy: { queuedAt: "asc" },
		take: limit * 4,
	});
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("security");
	for (const inv of due) {
		if (summary.claimed >= limit) break;
		if (!(await gate.allows(inv.organisationId))) continue;
		if (inv.status === "running" && inv.attempts >= MAX_ATTEMPTS) {
			const { count } = await prisma.analystCaseInvestigation.updateMany({
				where: { id: inv.id, status: "running", lockedUntil: { lt: now } },
				data: { status: "failed", reason: "error", lockedUntil: null, finishedAt: now },
			});
			summary.failed += count;
			continue;
		}
		const { count } = await prisma.analystCaseInvestigation.updateMany({
			where: { id: inv.id, status: inv.status, ...(inv.status === "pending" ? unleased : { lockedUntil: { lt: now } }) },
			data: { status: "running", lockedUntil: new Date(now.getTime() + LEASE_MS), attempts: { increment: 1 }, startedAt: now },
		});
		if (!count) continue;
		summary.claimed += 1;
		summary[await investigateCase({ ...inv, status: "running", attempts: inv.attempts + 1 }, now)] += 1;
	}
	return summary;
}
