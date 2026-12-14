import { createHash } from "crypto";
import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { emitAlertEvent, type AlertEventInput } from "@/lib/alerts/emit";
import { recordAuditEvent } from "@/lib/audit/route";
import { consoleLog } from "@/utils/log";
import type { LimitRow } from "@/lib/platform/spend/types";
import { spendTypeLabel } from "@/lib/platform/connectors/spend/descriptors";
import { crossedThresholds, diffLimits, limitKey, limitPeriodKey, sameAmount, type LimitChange, type StoredLimit } from "./diff";

// Spend limits as a connector last read them, kept per tenant (database
// config), and every change a sync noticed.
//
// The vendor is the authority on a limit: Shield360 never edits one here,
// only mirrors it. Each change is written as a change row and an audit
// record, and a sync that found changes raises one alert for them. A limit's
// spend reaching 80% or 100% raises one alert per threshold per period.
// Alerts never name the person (lib/alerts/emit.ts: no personal data).

export type LimitTenant = { organisationId: string; projectId: string; databaseConfigId: string };
export type LimitConnector = { id: string; type: string };

export type LimitWriteOutcome = { limits: number; changes: LimitChange[]; alerts: number };

type Deps = { emit?: (input: AlertEventInput) => Promise<void>; audit?: typeof recordAuditEvent };

const MAX_TEXT = 256;
const clip = (value: string) => value.slice(0, MAX_TEXT);
const money = (amount: number | null, currency: string) =>
	amount === null ? getMessage().VENDOR_LIMITS_UNLIMITED : amount.toLocaleString("en-US", { style: "currency", currency: currency || "USD", maximumFractionDigits: 2 });

type StoredRow = StoredLimit & { spent: number | null; alertState: unknown; currency: string };

const alertedIn = (state: unknown, periodKey: string): number[] => {
	const value = state && typeof state === "object" ? (state as Record<string, unknown>)[periodKey] : undefined;
	return Array.isArray(value) ? value.filter((t): t is number => typeof t === "number") : [];
};

/**
 * Mirror what the vendor reports now: add, update and mark removed, record
 * the changes, then raise their alerts. Runs per tenant the connector writes to.
 */
export async function writeLimits(
	tenant: LimitTenant,
	connector: LimitConnector,
	fresh: LimitRow[],
	syncedAt: Date,
	deps: Deps = {}
): Promise<LimitWriteOutcome> {
	const emit = deps.emit ?? emitAlertEvent;
	const audit = deps.audit ?? recordAuditEvent;
	const where = { ...tenant, connectorId: connector.id };
	const stored = (await prisma.vendorSpendLimit.findMany({
		where,
		select: { id: true, scopeType: true, scopeId: true, period: true, amount: true, origin: true, removedAt: true, spent: true, alertState: true, currency: true, syncedAt: true },
	})) as (StoredRow & { syncedAt: Date })[];
	const previousSyncAt = stored.reduce<Date | null>((latest, s) => (!latest || s.syncedAt > latest ? s.syncedAt : latest), null);
	const changes = diffLimits(stored, fresh, stored.length === 0);
	const changeOf = new Map(changes.map((c) => [c.key, c]));
	const byKey = new Map(stored.map((s) => [limitKey(s), s]));
	const unique = Array.from(new Map(fresh.map((f) => [limitKey(f), f])).values());

	type Crossing = { row: LimitRow; thresholds: number[]; periodKey: string };
	const crossings: Crossing[] = [];
	const ops: Prisma.PrismaPromise<unknown>[] = [];

	for (const row of unique) {
		const old = byKey.get(limitKey(row));
		const change = changeOf.get(limitKey(row));
		const periodKey = limitPeriodKey(row.period, syncedAt, row.resetsAt);
		// A new amount starts the period's alerts afresh: 80% of $750 is not 80% of $500.
		const kept = old && sameAmount(old.amount, row.amount) && !old.removedAt ? alertedIn(old.alertState, periodKey) : [];
		const crossed = crossedThresholds(row.amount, row.spent, kept);
		if (crossed.length) crossings.push({ row, thresholds: crossed, periodKey });
		const data = {
			source: connector.type,
			subject: clip(row.subject),
			subjectName: row.subjectName ? clip(row.subjectName) : null,
			amount: row.amount,
			currency: row.currency || "USD",
			origin: clip(row.origin),
			originDetail: row.originDetail ? clip(row.originDetail) : null,
			spent: row.spent,
			spentAt: row.spent === null ? null : syncedAt,
			resetsAt: row.resetsAt ? new Date(row.resetsAt) : null,
			syncedAt,
			removedAt: null,
			alertState: { [periodKey]: [...kept, ...crossed].sort((a, b) => a - b) } as Prisma.InputJsonValue,
			...(change ? { changedAt: syncedAt } : {}),
		};
		ops.push(
			old
				? prisma.vendorSpendLimit.update({ where: { id: old.id }, data })
				: prisma.vendorSpendLimit.create({
						data: { ...where, ...data, scopeType: row.scopeType, scopeId: clip(row.scopeId), period: row.period, firstSeenAt: syncedAt, changedAt: syncedAt },
					})
		);
	}
	for (const change of changes) {
		if (change.kind === "removed" && change.storedId) {
			ops.push(prisma.vendorSpendLimit.update({ where: { id: change.storedId }, data: { removedAt: syncedAt, syncedAt } }));
		}
	}
	await prisma.$transaction(ops);

	// The change rows need each limit's id, which a create only now has.
	if (changes.length) {
		const ids = new Map(
			(await prisma.vendorSpendLimit.findMany({ where, select: { id: true, scopeType: true, scopeId: true, period: true } })).map((r) => [limitKey(r), r.id])
		);
		const rows = changes
			.map((c) => ({ c, limitId: c.storedId ?? ids.get(c.key) }))
			.filter((x): x is { c: LimitChange; limitId: string } => !!x.limitId);
		await prisma.vendorSpendLimitChange.createMany({
			data: rows.map(({ c, limitId }) => ({
				...where,
				limitId,
				kind: c.kind,
				amountBefore: c.amountBefore,
				amountAfter: c.amountAfter,
				originBefore: c.originBefore,
				originAfter: c.originAfter,
				previousSyncAt,
				detectedAt: syncedAt,
			})),
		});
		for (const { c, limitId } of rows) {
			await audit({
				action: `vendor_spend_limit.${c.kind}`,
				category: "change",
				targetType: "vendor_spend_limit",
				targetId: limitId,
				metadata: {
					tenantId: tenant.databaseConfigId,
					connectorId: connector.id,
					source: connector.type,
					amountBefore: c.amountBefore,
					amountAfter: c.amountAfter,
					originBefore: c.originBefore,
					originAfter: c.originAfter,
					previousSyncAt: previousSyncAt?.toISOString() ?? null,
					outcome: "success",
				},
			}).catch((err) => consoleLog(`Vendor limit change not audited: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`));
		}
	}

	const alerts = [...changeAlerts(tenant, connector, changes, syncedAt), ...crossings.map((c) => thresholdAlert(tenant, connector, c.row, c.thresholds, c.periodKey))];
	for (const alert of alerts) await emit(alert);
	return { limits: unique.length, changes, alerts: alerts.length };
}

/** One alert for the changes one sync found: how many, never whose. */
function changeAlerts(tenant: LimitTenant, connector: LimitConnector, changes: LimitChange[], at: Date): AlertEventInput[] {
	if (!changes.length) return [];
	const m = getMessage();
	const vendor = spendTypeLabel(connector.type);
	const count = (kind: LimitChange["kind"]) => changes.filter((c) => c.kind === kind).length;
	const raised = changes.filter((c) => c.kind === "changed" && c.amountBefore !== null && (c.amountAfter === null || c.amountAfter > c.amountBefore)).length;
	return [
		{
			...tenant,
			kind: "vendor_limit.changed",
			severity: "info",
			title: m.VENDOR_LIMITS_ALERT_CHANGED_TITLE(changes.length, vendor),
			body: m.VENDOR_LIMITS_ALERT_CHANGED_BODY(count("changed"), raised, count("added"), count("removed")),
			link: "/costs?tab=budgets",
			dedupeKey: `vendor_limit:changed:${connector.id}:${tenant.databaseConfigId}:${at.toISOString()}`,
			occurredAt: at,
			attributes: { vendor, changed: count("changed"), raised, added: count("added"), removed: count("removed") },
		},
	];
}

function thresholdAlert(tenant: LimitTenant, connector: LimitConnector, row: LimitRow, thresholds: number[], periodKey: string): AlertEventInput {
	const m = getMessage();
	const vendor = spendTypeLabel(connector.type);
	const top = Math.max(...thresholds);
	const percent = row.amount ? Math.round(((row.spent ?? 0) / row.amount) * 100) : 0;
	const who = row.scopeType === "user" ? m.VENDOR_LIMITS_ALERT_PERSON : m.VENDOR_LIMITS_SCOPE_LABELS[row.scopeType] || row.scopeType;
	return {
		...tenant,
		kind: top >= 100 ? "vendor_limit.reached" : "vendor_limit.threshold",
		severity: top >= 100 ? "warning" : "info",
		title: top >= 100 ? m.VENDOR_LIMITS_ALERT_REACHED_TITLE(who, vendor) : m.VENDOR_LIMITS_ALERT_THRESHOLD_TITLE(who, vendor, percent),
		body: m.VENDOR_LIMITS_ALERT_THRESHOLD_BODY(money(row.spent, row.currency), money(row.amount, row.currency), percent),
		link: "/costs?tab=budgets",
		// Keyed by a hash of the limit, never the person's id (some vendors use the
		// email): the same limit and period alert once.
		dedupeKey: `vendor_limit:${connector.id}:${tenant.databaseConfigId}:${createHash("sha256").update(`${row.scopeType}:${row.scopeId}`).digest("hex").slice(0, 16)}:${periodKey}:${top}`,
		attributes: { vendor, percent, threshold: top },
	};
}

/** Removes a connector's limits and their history from every tenant. */
export async function deleteLimits(connectorId: string) {
	await prisma.vendorSpendLimit.deleteMany({ where: { connectorId } });
}
