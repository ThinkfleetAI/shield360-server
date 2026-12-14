/**
 * @jest-environment node
 *
 * Vendor spend limits: what counts as a change between two syncs, and what a
 * sync writes — the mirrored limits, the change history, one audit record per
 * change, and alerts that never name the person. The scenario they follow: a
 * Claude Enterprise organisation gives everyone $500 a month, and an
 * administrator raises one person to $750 in claude.ai.
 */
const { createBudgetsDb } = require("../../../fixtures/budgets-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { crossedThresholds, diffLimits, limitPeriodKey, type StoredLimit } from "@/lib/platform/spend/limits/diff";
import { deleteLimits, writeLimits } from "@/lib/platform/spend/limits/store";
import { listVendorLimits } from "@/lib/platform/spend/limits/read";
import type { LimitRow } from "@/lib/platform/spend/types";

const limit = (over: Partial<LimitRow> = {}): LimitRow => ({
	scopeType: "user",
	scopeId: "user_jane",
	subject: "jane@acme.example",
	subjectName: "Jane Smith",
	amount: 500,
	currency: "USD",
	period: "monthly",
	origin: "seat_tier",
	originDetail: "enterprise_standard",
	spent: 120,
	resetsAt: null,
	...over,
});

const stored = (over: Partial<StoredLimit> = {}): StoredLimit => ({
	id: "vsl_1",
	scopeType: "user",
	scopeId: "user_jane",
	period: "monthly",
	amount: 500,
	origin: "seat_tier",
	removedAt: null,
	...over,
});

describe("diffLimits", () => {
	it("reports nothing on a connector's first read: today's limits are not changes", () => {
		expect(diffLimits([], [limit(), limit({ scopeId: "user_bo", subject: "bo@acme.example" })], true)).toEqual([]);
	});

	it("reports a raised limit with its before and after", () => {
		const changes = diffLimits([stored()], [limit({ amount: 750, origin: "user" })], false);
		expect(changes).toEqual([
			expect.objectContaining({ kind: "changed", storedId: "vsl_1", amountBefore: 500, amountAfter: 750, originBefore: "seat_tier", originAfter: "user" }),
		]);
	});

	it("ignores float noise below a cent and an unchanged limit", () => {
		expect(diffLimits([stored()], [limit({ amount: 500.001 })], false)).toEqual([]);
	});

	it("reports a limit moving to unlimited, and back", () => {
		expect(diffLimits([stored()], [limit({ amount: null })], false)[0]).toMatchObject({ kind: "changed", amountBefore: 500, amountAfter: null });
		expect(diffLimits([stored({ amount: null })], [limit()], false)[0]).toMatchObject({ kind: "changed", amountBefore: null, amountAfter: 500 });
	});

	it("reports a source change at the same amount", () => {
		expect(diffLimits([stored()], [limit({ origin: "group" })], false)[0]).toMatchObject({ kind: "changed", amountBefore: 500, amountAfter: 500, originAfter: "group" });
	});

	it("reports a new member as added and a missing one as removed, once", () => {
		const changes = diffLimits(
			[stored(), stored({ id: "vsl_gone", scopeId: "user_gone" }), stored({ id: "vsl_old", scopeId: "user_old", removedAt: new Date() })],
			[limit(), limit({ scopeId: "user_new" })],
			false
		);
		expect(changes.map((c) => [c.kind, c.storedId ?? null])).toEqual([
			["added", null],
			["removed", "vsl_gone"],
		]);
	});

	it("reports a limit that comes back after removal as added, on its old row", () => {
		const changes = diffLimits([stored({ removedAt: new Date() })], [limit()], false);
		expect(changes).toEqual([expect.objectContaining({ kind: "added", storedId: "vsl_1", amountAfter: 500 })]);
	});

	it("keys by scope and period, so the same person on a daily and a monthly limit are two limits", () => {
		expect(diffLimits([stored()], [limit(), limit({ period: "daily", amount: 50 })], false)).toEqual([expect.objectContaining({ kind: "added", amountAfter: 50 })]);
	});
});

describe("thresholds and periods", () => {
	it("crosses 80% and 100% once each", () => {
		expect(crossedThresholds(500, 399, [])).toEqual([]);
		expect(crossedThresholds(500, 400, [])).toEqual([80]);
		expect(crossedThresholds(500, 520, [80])).toEqual([100]);
		expect(crossedThresholds(500, 520, [80, 100])).toEqual([]);
	});

	it("never crosses on no limit, a zero limit or an unknown spend", () => {
		expect(crossedThresholds(null, 900, [])).toEqual([]);
		expect(crossedThresholds(0, 900, [])).toEqual([]);
		expect(crossedThresholds(500, null, [])).toEqual([]);
	});

	it("names each period so alerts start afresh when it turns", () => {
		const at = new Date("2026-10-15T12:00:00Z");
		expect(limitPeriodKey("monthly", at, null)).toBe("2026-10");
		expect(limitPeriodKey("daily", at, null)).toBe("2026-10-15");
		expect(limitPeriodKey("quarterly", at, null)).toBe("2026-Q4");
		expect(limitPeriodKey("yearly", at, null)).toBe("2026");
		expect(limitPeriodKey("weekly", at, "2026-10-19T00:00:00Z")).toBe("until-2026-10-19");
		expect(limitPeriodKey("total", at, null)).toBe("total");
	});
});

describe("writeLimits", () => {
	const tenant = { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a" };
	const connector = { id: "spend:claude", type: "claude_enterprise" };
	let db: any;
	let emit: jest.Mock;
	let audit: jest.Mock;
	const first = new Date("2026-10-14T06:00:00Z");
	const second = new Date("2026-10-14T12:00:00Z");
	const team = (jane: Partial<LimitRow> = {}) => [limit(jane), limit({ scopeId: "user_bo", subject: "bo@acme.example", subjectName: "Bo", spent: 10 })];

	beforeEach(() => {
		db = mockHolder.db = createBudgetsDb();
		emit = jest.fn(async () => undefined);
		audit = jest.fn(async () => undefined);
	});

	it("mirrors the first read without changes, audits or change alerts", async () => {
		const outcome = await writeLimits(tenant, connector, team(), first, { emit, audit });
		expect(outcome).toMatchObject({ limits: 2, changes: [] });
		expect(db.vendorSpendLimit.rows).toHaveLength(2);
		expect(db.vendorSpendLimit.rows[0]).toMatchObject({ ...tenant, connectorId: "spend:claude", source: "claude_enterprise", amount: 500, spent: 120, origin: "seat_tier" });
		expect(db.vendorSpendLimitChange.rows).toHaveLength(0);
		expect(audit).not.toHaveBeenCalled();
		expect(emit).not.toHaveBeenCalled();
	});

	it("follows $500 → $750 without anyone re-entering it: the limit, a change row, an audit record and one alert", async () => {
		await writeLimits(tenant, connector, team(), first, { emit, audit });
		const outcome = await writeLimits(tenant, connector, team({ amount: 750, origin: "user", originDetail: "" }), second, { emit, audit });

		expect(outcome.changes).toEqual([expect.objectContaining({ kind: "changed", amountBefore: 500, amountAfter: 750 })]);
		const jane = db.vendorSpendLimit.rows.find((r: any) => r.scopeId === "user_jane");
		expect(jane).toMatchObject({ amount: 750, origin: "user", changedAt: second, syncedAt: second });
		expect(db.vendorSpendLimit.rows.find((r: any) => r.scopeId === "user_bo").changedAt).not.toEqual(second);

		expect(db.vendorSpendLimitChange.rows).toEqual([
			expect.objectContaining({ ...tenant, limitId: jane.id, kind: "changed", amountBefore: 500, amountAfter: 750, originBefore: "seat_tier", originAfter: "user", previousSyncAt: first, detectedAt: second }),
		]);
		expect(audit).toHaveBeenCalledTimes(1);
		expect(audit.mock.calls[0][0]).toMatchObject({
			action: "vendor_spend_limit.changed",
			targetType: "vendor_spend_limit",
			targetId: jane.id,
			metadata: expect.objectContaining({ tenantId: "cfg_a", amountBefore: 500, amountAfter: 750 }),
		});

		expect(emit).toHaveBeenCalledTimes(1);
		const alert = emit.mock.calls[0][0];
		expect(alert).toMatchObject({ ...tenant, kind: "vendor_limit.changed", severity: "info", link: "/costs?tab=budgets", attributes: expect.objectContaining({ changed: 1, raised: 1 }) });
		// Alerts go to Slack, Teams, email and webhooks: never the person.
		expect(JSON.stringify(alert)).not.toMatch(/jane|Jane|user_jane/);
		expect(JSON.stringify(audit.mock.calls[0][0])).not.toMatch(/jane@/);
	});

	it("marks a member the vendor no longer lists as removed, and keeps it out of the screen", async () => {
		await writeLimits(tenant, connector, team(), first, { emit, audit });
		await writeLimits(tenant, connector, [limit()], second, { emit, audit });
		const bo = db.vendorSpendLimit.rows.find((r: any) => r.scopeId === "user_bo");
		expect(bo.removedAt).toEqual(second);
		expect(db.vendorSpendLimitChange.rows.map((c: any) => c.kind)).toEqual(["removed"]);

		const list = await listVendorLimits({ ...tenant, userId: "u", canManage: true }, second);
		expect(list.limits.map((l) => l.subject)).toEqual(["jane@acme.example"]);
		expect(list.changes).toEqual([expect.objectContaining({ kind: "removed", subject: "bo@acme.example", amountBefore: 500, amountAfter: null })]);
	});

	it("alerts at 80% and 100% once per period, and again after the limit changes", async () => {
		await writeLimits(tenant, connector, team({ spent: 410 }), first, { emit, audit });
		expect(emit.mock.calls.map((c) => [c[0].kind, c[0].attributes.threshold])).toEqual([["vendor_limit.threshold", 80]]);
		expect(JSON.stringify(emit.mock.calls[0][0])).not.toMatch(/jane/i);

		emit.mockClear();
		await writeLimits(tenant, connector, team({ spent: 450 }), second, { emit, audit });
		expect(emit).not.toHaveBeenCalled();

		await writeLimits(tenant, connector, team({ spent: 505 }), new Date("2026-10-14T18:00:00Z"), { emit, audit });
		expect(emit.mock.calls.map((c) => [c[0].kind, c[0].severity])).toEqual([["vendor_limit.reached", "warning"]]);

		// Raised to $750: 505 is 67%, so nothing; at 610 (81%) the new limit's 80% alert fires.
		emit.mockClear();
		await writeLimits(tenant, connector, team({ spent: 505, amount: 750 }), new Date("2026-10-15T00:00:00Z"), { emit, audit });
		expect(emit.mock.calls.map((c) => c[0].kind)).toEqual(["vendor_limit.changed"]);
		emit.mockClear();
		await writeLimits(tenant, connector, team({ spent: 610, amount: 750 }), new Date("2026-10-15T06:00:00Z"), { emit, audit });
		expect(emit.mock.calls.map((c) => [c[0].kind, c[0].attributes.threshold])).toEqual([["vendor_limit.threshold", 80]]);
	});

	it("keeps each tenant's limits apart and reads only the caller's", async () => {
		await writeLimits(tenant, connector, team(), first, { emit, audit });
		await writeLimits({ ...tenant, databaseConfigId: "cfg_a_staging" }, connector, [limit({ amount: 999 })], first, { emit, audit });
		const list = await listVendorLimits({ ...tenant, userId: "u", canManage: false }, second);
		expect(list.limits.map((l) => l.amount).sort()).toEqual([500, 500]);
		expect(list.limits[0]).toMatchObject({ vendor: "Claude Enterprise", percent: expect.any(Number) });
	});

	it("removes a connector's limits and their history", async () => {
		await writeLimits(tenant, connector, team(), first, { emit, audit });
		await writeLimits(tenant, connector, team({ amount: 750 }), second, { emit, audit });
		await deleteLimits("spend:claude");
		expect(db.vendorSpendLimit.rows).toHaveLength(0);
		expect(db.vendorSpendLimitChange.rows).toHaveLength(0);
	});
});
