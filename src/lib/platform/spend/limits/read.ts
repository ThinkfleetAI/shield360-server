import prisma from "@/lib/prisma";
import type { BudgetCaller } from "@/lib/budgets/scope";
import { spendTypeLabel } from "@/lib/platform/connectors/spend/descriptors";
import { limitPercent, type VendorLimitChangeView, type VendorLimitView, type VendorLimitsList } from "./shared";

// SHIELD: the spend limits mirrored for the caller's project and environment,
// and the changes noticed in the last 90 days. Every query names the caller's
// organisation, project and database config.

export const CHANGE_DAYS = 90;
const MAX_LIMITS = 5000;
const MAX_CHANGES = 500;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

export async function listVendorLimits(caller: BudgetCaller, now = new Date()): Promise<VendorLimitsList> {
	const where = { organisationId: caller.organisationId, projectId: caller.projectId, databaseConfigId: caller.databaseConfigId };
	const since = new Date(now.getTime() - CHANGE_DAYS * 86_400_000);
	const [rows, changes] = await Promise.all([
		prisma.vendorSpendLimit.findMany({
			where: { ...where, removedAt: null },
			orderBy: [{ source: "asc" }, { subject: "asc" }],
			take: MAX_LIMITS,
		}),
		prisma.vendorSpendLimitChange.findMany({
			where: { ...where, detectedAt: { gte: since } },
			orderBy: [{ detectedAt: "desc" }],
			take: MAX_CHANGES,
			include: { limit: { select: { source: true, scopeType: true, subject: true, subjectName: true, currency: true } } },
		}),
	]);

	const latest = new Map<string, (typeof changes)[number]>();
	for (const c of changes) if (!latest.has(c.limitId)) latest.set(c.limitId, c);

	const limits: VendorLimitView[] = rows.map((r) => {
		const last = latest.get(r.id);
		return {
			id: r.id,
			connectorId: r.connectorId,
			source: r.source,
			vendor: spendTypeLabel(r.source),
			scopeType: r.scopeType,
			subject: r.subject,
			subjectName: r.subjectName,
			amount: r.amount,
			currency: r.currency,
			period: r.period,
			origin: r.origin,
			originDetail: r.originDetail,
			spent: r.spent,
			percent: limitPercent(r.amount, r.spent),
			resetsAt: iso(r.resetsAt),
			firstSeenAt: r.firstSeenAt.toISOString(),
			changedAt: r.changedAt.toISOString(),
			syncedAt: r.syncedAt.toISOString(),
			lastChange: last ? { kind: last.kind, amountBefore: last.amountBefore, amountAfter: last.amountAfter, detectedAt: last.detectedAt.toISOString() } : null,
		};
	});

	const changeViews: VendorLimitChangeView[] = changes.map((c) => ({
		id: c.id,
		limitId: c.limitId,
		vendor: spendTypeLabel(c.limit.source),
		scopeType: c.limit.scopeType,
		subject: c.limit.subject,
		subjectName: c.limit.subjectName,
		currency: c.limit.currency,
		kind: c.kind === "added" || c.kind === "removed" ? c.kind : "changed",
		amountBefore: c.amountBefore,
		amountAfter: c.amountAfter,
		originBefore: c.originBefore,
		originAfter: c.originAfter,
		previousSyncAt: iso(c.previousSyncAt),
		detectedAt: c.detectedAt.toISOString(),
	}));

	return { limits, changes: changeViews, changeDays: CHANGE_DAYS };
}
