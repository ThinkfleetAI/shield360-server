/**
 * @jest-environment node
 */
// SHIELD: cost per end customer — a builder's Base316 connector. Customers
// sync with the tenant ids that stand for them (hashed when tenant ids are);
// MRR follows Base316's rule and never overwrites revenue a person entered;
// the usage push waits for a preview of its current settings, sends each
// complete hour once per customer with a stable idempotency key, logs
// unmatched usage without sending it, and retries a failed hour before later
// ones. The key goes only in the Authorization header, never in an error.

type Row = Record<string, any>;
const store: { customers: Row[]; pushes: Row[]; revenue: Row[]; connector: Row } = { customers: [], pushes: [], revenue: [], connector: {} };
const matches = (row: Row, where: Row) =>
	Object.entries(where).every(([k, v]) => (v && typeof v === "object" && "notIn" in v ? !(v.notIn as unknown[]).includes(row[k]) : row[k] === v));

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findMany: jest.fn(async () => [{ id: "db1" }]) },
		connectorInstance: {
			findUnique: jest.fn(async () => ({ metadata: store.connector.metadata })),
			update: jest.fn(async ({ data }: Row) => Object.assign(store.connector, data)),
		},
		endCustomer: {
			findMany: jest.fn(async ({ where }: Row) => store.customers.filter((r) => matches(r, where))),
			upsert: jest.fn(async ({ where, create, update }: Row) => {
				const key = where.connectorId_databaseConfigId_externalRef;
				const found = store.customers.find((r) => matches(r, key));
				if (found) Object.assign(found, update);
				else store.customers.push({ ...create });
			}),
			deleteMany: jest.fn(async ({ where }: Row) => {
				store.customers = store.customers.filter((r) => !matches(r, where));
				return { count: 0 };
			}),
		},
		endCustomerRevenue: {
			findUnique: jest.fn(async ({ where }: Row) => store.revenue.find((r) => matches(r, where.databaseConfigId_customerId_month)) ?? null),
			upsert: jest.fn(async ({ where, create, update }: Row) => {
				const found = store.revenue.find((r) => matches(r, where.databaseConfigId_customerId_month));
				if (found) Object.assign(found, update);
				else store.revenue.push({ ...create });
			}),
		},
		endCustomerUsagePush: {
			findUnique: jest.fn(async ({ where }: Row) => {
				const k = where.connectorId_databaseConfigId_customerId_periodStart;
				return store.pushes.find((r) => r.connectorId === k.connectorId && r.databaseConfigId === k.databaseConfigId && r.customerId === k.customerId && r.periodStart.getTime() === k.periodStart.getTime()) ?? null;
			}),
			upsert: jest.fn(async ({ where, create, update }: Row) => {
				const k = where.connectorId_databaseConfigId_customerId_periodStart;
				const found = store.pushes.find((r) => r.customerId === k.customerId && r.periodStart.getTime() === k.periodStart.getTime());
				if (found) Object.assign(found, update);
				else store.pushes.push({ ...create });
			}),
		},
	},
}));
jest.mock("@/utils/crypto", () => ({ decryptValue: (v: string) => v, encryptValue: (v: string) => v }));
jest.mock("@/lib/platform/agent-gateway/vault", () => ({ readVaultKey: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/lib/platform/llm/cost", () => ({ getProviderKeyPath: () => ({ paths: [], keyPath: "p" }) }));

import { aliasesFor, previewUsagePush, pushKey, pushUsage, syncBase316Connector, payloadWith } from "@/lib/platform/end-customers/base316/sync";
import { builderBase316, subscriptionMrr, intervalMonths, BuilderBase316Error, type BuilderBase316 } from "@/lib/platform/end-customers/base316/client";
import { customerIdHash } from "@/lib/platform/end-customers/identity";
import type { AppUsageRow } from "@/lib/platform/spend/app-cost";

const KEY = "b316_sk_sandbox_abcdefghijklmnop";
const NOW = new Date("2026-10-29T15:20:00Z");
const usageRow = (customer: string, tokens: number): AppUsageRow => ({ app: "bot", customer, provider: "openai", model: "gpt", vendor: "openai", amount: tokens / 1000, calls: 1, tokens });

function fakeClient(events: Row[] = [], fail = false): BuilderBase316 {
	return {
		async request(path: string, init?: Row) {
			if (path === "/v1/events") {
				if (fail) throw new BuilderBase316Error(path, 503);
				const seen = events.find((e) => e.idempotencyKey === init!.body.idempotencyKey);
				events.push(init!.body);
				return { id: `ev_${events.length}`, duplicate: !!seen };
			}
			if (path.startsWith("/v1/plans/")) return { id: "plan_1", versions: [{ id: "pv_1", prices: [{ amount: "120.00", featureId: null }, { amount: "0.01", featureId: "f_tokens" }] }] };
			throw new Error(`unexpected ${path}`);
		},
		async listAll(path: string) {
			if (path === "/v1/customers") return { rows: [{ id: "cus_1", externalId: "acme", name: "Acme" }, { id: "cus_2", externalId: null, name: "Globex" }], truncated: false };
			if (path === "/v1/organizations") return { rows: [{ id: "org_9", externalId: "acme-org", name: "Acme", customer: { id: "cus_1", externalId: "acme" } }], truncated: false };
			if (path === "/v1/subscriptions")
				return { rows: [{ id: "sub_1", customerId: "cus_1", planVersionId: "pv_1", status: "ACTIVE", planVersion: { planId: "plan_1", currency: "USD", interval: "YEAR", intervalCount: 1, plan: { name: "Pro" } } }], truncated: false };
			if (path === "/v1/meters") return { rows: [{ id: "m1", key: "ai_tokens", eventName: "ai_usage", aggregation: "SUM", valueProperty: "value" }], truncated: false };
			return { rows: [], truncated: false };
		},
	} as unknown as BuilderBase316;
}

const connector = (settings: Row, metadata: Row = {}) => ({
	id: "billing:c1",
	type: "base316_billing",
	name: "Base316",
	projectId: "p1",
	environment: "production",
	settings: JSON.stringify(settings),
	secretRef: JSON.stringify({ secretKey: KEY }),
	metadata: JSON.stringify(metadata),
	status: "active",
});

const deps = (over: Partial<Row> = {}) => ({
	client: jest.fn(() => fakeClient()),
	usage: jest.fn(async () => [usageRow("acme", 1000), usageRow("cus_2", 500), usageRow("stranger", 50), usageRow("", 99)]),
	identity: jest.fn(async () => ({ hashTenants: false, hashKey: "k".repeat(64) })),
	now: () => NOW,
	...over,
});

beforeEach(() => {
	store.customers = [];
	store.pushes = [];
	store.revenue = [];
	store.connector = {};
});

describe("the builder's Base316 client", () => {
	it("refuses anything but a Base316 secret key and keeps the key out of errors", async () => {
		expect(() => builderBase316("sk_live_123")).toThrow();
		const fetchImpl = jest.fn(async () => ({ ok: false, status: 401, json: async () => ({}) }));
		const client = builderBase316(KEY, fetchImpl as never);
		await expect(client.request("/v1/whoami")).rejects.toThrow("Base316 /v1/whoami failed: HTTP 401");
		await expect(client.request("/v1/whoami")).rejects.not.toThrow(KEY);
		const [url, init] = (fetchImpl.mock.calls[0] as unknown) as [string, RequestInit];
		expect(url).toBe("https://api.base316.com/v1/whoami");
		expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
	});

	it("follows the cursor until hasMore is false", async () => {
		const pages = [{ data: [{ id: "a" }], hasMore: true, nextCursor: "a" }, { data: [{ id: "b" }], hasMore: false, nextCursor: null }];
		const fetchImpl = jest.fn(async () => {
			const page = pages.shift();
			return { ok: true, status: 200, json: async () => page };
		});
		const { rows, truncated } = await builderBase316(KEY, fetchImpl as never).listAll<{ id: string }>("/v1/customers");
		expect(rows.map((r) => r.id)).toEqual(["a", "b"]);
		expect(truncated).toBe(false);
		expect(String((fetchImpl.mock.calls[1] as unknown[])[0])).toContain("cursor=a");
	});

	it("works out MRR as Base316 does: flat prices over the interval in months, live subscriptions only", () => {
		const plan = { id: "p", versions: [{ id: "v", prices: [{ amount: "120", featureId: null }, { amount: "5", featureId: "f" }] }] };
		const sub = { id: "s", customerId: "c", planVersionId: "v", status: "ACTIVE", planVersion: { interval: "YEAR", intervalCount: 1, currency: "usd" } };
		expect(subscriptionMrr(sub, plan)).toEqual({ mrr: 10, currency: "USD" });
		expect(subscriptionMrr({ ...sub, status: "CANCELED" }, plan)).toBeNull();
		expect(subscriptionMrr({ ...sub, status: "TRIALING" }, plan)).toBeNull();
		expect(intervalMonths("MONTH", 3)).toBe(3);
		expect(intervalMonths("NEVER", 1)).toBeNull();
	});
});

describe("customer sync", () => {
	it("keeps each customer with the tenant ids that stand for it, and its MRR as this month's revenue", async () => {
		const outcome = await syncBase316Connector(connector({}) as never, deps() as never);
		expect(outcome.ok).toBe(true);
		const acme = store.customers.find((c) => c.externalRef === "cus_1")!;
		expect(acme).toEqual(expect.objectContaining({ name: "Acme", plan: "Pro", mrr: 10, currency: "USD", aliases: ["acme", "cus_1", "org_9", "acme-org"] }));
		expect(store.revenue).toEqual([expect.objectContaining({ databaseConfigId: "db1", customerId: "acme", month: "2026-10", amount: 10, source: "base316" })]);
	});

	it("never overwrites revenue a person entered or imported", async () => {
		store.revenue.push({ databaseConfigId: "db1", customerId: "acme", month: "2026-10", amount: 999, source: "manual" });
		await syncBase316Connector(connector({}) as never, deps() as never);
		expect(store.revenue).toEqual([expect.objectContaining({ amount: 999, source: "manual" })]);
	});

	it("stores the aliases hashed when the organisation hashes tenant ids", () => {
		const policy = { hashTenants: true, hashKey: "k".repeat(64) };
		expect(aliasesFor({ id: "cus_1", externalId: "acme" }, undefined, null, policy)).toEqual([customerIdHash(policy.hashKey, "tenant", "acme"), customerIdHash(policy.hashKey, "tenant", "cus_1")]);
	});
});

describe("usage push", () => {
	const push = { meterEvent: "ai_usage", valueProperty: "usage.tokens", unit: "tokens" as const };
	const previewed = { pushPreview: { at: "2026-10-29T12:05:00Z", ...push } };

	async function seed() {
		await syncBase316Connector(connector({}) as never, deps() as never);
	}

	it("waits for a preview of the current settings", async () => {
		await seed();
		const events: Row[] = [];
		const result = await pushUsage(connector({ pushUsage: true, ...push }) as never, fakeClient(events), ["db1"], push, deps() as never);
		expect(result.message).toBe("preview_required");
		const changed = await pushUsage(connector({}, { pushPreview: { ...previewed.pushPreview, unit: "calls" } }) as never, fakeClient(events), ["db1"], push, deps() as never);
		expect(changed.message).toBe("preview_required");
		expect(events).toEqual([]);
	});

	it("sends each complete hour since the preview once per matched customer, and logs the unmatched", async () => {
		await seed();
		const events: Row[] = [];
		const d = deps();
		const result = await pushUsage(connector({}, previewed) as never, fakeClient(events), ["db1"], push, d as never);
		// 12:00 and 13:00 are complete and settled at 15:20; 14:00 waits an hour for late spans.
		expect(result.hours).toBe(2);
		expect(result).toEqual(expect.objectContaining({ sent: 4, unmatched: 2, failed: 0 }));
		expect(events.map((e) => e.customerId).sort()).toEqual(["cus_1", "cus_1", "cus_2", "cus_2"]);
		expect(events[0]).toEqual(
			expect.objectContaining({ event: "ai_usage", occurredAt: "2026-10-29T12:59:59.999Z", payload: expect.objectContaining({ usage: { tokens: 1000 }, unit: "tokens", source: "shield360" }) })
		);
		expect(events[0].idempotencyKey).toBe(pushKey({ connectorId: "billing:c1", tenantId: "db1", customer: "acme", hour: new Date("2026-10-29T12:00:00Z"), unit: "tokens", meterEvent: "ai_usage" }));
		expect(store.pushes.filter((p) => p.status === "unmatched").map((p) => p.customerId)).toEqual(["stranger", "stranger"]);
		// The untagged bucket is never pushed.
		expect(store.pushes.some((p) => p.customerId === "")).toBe(false);
		expect(JSON.parse(store.connector.metadata).usagePush.cursor).toBe("2026-10-29T14:00:00.000Z");
	});

	it("never sends an hour twice, even when the cursor is lost", async () => {
		await seed();
		const events: Row[] = [];
		await pushUsage(connector({}, previewed) as never, fakeClient(events), ["db1"], push, deps() as never);
		const again = await pushUsage(connector({}, previewed) as never, fakeClient(events), ["db1"], push, deps() as never);
		expect(again.sent).toBe(0);
		expect(events).toHaveLength(4);
	});

	it("retries a failed hour before any later one", async () => {
		await seed();
		const result = await pushUsage(connector({}, previewed) as never, fakeClient([], true), ["db1"], push, deps() as never);
		expect(result.failed).toBe(2);
		expect(result.hours).toBe(0);
		expect(JSON.parse(store.connector.metadata).usagePush.cursor).toBe("2026-10-29T12:00:00.000Z");
		expect(store.pushes.find((p) => p.status === "failed")!.error).toBe("Base316 /v1/events failed: HTTP 503");
	});

	it("puts the value at the meter's property path", () => {
		expect(payloadWith("$.a.b", 5, { unit: "tokens" })).toEqual({ unit: "tokens", a: { b: 5 } });
		expect(payloadWith("value", 2, {})).toEqual({ value: 2 });
	});

	it("previews the last day per customer and the meter, sending nothing, and records the preview", async () => {
		await seed();
		const client = fakeClient();
		const request = jest.spyOn(client, "request");
		const preview = await previewUsagePush(connector({ meterEvent: "ai_usage", unit: "tokens", valueProperty: "value" }) as never, "db1", deps({ client: () => client }) as never);
		expect(preview.meter).toEqual(expect.objectContaining({ key: "ai_tokens", aggregation: "SUM" }));
		expect(preview.rows.map((r) => [r.customer, r.matched, r.quantity])).toEqual([
			["acme", true, 1000],
			["cus_2", true, 500],
			["stranger", false, 50],
		]);
		expect(request).not.toHaveBeenCalled();
		expect(JSON.parse(store.connector.metadata).pushPreview).toEqual(expect.objectContaining({ meterEvent: "ai_usage", unit: "tokens", valueProperty: "value" }));
	});
});
