/**
 * @jest-environment node
 *
 * SHIELD: plans (SaaS base + add-ons) — /api/billing/addons and its preview.
 * Add-ons are Base316 addons on the organisation's one subscription, bought
 * as the signed-in person (publishable key + session, never the secret key)
 * on the organisation's own tenant. Only Shield360's extra_ keys, a whole
 * quantity from 1 to the maximum, and attachment ids of Base316's shape are
 * accepted, on a paid tier, with billing.manage; anything else is refused
 * before Base316 is asked. Base316's refusals are answered with what to do.
 */
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/managed/request", () => ({ declareRouteAccess: jest.fn(async () => undefined) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({
	...jest.requireActual("@/lib/licensing/enforcement"),
	refuseChangeForAccess: jest.fn(async () => null),
}));
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));
jest.mock("@/app/auth", () => ({ authOptions: {} }));
const mockSession: { value: unknown } = { value: { base316Token: "sess_person" } };
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn(async () => mockSession.value) }));
jest.mock("@/lib/organisation", () => ({ getCurrentOrganisation: jest.fn(async () => ({ id: "org_a" })) }));
const mockPlanRecord: { value: unknown } = { value: null };
jest.mock("@/lib/base316/plan-record", () => ({
	getPlanRecord: jest.fn(async () => mockPlanRecord.value),
	liveSaasTier: jest.requireActual("@/lib/base316/plan-record").liveSaasTier,
}));
jest.mock("@/lib/base316/config", () => ({
	usesBase316: () => true,
	base316Config: () => ({ apiUrl: "https://api.base316.test", publishableKey: "pk_public", secretKey: "sk_never_sent" }),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { DELETE, GET, PATCH, POST } from "@/app/api/billing/addons/route";
import { GET as PREVIEW } from "@/app/api/billing/addons/preview/route";
import { currentPrincipal } from "@/lib/rbac/permissions";

class FullResponse {
	status: number;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number }) {
		this.body = body;
		this.status = init?.status ?? 200;
	}
	static json(body: unknown, init?: { status?: number }) {
		return new FullResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(globalThis as any).Response = FullResponse;

const onTier = (key: string, plan = "team") => ({
	base316OrganizationId: "rorg_tenant",
	plan,
	status: "active",
	base316PlanKey: key,
	currentPeriodEnd: new Date("2026-11-01T00:00:00.000Z"),
	addOns: [],
});
const as = (permissions: string[]) =>
	(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) });

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
const fetchMock = jest.fn(async (url: string, init: RequestInit) => {
	const path = new URL(url).pathname;
	const reply = replies[`${init?.method ?? "GET"} ${path}`] ?? replies[path] ?? { status: 500 };
	return { ok: reply.status < 300, status: reply.status, json: async () => reply.body ?? null };
});
const sent = (method: string, path: string) => {
	const found = fetchMock.mock.calls.find(([url, init]) => new URL(url).pathname === path && (init?.method ?? "GET") === method);
	if (!found) return null;
	const [url, init] = found;
	return { url: new URL(url), headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined };
};

const URL_BASE = "https://app.shield360.test/api/billing/addons";
const send = async (handler: unknown, method: string, body: unknown) => {
	const request = new Request(URL_BASE, { method, body: typeof body === "string" ? body : JSON.stringify(body) });
	const res = await (handler as any)(request, {});
	return { status: res.status, body: await res.json() };
};
const list = async () => {
	const res = await (GET as any)(new Request(URL_BASE), {});
	return { status: res.status, body: await res.json() };
};
const preview = async (query: string) => {
	const res = await (PREVIEW as any)(new Request(`${URL_BASE}/preview?${query}`), {});
	return { status: res.status, body: await res.json() };
};

const addonRow = (key: string, over: Record<string, unknown> = {}) => ({
	addonId: `addon_${key}`,
	key,
	name: key === "extra_apps_monthly" ? "Extra production app" : "Extra computer",
	model: "PER_UNIT",
	currency: "USD",
	amount: key === "extra_apps_monthly" ? "19" : "7",
	interval: "MONTH",
	intervalCount: 1,
	selfServe: true,
	entitlements: [{ featureKey: key === "extra_apps_monthly" ? "production_apps" : "computers", limit: "1", limitPerUnit: true }],
	...over,
});
const changeBody = {
	attachmentId: "subadd_1",
	currentQuantity: 1,
	quantity: 3,
	direction: "increase",
	effective: "immediately",
	effectiveAt: "2026-10-29T00:00:00.000Z",
	currency: "USD",
	proratedAmount: "12.67",
	taxTotal: "0",
	total: "12.67",
	currentRecurringAmount: "19",
	newRecurringAmount: "57",
	currentPeriodEnd: "2026-11-01T00:00:00.000Z",
	invoiceId: "inv_1",
	collected: true,
};

beforeEach(() => {
	jest.clearAllMocks();
	(globalThis as any).fetch = fetchMock;
	mockSession.value = { base316Token: "sess_person" };
	mockPlanRecord.value = onTier("saas_team_monthly");
	replies = {};
	as(["billing.manage", "billing.read"]);
});

describe("who may change add-ons", () => {
	it("refuses a caller without billing.manage, and calls nothing", async () => {
		as(["billing.read"]);
		expect((await send(POST, "POST", { addonKey: "extra_apps_monthly" })).status).toBe(403);
		expect((await send(PATCH, "PATCH", { attachmentId: "subadd_1", quantity: 2 })).status).toBe(403);
		expect((await send(DELETE, "DELETE", { attachmentId: "subadd_1" })).status).toBe(403);
		expect((await preview("addonKey=extra_apps_monthly&quantity=1")).status).toBe(403);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("lets billing.read see the list, but not without it", async () => {
		as([]);
		expect((await list()).status).toBe(403);
	});

	it("asks the person to sign in again without a Base316 session", async () => {
		mockSession.value = {};
		expect((await send(POST, "POST", { addonKey: "extra_apps_monthly" })).status).toBe(401);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("refuses an organization with no Base316 tenant", async () => {
		mockPlanRecord.value = { ...onTier("saas_team_monthly"), base316OrganizationId: null };
		expect((await send(POST, "POST", { addonKey: "extra_apps_monthly" })).status).toBe(409);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("refuses add-ons on Free, and lists none there", async () => {
		mockPlanRecord.value = onTier("saas_free", "personal");
		const res = await send(POST, "POST", { addonKey: "extra_apps_monthly" });
		expect(res.status).toBe(409);
		expect(res.body.code).toBe("addon_needs_paid_plan");
		expect((await list()).body.data).toMatchObject({ addOns: [], paid: false });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	// SHIELD: security-first pricing — plugins on any security plan, Free included; extras need Team or Business.
	it("sells plugins on the security Free, and refuses a covered-type extra there", async () => {
		mockPlanRecord.value = onTier("security_free", "personal");
		const refused = await send(POST, "POST", { addonKey: "extra_sec_computers_monthly" });
		expect(refused.status).toBe(409);
		expect(refused.body.code).toBe("addon_needs_paid_plan");
		expect(fetchMock).not.toHaveBeenCalled();
		replies["GET /v1/me/subscription/addons"] = { status: 200, body: { subscriptionId: "sub_1", attached: [], available: [] } };
		replies["POST /v1/me/subscription/addons"] = { status: 200, body: changeBody };
		const bought = await send(POST, "POST", { addonKey: "extra_plugin_finance_monthly" });
		expect(bought.status).toBe(200);
		expect(sent("POST", "/v1/me/subscription/addons")!.body).toEqual({ addonKey: "extra_plugin_finance_monthly", quantity: 1 });
		expect((await list()).body.data).toMatchObject({ paid: false });
	});

	it("refuses the plugin bundle beside a single plugin, naming it", async () => {
		mockPlanRecord.value = onTier("security_team_monthly", "team");
		replies["GET /v1/me/subscription/addons"] = {
			status: 200,
			body: {
				subscriptionId: "sub_1",
				attached: [{ id: "subadd_fin", addonId: "a_fin", key: "extra_plugin_finance_monthly", name: "Finance", amount: "49", currency: "USD", interval: "MONTH", quantity: 1 }],
				available: [],
			},
		};
		const res = await send(POST, "POST", { addonKey: "extra_plugin_bundle_monthly" });
		expect(res.status).toBe(409);
		expect(res.body).toMatchObject({ code: "bundle_conflict", conflicts: ["plugin_finance"], attachmentIds: ["subadd_fin"] });
		expect(sent("POST", "/v1/me/subscription/addons")).toBeNull();
	});
});

describe("validation, before Base316 is asked", () => {
	it("answers 400 for malformed JSON or a body that is not an object", async () => {
		expect((await send(POST, "POST", "{not json")).status).toBe(400);
		expect((await send(PATCH, "PATCH", "[1]")).status).toBe(400);
		expect((await send(DELETE, "DELETE", "null")).status).toBe(400);
	});

	it("accepts only Shield360's add-on keys", async () => {
		for (const addonKey of ["addon_security_monthly", "saas_team_monthly", "extra_seats_monthly", "", 5, null, "x".repeat(100)]) {
			const res = await send(POST, "POST", { addonKey, quantity: 1 });
			expect(res.status).toBe(400);
			expect(res.body.code).toBe("addon_required");
		}
	});

	it("accepts a whole quantity from 1 to the maximum only", async () => {
		for (const quantity of [0, -1, 1.5, "3", 1_001, null]) {
			expect((await send(POST, "POST", { addonKey: "extra_apps_monthly", quantity })).body.code).toBe("invalid_quantity");
			expect((await send(PATCH, "PATCH", { attachmentId: "subadd_1", quantity })).body.code).toBe("invalid_quantity");
		}
	});

	it("accepts only attachment ids of Base316's shape", async () => {
		for (const attachmentId of ["../subscriptions", "sub_1", "subadd_", "subadd_a/b", 7, undefined]) {
			expect((await send(PATCH, "PATCH", { attachmentId, quantity: 2 })).status).toBe(400);
			expect((await send(DELETE, "DELETE", { attachmentId })).status).toBe(400);
		}
	});

	it("previews a removal (0) only on an attachment", async () => {
		expect((await preview("addonKey=extra_apps_monthly&quantity=0")).status).toBe(400);
		expect((await preview("addonKey=extra_apps_monthly&quantity=abc")).status).toBe(400);
		expect((await preview("addonKey=addon_x&quantity=1")).status).toBe(400);
		expect((await preview("attachmentId=subadd_1&addonKey=extra_apps_monthly&quantity=1")).status).toBe(400);
		expect((await preview("quantity=1")).status).toBe(400);
	});

	it("never asks Base316 for any of the above", () => {
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("the list", () => {
	it("is what Base316 says the subscription carries and can buy, Shield360's add-ons only, priced", async () => {
		replies["/v1/me/subscription/addons"] = {
			status: 200,
			body: {
				ok: true,
				subscriptionId: "sub_base",
				attached: [{ ...addonRow("extra_apps_monthly"), id: "subadd_1", quantity: 3, scheduledQuantity: 1 }],
				available: [addonRow("extra_computers_monthly", { amount: undefined }), addonRow("somebody_elses_addon")],
			},
		};
		replies["/v1/public/addons"] = { status: 200, body: { data: [{ ...addonRow("extra_computers_monthly"), amount: "7" }] } };
		const res = await list();
		expect(res.status).toBe(200);
		expect(res.body.data).toEqual({
			subscriptionId: "sub_base",
			currentPeriodEnd: "2026-11-01T00:00:00.000Z",
			paid: true,
			addOns: [
				{
					kind: "quantity",
					addOn: "apps",
					key: "extra_apps_monthly",
					name: "Extra production app",
					amount: "19",
					currency: "USD",
					interval: "monthly",
					unitAmount: 1,
					attachment: { id: "subadd_1", quantity: 3, scheduledQuantity: 1 },
					available: true,
				},
				expect.objectContaining({ key: "extra_computers_monthly", amount: "7", attachment: null, available: true }),
			],
		});
		const asked = sent("GET", "/v1/me/subscription/addons")!;
		expect(asked.url.searchParams.get("organization")).toBe("rorg_tenant");
		expect(asked.headers.authorization).toBe("Bearer pk_public");
		expect(asked.headers["x-base316-session"]).toBe("sess_person");
		expect(JSON.stringify(fetchMock.mock.calls)).not.toContain("sk_never_sent");
	});

	it("says why when Base316 refuses, and 502 when it cannot be reached", async () => {
		replies["/v1/me/subscription/addons"] = { status: 403, body: { error: "billed_by_parent" } };
		replies["/v1/public/addons"] = { status: 200, body: { data: [] } };
		const res = await list();
		expect(res.status).toBe(403);
		expect(res.body.code).toBe("billed_by_parent");
		fetchMock.mockRejectedValue(new Error("timeout"));
		expect((await list()).status).toBe(502);
		fetchMock.mockReset();
		fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
			const path = new URL(url).pathname;
			const reply = replies[`${init?.method ?? "GET"} ${path}`] ?? replies[path] ?? { status: 500 };
			return { ok: reply.status < 300, status: reply.status, json: async () => reply.body ?? null };
		});
	});
});

describe("changes", () => {
	it("buys an add-on with its quantity, as the person on the organization's tenant", async () => {
		replies["POST /v1/me/subscription/addons"] = { status: 200, body: changeBody };
		const res = await send(POST, "POST", { addonKey: "EXTRA_APPS_MONTHLY", quantity: 3 });
		expect(res.status).toBe(200);
		expect(res.body.data).toMatchObject({ status: "changed", invoiceId: "inv_1", collected: true, preview: { total: "12.67", direction: "increase" } });
		const buy = sent("POST", "/v1/me/subscription/addons")!;
		expect(buy.body).toEqual({ addonKey: "extra_apps_monthly", quantity: 3 });
		expect(buy.url.searchParams.get("organization")).toBe("rorg_tenant");
		expect(buy.headers["x-base316-session"]).toBe("sess_person");
		expect(JSON.stringify(fetchMock.mock.calls)).not.toContain("sk_never_sent");
	});

	it("defaults a purchase to one unit", async () => {
		replies["POST /v1/me/subscription/addons"] = { status: 200, body: changeBody };
		await send(POST, "POST", { addonKey: "extra_apps_monthly" });
		expect(sent("POST", "/v1/me/subscription/addons")!.body).toEqual({ addonKey: "extra_apps_monthly", quantity: 1 });
	});

	it("changes a quantity on the attachment", async () => {
		replies["POST /v1/me/subscription/addons/subadd_1/quantity"] = {
			status: 200,
			body: { ...changeBody, quantity: 1, direction: "decrease", effective: "period_end", total: "0", invoiceId: null, collected: false },
		};
		const res = await send(PATCH, "PATCH", { attachmentId: "subadd_1", quantity: 1 });
		expect(res.body.data.preview).toMatchObject({ direction: "decrease", effective: "period_end", total: "0" });
		expect(sent("POST", "/v1/me/subscription/addons/subadd_1/quantity")!.body).toEqual({ quantity: 1 });
	});

	it("removes an add-on at the period end", async () => {
		replies["DELETE /v1/me/subscription/addons/subadd_1"] = { status: 200, body: { ...changeBody, quantity: 0, direction: "decrease", effective: "period_end" } };
		const res = await send(DELETE, "DELETE", { attachmentId: "subadd_1" });
		expect(res.status).toBe(200);
		expect(sent("DELETE", "/v1/me/subscription/addons/subadd_1")).not.toBeNull();
	});

	it("previews before a change, writing nothing", async () => {
		replies["/v1/me/subscription/addons/preview"] = { status: 200, body: { ...changeBody, invoiceId: undefined } };
		const res = await preview("attachmentId=subadd_1&quantity=0");
		expect(res.status).toBe(200);
		expect(res.body.data.status).toBe("preview");
		const asked = sent("GET", "/v1/me/subscription/addons/preview")!;
		expect(asked.url.searchParams.get("attachmentId")).toBe("subadd_1");
		expect(asked.url.searchParams.get("quantity")).toBe("0");
		expect(asked.url.searchParams.get("organization")).toBe("rorg_tenant");
		expect(fetchMock.mock.calls.every(([, init]) => (init?.method ?? "GET") === "GET")).toBe(true);
	});

	it("answers 502 when Base316 cannot be reached", async () => {
		fetchMock.mockRejectedValueOnce(new Error("timeout"));
		expect((await send(POST, "POST", { addonKey: "extra_apps_monthly" })).status).toBe(502);
	});
});

describe("Base316's refusals, in words", () => {
	const refuse = async (status: number, body: unknown) => {
		replies["POST /v1/me/subscription/addons"] = { status, body };
		return send(POST, "POST", { addonKey: "extra_apps_monthly", quantity: 2 });
	};

	it("402 no card: says so and links to where a card is added", async () => {
		const res = await refuse(402, { error: "no_payment_method" });
		expect(res.status).toBe(402);
		expect(res.body).toMatchObject({ code: "no_payment_method", paymentMethodUrl: "/settings/billing#billing-payment-method" });
		expect(res.body.err).toMatch(/payment method/);
	});

	it("409 already attached: offers a quantity change on the attachment", async () => {
		const res = await refuse(409, { error: "already_attached", attachmentId: "subadd_9" });
		expect(res.status).toBe(409);
		expect(res.body).toMatchObject({ code: "already_attached", attachmentId: "subadd_9" });
		expect(res.body.err).toMatch(/Change its quantity/);
	});

	it.each([
		[400, "invalid_quantity", 400],
		[404, "addon_not_found", 404],
		[409, "interval_mismatch", 409],
		[409, "plan_not_eligible", 409],
		[409, "currency_mismatch", 409],
		[409, "not_changeable", 409],
		[404, "no_subscription", 409],
	])("Base316 %s %s → %s with a message", async (status, code, expected) => {
		const res = await refuse(status, { error: code });
		expect(res.status).toBe(expected);
		expect(res.body.code).toBe(code);
		expect(res.body.err).not.toContain(code);
	});

	it("403 billed by the parent, whatever else the body carries", async () => {
		const res = await refuse(403, { error: "billed_by_parent", payer: { name: "Parent Co" } });
		expect(res.status).toBe(403);
		expect(res.body.err).toMatch(/manages it/);
	});

	it("names an unknown code rather than hiding it, and drops an attachment id of the wrong shape", async () => {
		const res = await refuse(409, { error: "something_new", attachmentId: "../x" });
		expect(res.body.err).toContain("something_new");
		expect(res.body).not.toHaveProperty("attachmentId");
	});
});

// SHIELD: plans (SaaS module add-ons, 2026-11-03) — Cost, Compliance, Security
// and the Governance bundle: on or off, bought at quantity 1, on Team and
// Business only.
describe("module add-ons", () => {
	it("lists a module add-on with the modules it unlocks", async () => {
		replies["/v1/me/subscription/addons"] = {
			status: 200,
			body: {
				ok: true,
				subscriptionId: "sub_base",
				attached: [{ addonId: "addon_cost", key: "extra_cost_monthly", name: "Cost", model: "FLAT", currency: "USD", amount: "49", interval: "MONTH", id: "subadd_9", quantity: 1, scheduledQuantity: null }],
				available: [{ addonId: "addon_gov", key: "extra_governance_monthly", model: "FLAT", currency: "USD", amount: "249", interval: "MONTH" }],
			},
		};
		replies["/v1/public/addons"] = { status: 200, body: { data: [] } };
		const res = await list();
		expect(res.status).toBe(200);
		expect(res.body.data.addOns).toEqual([
			expect.objectContaining({ kind: "module", addOn: "cost", key: "extra_cost_monthly", amount: "49", modules: ["finance"], attachment: { id: "subadd_9", quantity: 1, scheduledQuantity: null } }),
			expect.objectContaining({ kind: "module", addOn: "governance", name: "Governance bundle", modules: expect.arrayContaining(["finance", "security", "compliance"]), attachment: null }),
		]);
	});

	it("buys a module add-on at quantity 1, the default", async () => {
		replies["POST /v1/me/subscription/addons"] = { status: 200, body: changeBody };
		expect((await send(POST, "POST", { addonKey: "extra_security_annual" })).status).toBe(200);
		expect(sent("POST", "/v1/me/subscription/addons")!.body).toEqual({ addonKey: "extra_security_annual", quantity: 1 });
	});

	it("refuses any other quantity for a module add-on, before Base316 is asked", async () => {
		for (const quantity of [0, 2, 10, "1", 1.5]) {
			const res = await send(POST, "POST", { addonKey: "extra_compliance_monthly", quantity });
			expect(res.status).toBe(400);
			expect(res.body.code).toBe("invalid_quantity");
		}
		expect((await preview("addonKey=extra_compliance_monthly&quantity=2")).status).toBe(400);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("previews a module add-on at quantity 1", async () => {
		replies["/v1/me/subscription/addons/preview"] = { status: 200, body: changeBody };
		expect((await preview("addonKey=extra_cost_monthly&quantity=1")).status).toBe(200);
		expect(sent("GET", "/v1/me/subscription/addons/preview")!.url.searchParams.get("addonKey")).toBe("extra_cost_monthly");
	});

	it("is not sold on Free", async () => {
		mockPlanRecord.value = onTier("saas_free", "personal");
		const res = await send(POST, "POST", { addonKey: "extra_cost_monthly" });
		expect(res.status).toBe(409);
		expect(res.body.code).toBe("addon_needs_paid_plan");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("turns off at the period end, like any add-on", async () => {
		replies["DELETE /v1/me/subscription/addons/subadd_9"] = {
			status: 200,
			body: { ...changeBody, quantity: 0, direction: "decrease", effective: "period_end", total: "0", invoiceId: null, collected: false },
		};
		const res = await send(DELETE, "DELETE", { attachmentId: "subadd_9" });
		expect(res.status).toBe(200);
		expect(res.body.data.preview).toMatchObject({ effective: "period_end" });
	});
});

// SHIELD: four-pillar billing (OWNER 2026-11-18) — prepaid spans and logs blocks are not sold on a metered plan version.
describe("prepaid blocks on a metered version", () => {
	const metered = () => ({ ...onTier("saas_team_monthly"), effectiveLimits: { meteredVersion: true } });

	it("refuses to buy spans or logs blocks there, before Base316 is asked, with a clear message", async () => {
		mockPlanRecord.value = metered();
		for (const addonKey of ["extra_spans_monthly", "extra_logs_monthly"]) {
			const res = await send(POST, "POST", { addonKey, quantity: 1 });
			expect(res.status).toBe(409);
			expect(res.body.code).toBe("prepaid_not_on_metered");
			expect(res.body.err).toContain("billed per unit");
		}
		expect(sent("POST", "/v1/me/subscription/addons")).toBeNull();
	});

	it("still sells them on an older version, and other add-ons on a metered one", async () => {
		replies["POST /v1/me/subscription/addons"] = { status: 200, body: changeBody };
		mockPlanRecord.value = onTier("saas_team_monthly");
		expect((await send(POST, "POST", { addonKey: "extra_spans_monthly", quantity: 1 })).status).toBe(200);
		mockPlanRecord.value = metered();
		expect((await send(POST, "POST", { addonKey: "extra_apps_monthly", quantity: 1 })).status).toBe(200);
	});

	it("does not offer them there, but keeps showing one already held", async () => {
		mockPlanRecord.value = metered();
		const row = (key: string, extra: Record<string, unknown> = {}) => ({ ...addonRow(key), key, entitlements: [], ...extra });
		replies["/v1/me/subscription/addons"] = {
			status: 200,
			body: {
				ok: true,
				subscriptionId: "sub_base",
				attached: [{ ...row("extra_logs_monthly"), id: "subadd_9", quantity: 1, scheduledQuantity: null }],
				available: [row("extra_spans_monthly"), row("extra_apps_monthly")],
			},
		};
		replies["/v1/public/addons"] = { status: 200, body: { data: [] } };
		const res = await list();
		expect(res.body.data.addOns.map((a: { key: string }) => a.key)).toEqual(["extra_logs_monthly", "extra_apps_monthly"]);
	});
});
