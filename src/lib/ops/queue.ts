import getMessage from "@/constants/messages";
import { dueAtFor, dueState, isManagedTier, targetFor, type DueState, type ManagedTier } from "@/lib/managed/tiers";

// SHIELD: operator console — the cross-customer queue.
//
// Built from what each customer's relay sent, never from a customer's own
// database: open alerts, incidents, the provider's findings and actions the
// customer has not yet decided, one row each per customer (OpsItem). The SLA
// clock is the customer's grant's response target for that severity (its
// tier and overrides, in its time zone for business hours), from when the
// item opened; a finding keeps the due time the customer's install set and
// stops once the provider responded; an action is due when it lapses.
//
// Each batch replaces a section's open items: what is no longer listed is
// closed. Only rows that changed are written.

const db = async () => (await import("@/lib/prisma")).default;

export const QUEUE_KINDS = ["alert", "incident", "finding", "action"] as const;
export type QueueKind = (typeof QUEUE_KINDS)[number];
export const QUEUE_SEVERITIES = ["critical", "high", "medium", "low", "info"] as const;
const RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };

export type ItemDraft = {
	kind: QueueKind;
	ref: string;
	severity: string;
	status: "open" | "closed";
	detail: string | null;
	title: string | null;
	environmentId: string | null;
	openedAt: Date;
	dueAt: Date | null;
};

type Grant = { tier?: unknown; timezone?: unknown; responseTargets?: unknown } | undefined;
type Row = Record<string, unknown>;

const str = (v: unknown) => (typeof v === "string" && v ? v : null);
const when = (v: unknown) => {
	const ms = typeof v === "string" ? Date.parse(v) : NaN;
	return Number.isFinite(ms) ? new Date(ms) : null;
};

/** An alert's info | warning | critical, or a case's own, as a queue severity. */
export function queueSeverity(value: unknown): string {
	if (value === "warning") return "medium";
	return typeof value === "string" && value in RANK ? value : "info";
}

function slaDue(grant: Grant, severity: string, openedAt: Date): Date | null {
	const tier: ManagedTier | null = isManagedTier(grant?.tier) ? grant!.tier : null;
	if (!tier) return null;
	const target = targetFor(tier, grant?.responseTargets ?? null, severity);
	return dueAtFor(openedAt, target, str(grant?.timezone));
}

/**
 * What the queue should hold for each section the summary carries, open and
 * closed. Sections the batch did not carry are not in the result. Pure.
 */
export function itemsFromSummary(summary: Record<string, unknown>): { kinds: QueueKind[]; items: ItemDraft[] } {
	const grant = summary.grant as Grant;
	const kinds: QueueKind[] = [];
	const items: ItemDraft[] = [];
	const rows = (name: string) => (Array.isArray(summary[name]) ? (summary[name] as Row[]) : null);

	const alerts = rows("alerts");
	if (alerts) {
		kinds.push("alert");
		for (const a of alerts) {
			const ref = str(a.id);
			const openedAt = when(a.firedAt);
			if (!ref || !openedAt) continue;
			const severity = queueSeverity(a.severity);
			const open = a.status === "firing";
			items.push({ kind: "alert", ref, severity, status: open ? "open" : "closed", detail: a.acknowledged ? "acknowledged" : str(a.status), title: str(a.title), environmentId: str(a.environmentId), openedAt, dueAt: open ? slaDue(grant, severity, openedAt) : null });
		}
	}
	const incidents = rows("incidents");
	if (incidents) {
		kinds.push("incident");
		for (const c of incidents) {
			const ref = str(c.id);
			const openedAt = when(c.createdAt);
			if (!ref || !openedAt) continue;
			const severity = queueSeverity(c.severity);
			const open = ["new", "investigating", "escalated"].includes(c.status as string);
			items.push({ kind: "incident", ref, severity, status: open ? "open" : "closed", detail: str(c.status), title: str(c.title), environmentId: str(c.environmentId), openedAt, dueAt: open ? slaDue(grant, severity, openedAt) ?? when(c.slaDueAt) : null });
		}
	}
	const findings = rows("findings");
	if (findings) {
		kinds.push("finding");
		for (const f of findings) {
			const ref = str(f.id);
			const openedAt = when(f.createdAt);
			if (!ref || !openedAt) continue;
			const open = f.status === "open" || f.status === "acknowledged";
			items.push({ kind: "finding", ref, severity: queueSeverity(f.severity), status: open ? "open" : "closed", detail: str(f.status), title: null, environmentId: str(f.environmentId), openedAt, dueAt: open && !f.firstResponseAt ? when(f.dueAt) : null });
		}
	}
	const actions = rows("actions");
	if (actions) {
		kinds.push("action");
		for (const a of actions) {
			const ref = str(a.id);
			const openedAt = when(a.createdAt);
			if (!ref || !openedAt) continue;
			const open = a.status === "pending";
			items.push({ kind: "action", ref, severity: "medium", status: open ? "open" : "closed", detail: str(a.status), title: str(a.kind), environmentId: str(a.environmentId), openedAt, dueAt: open ? when(a.expiresAt) : null });
		}
	}
	return { kinds, items };
}

const same = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);

/** Writes the queue for one customer from one batch: new rows, changed rows, and closes what is no longer listed. */
export async function syncItems(customerId: string, summary: Record<string, unknown>, now = new Date()): Promise<{ created: number; updated: number; closed: number }> {
	const { kinds, items } = itemsFromSummary(summary);
	if (!kinds.length) return { created: 0, updated: 0, closed: 0 };
	const prisma = await db();
	const existing = await prisma.opsItem.findMany({
		where: { customerId, kind: { in: kinds } },
		select: { id: true, kind: true, ref: true, severity: true, status: true, detail: true, title: true, dueAt: true },
	});
	const byKey = new Map(existing.map((e) => [`${e.kind}:${e.ref}`, e]));
	const listed = new Set<string>();
	const fresh: ItemDraft[] = [];
	let updated = 0;
	for (const item of items) {
		const key = `${item.kind}:${item.ref}`;
		listed.add(key);
		const row = byKey.get(key);
		if (!row) {
			if (item.status === "open") fresh.push(item);
			continue;
		}
		if (row.status === item.status && row.severity === item.severity && row.detail === item.detail && row.title === item.title && same(row.dueAt, item.dueAt)) continue;
		await prisma.opsItem.update({
			where: { id: row.id },
			data: { status: item.status, severity: item.severity, detail: item.detail, title: item.title, dueAt: item.dueAt, closedAt: item.status === "closed" ? now : null },
		});
		updated += 1;
	}
	if (fresh.length) {
		await prisma.opsItem.createMany({
			data: fresh.map((i) => ({ customerId, kind: i.kind, ref: i.ref, severity: i.severity, status: i.status, detail: i.detail, title: i.title, environmentId: i.environmentId, openedAt: i.openedAt, dueAt: i.dueAt })),
			skipDuplicates: true,
		});
	}
	const gone = existing.filter((e) => e.status === "open" && !listed.has(`${e.kind}:${e.ref}`)).map((e) => e.id);
	if (gone.length) await prisma.opsItem.updateMany({ where: { customerId, id: { in: gone } }, data: { status: "closed", closedAt: now } });
	return { created: fresh.length, updated, closed: gone.length };
}

export type QueueRow = {
	id: string;
	customerId: string;
	customerName: string;
	tier: string | null;
	kind: string;
	ref: string;
	severity: string;
	status: string;
	detail: string | null;
	title: string;
	environmentId: string | null;
	openedAt: string;
	dueAt: string | null;
	due: DueState;
	assigneeUserId: string | null;
	assigneeName: string | null;
};

export type QueueFilter = { customerId?: string | null; severity?: string | null; kind?: string | null; assignee?: "me" | "none" | null; status?: "open" | "closed" };

/** The working order: overdue first, then soonest due, then most severe, then oldest. Pure. */
export function queueOrder(a: QueueRow, b: QueueRow): number {
	const urgency = (r: QueueRow) => (r.due.kind === "overdue" ? 0 : r.due.kind === "due" ? 1 : 2);
	return (
		urgency(a) - urgency(b) ||
		(a.dueAt ?? "~").localeCompare(b.dueAt ?? "~") ||
		(RANK[a.severity] ?? 9) - (RANK[b.severity] ?? 9) ||
		a.openedAt.localeCompare(b.openedAt)
	);
}

export async function listQueue(filter: QueueFilter, viewerUserId: string, now = new Date()) {
	const m = getMessage();
	const prisma = await db();
	const where = {
		status: filter.status ?? "open",
		...(filter.customerId ? { customerId: filter.customerId } : {}),
		...(filter.severity && filter.severity in RANK ? { severity: filter.severity } : {}),
		...(filter.kind && (QUEUE_KINDS as readonly string[]).includes(filter.kind) ? { kind: filter.kind } : {}),
		...(filter.assignee === "me" ? { assigneeUserId: viewerUserId } : filter.assignee === "none" ? { assigneeUserId: null } : {}),
	};
	const [rows, bySeverity, byKind, byCustomer] = await Promise.all([
		prisma.opsItem.findMany({ where, orderBy: [{ dueAt: { sort: "asc", nulls: "last" } }, { openedAt: "asc" }], take: 500, include: { customer: { select: { name: true, tier: true } } } }),
		prisma.opsItem.groupBy({ by: ["severity"], where: { status: where.status, ...(filter.customerId ? { customerId: filter.customerId } : {}) }, _count: { _all: true } }),
		prisma.opsItem.groupBy({ by: ["kind"], where: { status: where.status, ...(filter.customerId ? { customerId: filter.customerId } : {}) }, _count: { _all: true } }),
		prisma.opsItem.groupBy({ by: ["customerId"], where: { status: where.status }, _count: { _all: true } }),
	]);
	const items: QueueRow[] = rows.map((r) => ({
		id: r.id,
		customerId: r.customerId,
		customerName: r.customer.name,
		tier: r.customer.tier,
		kind: r.kind,
		ref: r.ref,
		severity: r.severity,
		status: r.status,
		detail: r.detail,
		title: r.title || m.OPS_ITEM_UNTITLED(r.kind),
		environmentId: r.environmentId,
		openedAt: r.openedAt.toISOString(),
		dueAt: r.dueAt?.toISOString() ?? null,
		due: dueState({ createdAt: r.openedAt, dueAt: r.dueAt, firstResponseAt: null, closed: r.status !== "open" }, now),
		assigneeUserId: r.assigneeUserId,
		assigneeName: r.assigneeName,
	}));
	items.sort(queueOrder);
	const count = (groups: { _count: { _all: number } }[], key: string) => Object.fromEntries((groups as (Record<string, unknown> & { _count: { _all: number } })[]).map((g) => [String(g[key]), g._count._all]));
	return { items, facets: { severity: count(bySeverity, "severity"), kind: count(byKind, "kind"), customer: count(byCustomer, "customerId") } };
}

/** Takes an item, hands it back, or gives it to nobody. The item must exist. */
export async function assignItem(id: string, assignee: { userId: string; name: string } | null): Promise<boolean> {
	const prisma = await db();
	const updated = await prisma.opsItem.updateMany({ where: { id }, data: { assigneeUserId: assignee?.userId ?? null, assigneeName: assignee?.name.slice(0, 200) ?? null } });
	return updated.count > 0;
}
