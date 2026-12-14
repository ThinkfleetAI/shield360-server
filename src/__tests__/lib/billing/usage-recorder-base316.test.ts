/**
 * @jest-environment node
 *
 * SHIELD: usage reporting — the hosted edition's monthly usage metered in
 * Base316. Paying organisations only (Team/Enterprise, active or past due);
 * Personal, trials, paused and cancelled plans are skipped. Two events per
 * organisation (monitored people, production apps) with an idempotency key
 * of organisation + month + day, the month's running total as the value,
 * the organisation id as the customer's externalId. Nothing at all without
 * Base316. A failure for one organisation does not stop the others.
 */
const snapshots = [
	{ organisationId: "org_team", monitoredPeople: 42, productionApps: 3 },
	{ organisationId: "org_ent", monitoredPeople: 900, productionApps: 12 },
	{ organisationId: "org_free", monitoredPeople: 5, productionApps: 0 },
	{ organisationId: "org_trial", monitoredPeople: 7, productionApps: 1 },
	{ organisationId: "org_paused", monitoredPeople: 8, productionApps: 1 },
	{ organisationId: "org_unknown", monitoredPeople: 9, productionApps: 1 },
];
const plans = [
	{ organisationId: "org_team", plan: "team", status: "active" },
	{ organisationId: "org_ent", plan: "enterprise", status: "past_due" },
	{ organisationId: "org_free", plan: "personal", status: "active" },
	{ organisationId: "org_trial", plan: "team", status: "trialing" },
	{ organisationId: "org_paused", plan: "team", status: "paused" },
];
const findSnapshots = jest.fn(async (_args: unknown) => snapshots);
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		usageSnapshot: { findMany: (args: unknown) => findSnapshots(args) },
		organisationPlan: { findMany: jest.fn(async () => plans) },
	},
}));
const mockRequest = jest.fn();
jest.mock("@/lib/base316/config", () => ({
	usesBase316: jest.fn(() => true),
	base316Config: () => ({ apiUrl: "https://api.base316.test", publishableKey: "pk", secretKey: "sk" }),
}));

import { BASE316_USAGE_EVENTS, base316UsageKey, billedPlan, reportMonthlyUsageToBase316 } from "@/lib/billing/usage-recorder";
import { recordUsageEvent } from "@/lib/base316/api";
import { usesBase316 } from "@/lib/base316/config";

const NOW = new Date("2026-11-10T00:45:00.000Z");

beforeEach(() => {
	jest.clearAllMocks();
	(usesBase316 as jest.Mock).mockReturnValue(true);
	mockRequest.mockResolvedValue({ id: "evt", duplicate: false });
});

describe("Base316 usage metering", () => {
	it("records people and apps for paying organizations only, keyed by organization, month and day", async () => {
		const summary = await reportMonthlyUsageToBase316({ now: NOW, record: mockRequest });
		expect(findSnapshots).toHaveBeenCalledWith(expect.objectContaining({ where: { month: "2026-11", organisationId: { not: null } } }));
		expect(summary).toEqual({ month: "2026-11", organisations: 6, recorded: 4, duplicates: 0, skipped: 4, failed: 0 });
		const calls = mockRequest.mock.calls.map(([input]) => input);
		expect(calls.map((c) => c.externalId)).toEqual(["org_team", "org_team", "org_ent", "org_ent"]);
		expect(calls[0]).toEqual({
			event: BASE316_USAGE_EVENTS.monitoredPeople,
			idempotencyKey: "shield360-usage:org_team:2026-11:2026-11-10:people",
			externalId: "org_team",
			payload: { value: 42, month: "2026-11" },
			occurredAt: NOW.toISOString(),
		});
		expect(calls[1]).toMatchObject({ event: BASE316_USAGE_EVENTS.productionApps, idempotencyKey: base316UsageKey("org_team", "2026-11", "2026-11-10", "apps"), payload: { value: 3, month: "2026-11" } });
		// Counts only.
		expect(JSON.stringify(calls)).not.toMatch(/@/);
	});

	it("uses the same keys on a second run the same day, and new ones the next day", async () => {
		await reportMonthlyUsageToBase316({ now: NOW, record: mockRequest });
		const first = mockRequest.mock.calls.map(([input]) => input.idempotencyKey);
		mockRequest.mockClear();
		mockRequest.mockResolvedValue({ id: "evt", duplicate: true });
		const again = await reportMonthlyUsageToBase316({ now: new Date(NOW.getTime() + 60 * 60 * 1000), record: mockRequest });
		expect(mockRequest.mock.calls.map(([input]) => input.idempotencyKey)).toEqual(first);
		expect(again).toMatchObject({ recorded: 0, duplicates: 4 });
		mockRequest.mockClear();
		await reportMonthlyUsageToBase316({ now: new Date(NOW.getTime() + 24 * 60 * 60 * 1000), record: mockRequest });
		expect(mockRequest.mock.calls[0][0].idempotencyKey).toBe("shield360-usage:org_team:2026-11:2026-11-11:people");
	});

	it("carries on past a failed organization", async () => {
		mockRequest.mockRejectedValueOnce(new Error("Base316 /v1/events failed: HTTP 503"));
		const errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
		const summary = await reportMonthlyUsageToBase316({ now: NOW, record: mockRequest });
		expect(summary).toMatchObject({ recorded: 3, failed: 1 });
		expect(errors.mock.calls.join(" ")).not.toMatch(/sk|Bearer/);
		errors.mockRestore();
	});

	it("does nothing without Base316", async () => {
		(usesBase316 as jest.Mock).mockReturnValue(false);
		expect(await reportMonthlyUsageToBase316({ now: NOW, record: mockRequest })).toBeNull();
		expect(findSnapshots).not.toHaveBeenCalled();
		expect(mockRequest).not.toHaveBeenCalled();
	});

	it("bills Team and Enterprise when active or past due, nothing else", () => {
		expect(billedPlan({ plan: "team", status: "active" })).toBe(true);
		expect(billedPlan({ plan: "enterprise", status: "past_due" })).toBe(true);
		expect(billedPlan({ plan: "personal", status: "active" })).toBe(false);
		expect(billedPlan({ plan: "team", status: "trialing" })).toBe(false);
		expect(billedPlan({ plan: "team", status: "canceled" })).toBe(false);
		expect(billedPlan(null)).toBe(false);
	});
});

describe("the Base316 events call", () => {
	it("posts to /v1/events with the idempotency key in the body and the header, and the secret key as bearer", async () => {
		const fetchMock = jest.fn(async (_url: string, _init: RequestInit) => ({ ok: true, status: 200, json: async () => ({ id: "evt_1", duplicate: false }) }));
		const original = global.fetch;
		(global as any).fetch = fetchMock;
		try {
			const input = { event: "shield360.monitored_people", idempotencyKey: "k1", externalId: "org_team", payload: { value: 1, month: "2026-11" }, occurredAt: NOW.toISOString() };
			expect(await recordUsageEvent(input)).toEqual({ id: "evt_1", duplicate: false });
			const [url, init] = fetchMock.mock.calls[0];
			expect(url).toBe("https://api.base316.test/v1/events");
			expect(init.method).toBe("POST");
			expect(JSON.parse(String(init.body))).toEqual(input);
			expect(init.headers).toMatchObject({ "idempotency-key": "k1", authorization: "Bearer sk", "content-type": "application/json" });
		} finally {
			(global as any).fetch = original;
		}
	});
});
