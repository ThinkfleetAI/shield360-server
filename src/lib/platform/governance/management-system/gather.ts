// SHIELD: management reviews — reading what the input pack is built from.
//
// Each source is the one the screens and the evidence package already use:
// the daily control history, the findings with their steps, the internal
// audits, the risk register and the audit log's risk.update records, the AI
// inventory, and the Statement of Applicability with the audit log's
// controls.soa.update records. Nothing works out a status of its own.
// A source that fails is named in the pack and the others still count; the
// heavy readers are loaded only when a pack is generated.

import prisma from "@/lib/prisma";
import { CONTROL_HISTORY_RETENTION_DAYS } from "@/lib/platform/governance/controls/history-model";
import { POLICY_PACKS } from "@/lib/platform/governance/policy-packs";
import type { FindingWithEvents } from "@/lib/platform/governance/findings/period";
import type { GovernancePolicyFramework } from "@/types/governance-report";
import { consoleLog } from "@/utils/log";
import { buildInputPack, type InputPack, type InputPackSection, type InputPackSources } from "./input-pack";
import { organisationOfTenant } from "./members";
import { addDays, dayKey, dayOf, isActionCategory, isActionStatus, isAuditStatus, isConclusion, startOfUtcDay, type Conclusion } from "./types";

const DAY_MS = 86_400_000;
/** Rows of the audit log read for one pack at most. */
const MAX_AUDIT_EVENTS = 20_000;

type AuditEventRow = { action: string; targetId: string | null; metadata: unknown; createdAt: Date };

export type GatherDeps = {
	history: (tenantId: string, frameworks: string[], from: string, to: string) => Promise<NonNullable<InputPackSources["history"]>>;
	findings: (tenantId: string, until: Date, now: Date) => Promise<FindingWithEvents[]>;
	audits: (tenantId: string) => Promise<NonNullable<InputPackSources["audits"]>>;
	risksAdded: (tenantId: string, start: Date, end: Date) => Promise<string[]>;
	auditEvents: (tenantId: string, actions: string[], start: Date, end: Date) => Promise<AuditEventRow[]>;
	inventory: (tenantId: string, now: Date) => Promise<NonNullable<InputPackSources["inventory"]>>;
	soaEntries: (tenantId: string) => Promise<NonNullable<InputPackSources["soa"]>["entries"]>;
	previousReview: (tenantId: string, meetingDate: Date, excludeId: string | null) => Promise<InputPackSources["previousReview"]>;
};

export const liveGatherDeps: GatherDeps = {
	history: async (tenantId, frameworks, from, to) => {
		const { readControlHistory } = await import("@/lib/platform/governance/controls/history");
		const reports = await readControlHistory(tenantId, frameworks, from, to);
		return reports.map((r) => ({ framework: r.framework, controls: r.controls.map((c) => ({ controlId: c.controlId, summary: c.summary })) }));
	},
	findings: async (tenantId, until, now) => {
		const { findingsWithEvents } = await import("@/lib/platform/governance/findings/records");
		return findingsWithEvents(tenantId, until, 10_000, now);
	},
	audits: async (tenantId) => {
		const rows = await prisma.internalAudit.findMany({
			where: { databaseConfigId: tenantId },
			select: { id: true, framework: true, plannedDate: true, status: true, reportedAt: true, conclusions: { select: { conclusion: true } } },
			orderBy: { plannedDate: "asc" },
			take: 2000,
		});
		return rows.map((r) => ({
			id: r.id,
			framework: r.framework,
			plannedDate: dayKey(r.plannedDate),
			status: isAuditStatus(r.status) ? r.status : "planned",
			reportedAt: r.reportedAt ? r.reportedAt.toISOString() : null,
			conclusions: r.conclusions.filter((c) => isConclusion(c.conclusion)).map((c) => ({ conclusion: c.conclusion as Conclusion })),
		}));
	},
	risksAdded: async (tenantId, start, end) => {
		const rows = await prisma.aiRisk.findMany({ where: { databaseConfigId: tenantId, createdAt: { gte: start, lt: end } }, select: { id: true }, take: 10_000 });
		return rows.map((r) => r.id);
	},
	auditEvents: async (tenantId, actions, start, end) => {
		const organisationId = await organisationOfTenant(tenantId);
		if (!organisationId) return [];
		const { environmentFilter } = await import("@/lib/platform/compliance/audit-log");
		return prisma.auditEvent.findMany({
			where: { organisationId, action: { in: actions }, outcome: "success", createdAt: { gte: start, lt: end }, ...environmentFilter(tenantId) },
			select: { action: true, targetId: true, metadata: true, createdAt: true },
			orderBy: { createdAt: "asc" },
			take: MAX_AUDIT_EVENTS,
		});
	},
	inventory: async (tenantId, now) => {
		const { getInventory } = await import("@/lib/platform/governance/inventory");
		const report = await getInventory(tenantId, now);
		return {
			assets: report.assets.map((a) => ({ status: a.status, firstSeen: a.firstSeen, record: a.record ? { decidedAt: a.record.decidedAt, detectedAt: a.record.detectedAt } : null })),
			unowned: report.summary.unowned,
			lapsedDecisions: report.summary.decisionsExpired,
		};
	},
	soaEntries: async (tenantId) => {
		const [{ listSoa }, { attestablePacks }] = await Promise.all([import("@/lib/platform/governance/controls/soa"), import("@/lib/platform/governance/controls/soa-input")]);
		const out: { framework: string; controlId: string; reviewDueAt: string | null }[] = [];
		for (const pack of attestablePacks(POLICY_PACKS)) {
			const entries = await listSoa(tenantId, pack.framework as GovernancePolicyFramework);
			for (const e of entries) if (e.applicability !== "not_applicable") out.push({ framework: e.framework, controlId: e.controlId, reviewDueAt: e.reviewDueAt });
		}
		return out;
	},
	previousReview: async (tenantId, meetingDate, excludeId) => {
		const row = await prisma.managementReview.findFirst({
			where: { databaseConfigId: tenantId, meetingDate: { lt: meetingDate }, status: { in: ["held", "signed_off"] }, ...(excludeId ? { NOT: { id: excludeId } } : {}) },
			select: { id: true, meetingDate: true, status: true, actions: { select: { id: true, category: true, status: true, dueDate: true, findingId: true }, orderBy: { createdAt: "asc" } } },
			orderBy: { meetingDate: "desc" },
		});
		if (!row) return null;
		return {
			id: row.id,
			meetingDate: dayKey(row.meetingDate),
			status: row.status,
			actions: row.actions.map((a) => ({
				id: a.id,
				category: isActionCategory(a.category) ? a.category : "other",
				status: isActionStatus(a.status) ? a.status : "open",
				dueDate: dayKey(a.dueDate),
				findingId: a.findingId,
			})),
		};
	},
};

/** The days of history a period can be read for: those that have ended and are still kept. */
export function historyRangeFor(from: string, to: string, now: Date): { from: string; to: string } | null {
	const start = dayOf(from);
	const end = dayOf(to);
	if (!start || !end) return null;
	const yesterday = addDays(startOfUtcDay(now), -1);
	const oldest = addDays(startOfUtcDay(now), -(CONTROL_HISTORY_RETENTION_DAYS - 1));
	const a = start < oldest ? oldest : start;
	const b = end > yesterday ? yesterday : end;
	return a > b ? null : { from: dayKey(a), to: dayKey(b) };
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {});

/** Reads every source for a review's period and builds its input pack. */
export async function generateInputPack(
	tenantId: string,
	review: { id: string | null; periodFrom: string; periodTo: string; meetingDate: string },
	now = new Date(),
	deps: GatherDeps = liveGatherDeps
): Promise<InputPack> {
	const { periodFrom: from, periodTo: to } = review;
	const start = new Date(`${from}T00:00:00.000Z`);
	const end = new Date(Date.parse(`${to}T00:00:00.000Z`) + DAY_MS);
	const range = historyRangeFor(from, to, now);
	const failed: InputPackSection[] = [];
	const attempt = async <T>(section: InputPackSection, work: () => Promise<T>): Promise<T | null> => {
		try {
			return await work();
		} catch (err) {
			failed.push(section);
			consoleLog(`Management review input (${section}) could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
			return null;
		}
	};
	const [previousReview, history, findings, audits, risks, inventory, soa] = await Promise.all([
		attempt("previousReview", () => deps.previousReview(tenantId, new Date(`${review.meetingDate}T00:00:00.000Z`), review.id)),
		attempt("controls", async () => (range ? deps.history(tenantId, POLICY_PACKS.map((p) => p.framework), range.from, range.to) : [])),
		attempt("findings", () => deps.findings(tenantId, end, now)),
		attempt("audits", () => deps.audits(tenantId)),
		attempt("risks", async () => {
			const [addedIds, events] = await Promise.all([deps.risksAdded(tenantId, start, end), deps.auditEvents(tenantId, ["risk.update"], start, end)]);
			return { addedIds, updates: events.filter((e) => e.targetId).map((e) => ({ riskId: e.targetId!, metadata: record(e.metadata) })) };
		}),
		attempt("inventory", () => deps.inventory(tenantId, now)),
		attempt("soa", async () => {
			const [events, entries] = await Promise.all([deps.auditEvents(tenantId, ["controls.soa.update"], start, end), deps.soaEntries(tenantId)]);
			const changes = events.flatMap((e) => {
				const md = record(e.metadata);
				const framework = typeof md.framework === "string" ? md.framework : "";
				const controlId = typeof md.controlId === "string" ? md.controlId : "";
				const before = typeof md.previousApplicability === "string" ? md.previousApplicability : "";
				const after = typeof md.applicability === "string" ? md.applicability : "";
				return framework && controlId && before && after ? [{ framework, controlId, from: before, to: after, at: e.createdAt.toISOString() }] : [];
			});
			return { changes, entries };
		}),
	]);
	return buildInputPack({ period: { from, to }, historyRange: range, history, previousReview: previousReview ?? null, findings, audits, risks, inventory, soa, failed }, now);
}
