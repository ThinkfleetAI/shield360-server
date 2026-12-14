import { createHash } from "crypto";
import prisma from "@/lib/prisma";
import { readAppUsage, splitByCustomer, type AppUsageRow } from "@/lib/platform/spend/app-cost";
import { connectorContext, parseObject } from "@/lib/platform/connectors/pull/secrets";
import { tenantsOf, type SyncOutcome } from "@/lib/platform/connectors/pull/schedule";
import type { PullRow } from "@/lib/platform/connectors/pull/crud";
import { storedTenantId, type CustomerIdentityPolicy } from "@/lib/platform/end-customers/identity";
import { setSyncedRevenue } from "@/lib/platform/end-customers/revenue";
import { isPushUnit, monthKey, quantityIn, type PushUnit, type UsagePushPreview } from "@/lib/platform/end-customers/shared";
import {
	builderBase316,
	subscriptionMrr,
	type B316Customer,
	type B316EventResult,
	type B316Meter,
	type B316Organization,
	type B316Plan,
	type B316Subscription,
	type BuilderBase316,
} from "./client";

// SHIELD: cost per end customer — one run of a builder's Base316 connector.
//
//   1. Customers: every Base316 customer (and the organisation linked to it)
//      is kept as an EndCustomer with the tenant ids that may stand for it —
//      a hand-set mapping, the customer's externalId and id, and its linked
//      organisation's id and externalId — stored as telemetry stores them
//      (hashed when the organisation hashes tenant ids).
//   2. Revenue: each customer's MRR from its live subscriptions (Base316's
//      own rule: flat prices over the interval in months) is this month's
//      revenue, under the alias its calls are tagged with. Months a person
//      entered or imported are left alone.
//   3. Usage push (opt-in, after a preview): each complete UTC hour since the
//      last push, each matched customer's usage in the chosen unit is
//      recorded on the builder's meter (POST /v1/events). The idempotency key
//      is derived from connector, environment, customer, hour, unit and
//      event, so a retry — or a run on another pod — never counts an hour
//      twice; Base316 answers a repeat with duplicate: true. Each push is
//      logged (EndCustomerUsagePush), once per customer and hour.

type Deps = {
	client: (secretKey: string) => BuilderBase316;
	usage: (tenantId: string, window: { start: Date; end: Date }) => Promise<AppUsageRow[]>;
	identity: (tenantId: string) => Promise<CustomerIdentityPolicy>;
	now: () => Date;
};

export const liveDeps: Deps = {
	client: (key) => builderBase316(key),
	usage: (tenantId, window) => readAppUsage(tenantId, window, { byCustomer: true }),
	async identity(tenantId) {
		const { contentPolicyFor } = await import("@/lib/platform/retention/store");
		return (await contentPolicyFor(tenantId)).customerIdentity ?? { hashTenants: true, unknown: true };
	},
	now: () => new Date(),
};

const HOUR = 3_600_000;
/** Hours pushed per run at most; a connector that fell behind catches up over several runs. */
export const MAX_PUSH_HOURS = 48;
/** Hours left for late telemetry before an hour is pushed. */
export const SETTLE_HOURS = 1;
const MAX_PLANS = 200;

const floorHour = (t: number) => Math.floor(t / HOUR) * HOUR;

/** The tenant ids that may stand for a Base316 customer, as telemetry stores them. */
export function aliasesFor(customer: B316Customer, organization: B316Organization | undefined, mapped: string | null, policy: CustomerIdentityPolicy): string[] {
	const raw = [mapped, customer.externalId, customer.id, organization?.id, organization?.externalId].filter((v): v is string => typeof v === "string" && v.trim() !== "");
	const out: string[] = [];
	for (const value of raw) {
		const stored = storedTenantId(value, policy);
		if (stored && !out.includes(stored)) out.push(stored);
	}
	return out;
}

/** The idempotency key of one customer's usage for one hour. */
export function pushKey(parts: { connectorId: string; tenantId: string; customer: string; hour: Date; unit: string; meterEvent: string }): string {
	const digest = createHash("sha256").update([parts.connectorId, parts.tenantId, parts.customer, parts.hour.toISOString(), parts.unit, parts.meterEvent].join("|"), "utf8").digest("hex");
	return `shield360-usage-${digest.slice(0, 48)}`;
}

/** A payload with the value at a dot path, as Base316 reads valueProperty. */
export function payloadWith(valueProperty: string, value: number, extra: Record<string, unknown>): Record<string, unknown> {
	const path = valueProperty.replace(/^\$\./, "").split(".");
	const payload: Record<string, unknown> = { ...extra };
	let node = payload;
	for (const part of path.slice(0, -1)) {
		const next = node[part] && typeof node[part] === "object" ? (node[part] as Record<string, unknown>) : {};
		node[part] = next;
		node = next;
	}
	node[path[path.length - 1]] = value;
	return payload;
}

type PushSettings = { meterEvent: string; valueProperty: string; unit: PushUnit };

export function pushSettingsOf(settings: Record<string, unknown>): PushSettings | null {
	const meterEvent = typeof settings.meterEvent === "string" ? settings.meterEvent.trim() : "";
	const valueProperty = typeof settings.valueProperty === "string" && settings.valueProperty.trim() ? settings.valueProperty.trim() : "value";
	const unit = isPushUnit(settings.unit) ? settings.unit : "tokens";
	return meterEvent ? { meterEvent, valueProperty, unit } : null;
}

/** Whether the connector's current push settings are the ones a person previewed. */
export function previewMatches(metadata: Record<string, unknown>, push: PushSettings): { at: Date } | null {
	const preview = parseObject(metadata.pushPreview);
	if (preview.meterEvent !== push.meterEvent || preview.unit !== push.unit || preview.valueProperty !== push.valueProperty) return null;
	const at = typeof preview.at === "string" ? new Date(preview.at) : null;
	return at && Number.isFinite(at.getTime()) ? { at } : null;
}

/** Customers synced for a connector and environment, by stored alias. */
async function customersByAlias(connectorId: string, tenantId: string): Promise<Map<string, { externalRef: string; name: string | null }>> {
	const rows = await prisma.endCustomer.findMany({ where: { connectorId, databaseConfigId: tenantId }, select: { externalRef: true, name: true, aliases: true } });
	const out = new Map<string, { externalRef: string; name: string | null }>();
	for (const row of rows) for (const alias of row.aliases || []) if (!out.has(alias)) out.set(alias, { externalRef: row.externalRef, name: row.name });
	return out;
}

// ---------------------------------------------------------------------------
// 1 and 2: customers and revenue.

export async function syncCustomers(row: PullRow, client: BuilderBase316, tenants: string[], deps: Deps): Promise<{ customers: number; revenue: number; truncated: boolean }> {
	const [customers, organizations, subscriptions] = await Promise.all([
		client.listAll<B316Customer>("/v1/customers"),
		client.listAll<B316Organization>("/v1/organizations"),
		client.listAll<B316Subscription>("/v1/subscriptions"),
	]);
	const planIds = Array.from(new Set(subscriptions.rows.map((s) => s.planVersion?.planId).filter((id): id is string => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id)))).slice(0, MAX_PLANS);
	const plans = new Map<string, B316Plan>();
	for (const id of planIds) {
		const plan = await client.request<B316Plan>(`/v1/plans/${encodeURIComponent(id)}`).catch(() => null);
		if (plan) plans.set(id, plan);
	}
	const mrrBy = new Map<string, { mrr: number; currency: string; plan: string | null }>();
	for (const sub of subscriptions.rows) {
		const value = subscriptionMrr(sub, sub.planVersion?.planId ? plans.get(sub.planVersion.planId) : undefined);
		if (!value) continue;
		const entry = mrrBy.get(sub.customerId) ?? { mrr: 0, currency: value.currency, plan: sub.planVersion?.plan?.name || sub.planVersion?.plan?.key || null };
		entry.mrr = Math.round((entry.mrr + value.mrr) * 100) / 100;
		mrrBy.set(sub.customerId, entry);
	}
	const orgByCustomer = new Map<string, B316Organization>();
	for (const org of organizations.rows) if (org.customer?.id) orgByCustomer.set(org.customer.id, org);

	const month = monthKey(deps.now());
	let revenueRows = 0;
	for (const tenantId of tenants) {
		const policy = await deps.identity(tenantId);
		const existing = await prisma.endCustomer.findMany({ where: { connectorId: row.id, databaseConfigId: tenantId }, select: { externalRef: true, mappedTenantId: true } });
		const mapped = new Map(existing.map((e) => [e.externalRef, e.mappedTenantId]));
		// The tenant ids the environment's calls were tagged with lately: revenue goes under the one in use.
		const seen = new Set(
			(await deps.usage(tenantId, { start: new Date(deps.now().getTime() - 31 * 24 * HOUR), end: deps.now() }).catch(() => [] as AppUsageRow[])).map((r) => r.customer ?? "")
		);
		const keep: string[] = [];
		const revenue: { customerId: string; month: string; amount: number; currency: string }[] = [];
		for (const customer of customers.rows) {
			if (!customer?.id || !/^[A-Za-z0-9_-]{1,128}$/.test(customer.id)) continue;
			const org = orgByCustomer.get(customer.id);
			const aliases = aliasesFor(customer, org, mapped.get(customer.id) ?? null, policy);
			const money = mrrBy.get(customer.id);
			const data = {
				name: (customer.name || org?.name || null)?.slice(0, 200) ?? null,
				plan: money?.plan?.slice(0, 200) ?? null,
				mrr: money?.mrr ?? null,
				currency: money?.currency ?? (customer.currency ? String(customer.currency).toUpperCase().slice(0, 3) : null),
				aliases,
				syncedAt: deps.now(),
			};
			await prisma.endCustomer.upsert({
				where: { connectorId_databaseConfigId_externalRef: { connectorId: row.id, databaseConfigId: tenantId, externalRef: customer.id } },
				create: { connectorId: row.id, databaseConfigId: tenantId, externalRef: customer.id, ...data },
				update: data,
			});
			keep.push(customer.id);
			if (money && money.mrr > 0 && aliases.length) {
				const inUse = aliases.find((alias) => seen.has(alias)) ?? aliases[0];
				revenue.push({ customerId: inUse, month, amount: money.mrr, currency: money.currency });
			}
		}
		// Customers gone from Base316 go here too — unless the list was cut short.
		if (!customers.truncated) await prisma.endCustomer.deleteMany({ where: { connectorId: row.id, databaseConfigId: tenantId, externalRef: { notIn: keep } } });
		revenueRows += await setSyncedRevenue(tenantId, revenue);
	}
	return { customers: customers.rows.length, revenue: revenueRows, truncated: customers.truncated };
}

// ---------------------------------------------------------------------------
// 3: usage push.

type HourUsage = { customer: string; quantity: number; externalRef: string | null; name: string | null };

/** One hour's usage per tagged customer in an environment, matched to Base316 customers. */
async function hourUsage(tenantId: string, hour: Date, unit: PushUnit, aliases: Map<string, { externalRef: string; name: string | null }>, deps: Deps): Promise<HourUsage[]> {
	const rows = await deps.usage(tenantId, { start: hour, end: new Date(hour.getTime() + HOUR) });
	return splitByCustomer(rows, new Set())
		.filter((c) => c.customer !== "")
		.map((c) => {
			const match = aliases.get(c.customer);
			return { customer: c.customer, quantity: quantityIn(unit, c), externalRef: match?.externalRef ?? null, name: match?.name ?? null };
		})
		.filter((u) => u.quantity > 0);
}

export async function pushUsage(row: PullRow, client: BuilderBase316, tenants: string[], push: PushSettings, deps: Deps): Promise<{ sent: number; duplicate: number; unmatched: number; failed: number; hours: number; message?: string }> {
	const metadata = parseObject(row.metadata);
	const previewed = previewMatches(metadata, push);
	if (!previewed) return { sent: 0, duplicate: 0, unmatched: 0, failed: 0, hours: 0, message: "preview_required" };
	const now = deps.now().getTime();
	const last = floorHour(now) - SETTLE_HOURS * HOUR;
	const cursorText = parseObject(metadata.usagePush).cursor;
	// Nothing before the preview is pushed: the builder agreed to what came after.
	let cursor = typeof cursorText === "string" && Number.isFinite(Date.parse(cursorText)) ? Date.parse(cursorText) : floorHour(previewed.at.getTime());
	const out = { sent: 0, duplicate: 0, unmatched: 0, failed: 0, hours: 0 };
	const aliasMaps = new Map<string, Map<string, { externalRef: string; name: string | null }>>();
	for (const tenantId of tenants) aliasMaps.set(tenantId, await customersByAlias(row.id, tenantId));

	hours: while (cursor < last && out.hours < MAX_PUSH_HOURS) {
		const hour = new Date(cursor);
		const periodEnd = new Date(cursor + HOUR);
		for (const tenantId of tenants) {
			const usage = await hourUsage(tenantId, hour, push.unit, aliasMaps.get(tenantId)!, deps);
			for (const u of usage) {
				const key = { connectorId: row.id, databaseConfigId: tenantId, customerId: u.customer, periodStart: hour };
				const logged = await prisma.endCustomerUsagePush.findUnique({ where: { connectorId_databaseConfigId_customerId_periodStart: key }, select: { status: true } });
				if (logged && (logged.status === "sent" || logged.status === "duplicate")) continue;
				const idempotencyKey = pushKey({ connectorId: row.id, tenantId, customer: u.customer, hour, unit: push.unit, meterEvent: push.meterEvent });
				const base = { externalRef: u.externalRef, periodEnd, unit: push.unit, quantity: u.quantity, idempotencyKey };
				if (!u.externalRef) {
					await prisma.endCustomerUsagePush.upsert({ where: { connectorId_databaseConfigId_customerId_periodStart: key }, create: { ...key, ...base, status: "unmatched" }, update: { ...base, status: "unmatched" } });
					out.unmatched++;
					continue;
				}
				try {
					const result = await client.request<B316EventResult>("/v1/events", {
						method: "POST",
						// The body's key only: Base316 keeps it for good, so a retry of the
						// same hour is answered duplicate. The Idempotency-Key header is not
						// sent, because its 24-hour cache refuses a retry whose quantity
						// moved with late telemetry instead of answering duplicate.
						body: {
							customerId: u.externalRef,
							event: push.meterEvent,
							idempotencyKey,
							occurredAt: new Date(periodEnd.getTime() - 1).toISOString(),
							payload: payloadWith(push.valueProperty, u.quantity, { source: "shield360", unit: push.unit, periodStart: hour.toISOString(), periodEnd: periodEnd.toISOString() }),
						},
					});
					const status = result?.duplicate ? "duplicate" : "sent";
					await prisma.endCustomerUsagePush.upsert({
						where: { connectorId_databaseConfigId_customerId_periodStart: key },
						create: { ...key, ...base, status, eventId: typeof result?.id === "string" ? result.id.slice(0, 128) : null, error: null },
						update: { ...base, status, eventId: typeof result?.id === "string" ? result.id.slice(0, 128) : null, error: null },
					});
					if (status === "duplicate") out.duplicate++;
					else out.sent++;
				} catch (err) {
					// The status only: never a response body, never the key.
					const error = (err instanceof Error ? err.message : "failed").slice(0, 200);
					await prisma.endCustomerUsagePush.upsert({ where: { connectorId_databaseConfigId_customerId_periodStart: key }, create: { ...key, ...base, status: "failed", error }, update: { ...base, status: "failed", error } });
					out.failed++;
				}
			}
		}
		// An hour with a failed push is tried again next run; later hours wait for it.
		if (out.failed) break hours;
		cursor += HOUR;
		out.hours++;
	}
	const latest = await prisma.connectorInstance.findUnique({ where: { id: row.id }, select: { metadata: true } });
	await prisma.connectorInstance.update({
		where: { id: row.id },
		data: { metadata: JSON.stringify({ ...parseObject(latest?.metadata), usagePush: { cursor: new Date(cursor).toISOString(), at: deps.now().toISOString() } }) },
	});
	return out;
}

// ---------------------------------------------------------------------------
// The syncer and the preview.

export async function syncBase316Connector(row: PullRow, deps: Deps = liveDeps): Promise<SyncOutcome> {
	const tenants = await tenantsOf(row);
	if (!tenants.length) return { ok: false, message: "No environment of this project matches the connector's environment." };
	const ctx = connectorContext(row, tenants[0]);
	const secretKey = await ctx.secret("secretKey");
	if (!secretKey) return { ok: false, message: "Set the Base316 secret key, or name the Vault entry holding it." };
	let client: BuilderBase316;
	try {
		client = deps.client(secretKey);
	} catch {
		return { ok: false, message: "The stored key is not a Base316 secret key." };
	}
	const synced = await syncCustomers(row, client, tenants, deps);
	const parts = [`${synced.customers} customers synced${synced.truncated ? " (list cut short)" : ""}`, `${synced.revenue} revenue rows`];
	const result: SyncOutcome = { ok: true, message: "", customers: synced.customers, revenue: synced.revenue };
	if (ctx.settings.pushUsage === true) {
		const push = pushSettingsOf(ctx.settings);
		if (!push) {
			parts.push("usage push needs a meter event");
		} else {
			const pushed = await pushUsage(row, client, tenants, push, deps);
			if (pushed.message === "preview_required") parts.push("usage push waits for a preview on Costs → Customers");
			else parts.push(`usage pushed for ${pushed.hours} hours: ${pushed.sent} sent, ${pushed.duplicate} already recorded, ${pushed.unmatched} unmatched, ${pushed.failed} failed`);
			Object.assign(result, { pushed: pushed.sent, unmatched: pushed.unmatched, failed: pushed.failed });
			if (pushed.failed) result.ok = false;
		}
	}
	result.message = parts.join("; ");
	return result;
}

/**
 * What the push would send: the last day's complete hours, per tagged
 * customer, matched or not, and the meter the event lands on. Sends nothing;
 * records that this setting was previewed, which the push waits for.
 */
export async function previewUsagePush(row: PullRow, tenantId: string, deps: Deps = liveDeps): Promise<UsagePushPreview & { meter: Pick<B316Meter, "key" | "name" | "aggregation" | "valueProperty" | "unit"> | null }> {
	const ctx = connectorContext(row, tenantId);
	const push = pushSettingsOf(ctx.settings);
	if (!push) throw new Error("meter_required");
	const secretKey = await ctx.secret("secretKey");
	if (!secretKey) throw new Error("key_required");
	const client = deps.client(secretKey);
	const meters = await client.listAll<B316Meter>("/v1/meters", {}, 10).catch(() => ({ rows: [] as B316Meter[], truncated: false }));
	const meter = meters.rows.find((m) => m.eventName === push.meterEvent) ?? null;
	const end = floorHour(deps.now().getTime());
	const window = { start: new Date(end - 24 * HOUR), end: new Date(end) };
	const aliases = await customersByAlias(row.id, tenantId);
	const rows = await deps.usage(tenantId, window);
	const usage = splitByCustomer(rows, new Set())
		.filter((c) => c.customer !== "")
		.map((c) => {
			const match = aliases.get(c.customer);
			return { customer: c.customer, externalRef: match?.externalRef ?? null, name: match?.name ?? null, quantity: quantityIn(push.unit, c), matched: !!match };
		})
		.filter((r) => r.quantity > 0);
	const latest = await prisma.connectorInstance.findUnique({ where: { id: row.id }, select: { metadata: true } });
	await prisma.connectorInstance.update({
		where: { id: row.id },
		data: { metadata: JSON.stringify({ ...parseObject(latest?.metadata), pushPreview: { at: deps.now().toISOString(), ...push } }) },
	});
	return {
		connectorId: row.id,
		...push,
		window: { start: window.start.toISOString(), end: window.end.toISOString() },
		rows: usage,
		matched: usage.filter((r) => r.matched).length,
		unmatched: usage.filter((r) => !r.matched).length,
		meter: meter ? { key: meter.key, name: meter.name, aggregation: meter.aggregation, valueProperty: meter.valueProperty ?? null, unit: meter.unit } : null,
	};
}
