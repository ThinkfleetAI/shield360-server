/**
 * @jest-environment jsdom
 *
 * SHIELD: plans (SaaS base + add-ons) — the Billing page's plan picker. It
 * offers Free, Team and Business with a monthly / annual switch, reads prices
 * and included amounts from Base316's published plans (defaults when a plan is
 * not published, which then cannot be chosen), never offers anything else
 * Base316 publishes, and marks the tier held from Shield360's record. On a
 * paid tier the add-ons are Base316 addons on the same subscription: the
 * cards are what /api/billing/addons says the subscription carries and can
 * buy, a change is previewed (prorated charge, or the date a decrease takes
 * effect) before it is confirmed, a scheduled decrease shows, and Base316's
 * refusals say what to do (add a card; change the quantity instead).
 */
const mockPlans: { value: unknown } = { value: null };
jest.mock("@base316/react", () => ({ usePlans: () => mockPlans.value }));
const mockChoose = jest.fn(async (_id: string) => undefined);
jest.mock("@/components/base316/choose-plan", () => ({ choosePlan: (id: string) => mockChoose(id) }));
const mockToast = { success: jest.fn(), error: jest.fn() };
jest.mock("sonner", () => ({
	toast: {
		success: (...a: unknown[]) => mockToast.success(...a),
		error: (...a: unknown[]) => mockToast.error(...a),
	},
}));

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import PlanPicker, { type BillingContext } from "@/components/base316/plan-picker";
import * as m from "@/constants/messages/en";

type Ent = { featureKey: string; limit: string | null };
const plan = (key: string, name: string, amount: string | null, interval = "MONTH", entitlements: Ent[] = [], model = "FLAT") => ({
	id: `plan_${key}`,
	key,
	name,
	description: `${name} description`,
	planVersionId: `pv_${key}`,
	version: 1,
	currency: "USD",
	interval,
	intervalCount: 1,
	trialDays: amount && key.startsWith("saas_") ? 14 : null,
	trialEndAction: "DOWNGRADE",
	trialDowngradePlanVersionId: amount ? "pv_saas_free" : null,
	prices: amount ? [{ id: `price_${key}`, model, currency: "USD", amount, featureId: null }] : [],
	entitlements: entitlements.map((e, i) => ({ featureId: `f${i}`, featureName: e.featureKey, enabled: true, resetInterval: null, ...e })),
});

const catalogue = [
	plan("saas_free", "Free", null),
	// The owner raised Team's apps in Base316 to 4: the card shows Base316's number.
	plan("saas_team_monthly", "Team", "49", "MONTH", [{ featureKey: "production_apps", limit: "4" }]),
	plan("saas_team_annual", "Team", "490", "YEAR"),
	plan("saas_business_monthly", "Business", "299"),
	plan("enterprise", "Enterprise", "0", "YEAR"),
	plan("visibility_monthly", "Visibility", "3"),
];

const state = (over: Record<string, unknown> = {}) => ({ plans: catalogue, error: false, currentPlanVersionId: null, ...over });
const onTeam: BillingContext = { saasTier: "team", interval: "monthly", currentPeriodEnd: "2026-11-01T00:00:00.000Z" };

const offer = (addOn: string, over: Record<string, unknown> = {}) => ({
	addOn,
	key: `extra_${addOn}_monthly`,
	name: addOn === "apps" ? "Extra production app" : addOn === "computers" ? "Extra computer" : "Extra logs",
	amount: addOn === "apps" ? "19" : addOn === "computers" ? "7" : "10",
	currency: "USD",
	interval: "monthly",
	unitAmount: addOn === "logs" ? 10 : 1,
	attachment: null,
	available: true,
	...over,
});
const preview = (over: Record<string, unknown> = {}) => ({
	attachmentId: "subadd_1",
	currentQuantity: 2,
	quantity: 3,
	direction: "increase",
	effective: "immediately",
	effectiveAt: "2026-10-29T12:00:00.000Z",
	currency: "USD",
	proratedAmount: "1.84",
	taxTotal: "0",
	total: "1.84",
	currentRecurringAmount: "38",
	newRecurringAmount: "57",
	currentPeriodEnd: "2026-11-01T12:00:00.000Z",
	...over,
});

type Answer = { status: number; body: unknown };
let answers: Record<string, Answer | Answer[]>;
const fetchMock = jest.fn(async (input: string, init?: RequestInit) => {
	const path = input.split("?")[0];
	const key = `${init?.method ?? "GET"} ${path}`;
	const entry = answers[key];
	const answer = Array.isArray(entry) ? entry.shift() ?? { status: 500, body: {} } : entry ?? { status: 500, body: {} };
	return { ok: answer.status < 300, status: answer.status, json: async () => answer.body } as Response;
});
const listing = (addOns: unknown[]) => ({ status: 200, body: { data: { subscriptionId: "sub_1", addOns, currentPeriodEnd: "2026-11-01T12:00:00.000Z", paid: true } } });
const requests = (method: string, path: string) =>
	fetchMock.mock.calls.filter(([url, init]) => url.split("?")[0] === path && (init?.method ?? "GET") === method);

beforeEach(() => {
	jest.clearAllMocks();
	mockPlans.value = state();
	answers = {};
	(global as any).fetch = fetchMock;
});

describe("tier cards", () => {
	it("shows Free, Team and Business only, with Base316's prices and amounts", () => {
		render(<PlanPicker />);
		expect(within(screen.getByTestId("billing-plan-team")).getByText("$49")).toBeTruthy();
		expect(within(screen.getByTestId("billing-plan-team")).getByText(m.BILLING_ALLOWANCE_TEXT.productionApps(4))).toBeTruthy();
		// Not in Base316's entitlements: the default.
		expect(within(screen.getByTestId("billing-plan-business")).getByText(m.BILLING_ALLOWANCE_TEXT.computers(25))).toBeTruthy();
		expect(screen.queryByText("Enterprise description")).toBeNull();
		expect(screen.queryByText("Visibility")).toBeNull();
	});

	it("marks Free as current without a subscription, and offers (and asks for) no add-ons there", () => {
		render(<PlanPicker />);
		expect(within(screen.getByTestId("billing-plan-free")).getByText(m.BILLING_PLAN_CURRENT)).toBeTruthy();
		expect(screen.getByText(m.BILLING_ADD_ONS_FREE_HINT)).toBeTruthy();
		expect(screen.queryByTestId("billing-add-on-apps")).toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("buys the annual tier through the server after switching to annual", async () => {
		render(<PlanPicker />);
		const annual = screen.getByRole("tab", { name: m.BILLING_PLANS_ANNUAL });
		fireEvent.mouseDown(annual);
		fireEvent.click(annual);
		await waitFor(() => expect(within(screen.getByTestId("billing-plan-team")).getByText("$490")).toBeTruthy());
		fireEvent.click(within(screen.getByTestId("billing-plan-team")).getByRole("button", { name: m.BILLING_PLAN_CHOOSE }));
		await waitFor(() => expect(mockChoose).toHaveBeenCalledWith("pv_saas_team_annual"));
	});

	it("cannot choose a tier that is not published yet", async () => {
		render(<PlanPicker />);
		const annual = screen.getByRole("tab", { name: m.BILLING_PLANS_ANNUAL });
		fireEvent.mouseDown(annual);
		fireEvent.click(annual);
		await waitFor(() => expect(within(screen.getByTestId("billing-plan-business")).getByText("$2,990")).toBeTruthy());
		const button = within(screen.getByTestId("billing-plan-business")).getByRole("button", { name: m.BILLING_PLAN_NOT_ON_SALE }) as HTMLButtonElement;
		expect(button.disabled).toBe(true);
	});

	it("marks the tier held from Shield360's record", () => {
		answers["GET /api/billing/addons"] = listing([]);
		render(<PlanPicker current={onTeam} />);
		expect(within(screen.getByTestId("billing-plan-team")).getByText(m.BILLING_PLAN_CURRENT)).toBeTruthy();
		expect(within(screen.getByTestId("billing-plan-free")).getByRole("button", { name: m.BILLING_PLAN_CHOOSE })).toBeTruthy();
	});

	it("says when the plans cannot be read, and while they load", () => {
		mockPlans.value = state({ plans: null, error: true });
		const { unmount } = render(<PlanPicker />);
		expect(screen.getByText(m.BILLING_PLANS_UNAVAILABLE)).toBeTruthy();
		unmount();
		mockPlans.value = state({ plans: null });
		render(<PlanPicker />);
		expect(screen.getByText(m.BILLING_PLANS_LOADING)).toBeTruthy();
	});

	it("says when nothing is on sale yet", () => {
		mockPlans.value = state({ plans: [] });
		render(<PlanPicker />);
		expect(screen.getByTestId("billing-plans-empty")).toBeTruthy();
	});
});

describe("add-ons", () => {
	it("shows what Base316 says the subscription carries and can buy, with unit price, quantity and allowance", async () => {
		answers["GET /api/billing/addons"] = listing([
			offer("computers"),
			offer("apps", { attachment: { id: "subadd_1", quantity: 2, scheduledQuantity: null } }),
		]);
		render(<PlanPicker current={onTeam} />);
		const apps = await screen.findByTestId("billing-add-on-apps");
		expect(within(apps).getByText(m.BILLING_ADD_ON_UNIT_PRICE("$19", m.BILLING_ADD_ON_UNIT.apps, false))).toBeTruthy();
		// Team includes 4 (Base316), plus 2 bought × 1.
		expect(within(apps).getByText(new RegExp(m.BILLING_ALLOWANCE_TEXT.productionApps(6)))).toBeTruthy();
		expect(within(apps).getByText(new RegExp(m.BILLING_ADD_ON_CURRENT(2)))).toBeTruthy();
		expect(within(screen.getByTestId("billing-add-on-computers")).getByRole("button", { name: m.BILLING_ADD_ON_ADD })).toBeTruthy();
		// In the add-on order, whatever order Base316 lists them in.
		const cards = screen.getAllByTestId(/^billing-add-on-(apps|computers)$/);
		expect(cards.map((c) => c.getAttribute("data-testid"))).toEqual(["billing-add-on-apps", "billing-add-on-computers"]);
	});

	it("says while add-ons load, when none are on sale, and when they cannot be read", async () => {
		answers["GET /api/billing/addons"] = [listing([]), { status: 502, body: { err: m.BILLING_PURCHASE_UNAVAILABLE } }];
		const { unmount } = render(<PlanPicker current={onTeam} />);
		expect(screen.getByTestId("billing-add-ons-loading")).toBeTruthy();
		expect(await screen.findByTestId("billing-add-ons-empty")).toBeTruthy();
		unmount();
		render(<PlanPicker current={onTeam} />);
		expect((await screen.findByTestId("billing-add-ons-error")).textContent).toBe(m.BILLING_PURCHASE_UNAVAILABLE);
	});

	it("previews a raise (the prorated charge now) before it is confirmed, then reads the list again", async () => {
		answers["GET /api/billing/addons"] = [
			listing([offer("apps", { attachment: { id: "subadd_1", quantity: 2, scheduledQuantity: null } })]),
			listing([offer("apps", { attachment: { id: "subadd_1", quantity: 3, scheduledQuantity: null } })]),
		];
		answers["GET /api/billing/addons/preview"] = { status: 200, body: { data: { status: "preview", preview: preview() } } };
		answers["PATCH /api/billing/addons"] = { status: 200, body: { data: { status: "changed", preview: preview(), invoiceId: "inv_1", collected: true } } };
		render(<PlanPicker current={onTeam} />);
		const apps = await screen.findByTestId("billing-add-on-apps");
		const update = within(apps).getByRole("button", { name: m.BILLING_ADD_ON_UPDATE }) as HTMLButtonElement;
		expect(update.disabled).toBe(true);
		fireEvent.click(within(apps).getByRole("button", { name: m.BILLING_ADD_ON_INCREASE("Extra production app") }));
		fireEvent.click(update);
		const box = await screen.findByTestId("billing-add-on-apps-preview");
		await waitFor(() => expect(within(box).getByText(m.BILLING_ADD_ON_PREVIEW_NOW("$1.84"))).toBeTruthy());
		expect(within(box).getByText(m.BILLING_ADD_ON_PREVIEW_RECURRING("$57", false))).toBeTruthy();
		const [url] = requests("GET", "/api/billing/addons/preview")[0];
		expect(url).toContain("attachmentId=subadd_1");
		expect(url).toContain("quantity=3");
		// Nothing is changed before the confirmation.
		expect(requests("PATCH", "/api/billing/addons")).toHaveLength(0);
		fireEvent.click(within(box).getByRole("button", { name: m.BILLING_ADD_ON_CONFIRM }));
		await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith(m.BILLING_ADD_ON_DONE.increased));
		expect(JSON.parse(String(requests("PATCH", "/api/billing/addons")[0][1]!.body))).toEqual({ attachmentId: "subadd_1", quantity: 3 });
		await waitFor(() => expect(within(screen.getByTestId("billing-add-on-apps")).getByText(new RegExp(m.BILLING_ADD_ON_CURRENT(3)))).toBeTruthy());
	});

	it("buys an add-on at the chosen quantity after the preview", async () => {
		answers["GET /api/billing/addons"] = [listing([offer("computers")]), listing([])];
		answers["GET /api/billing/addons/preview"] = {
			status: 200,
			body: { data: { status: "preview", preview: preview({ attachmentId: null, currentQuantity: 0, quantity: 2, total: "0.47", newRecurringAmount: "14" }) } },
		};
		answers["POST /api/billing/addons"] = { status: 200, body: { data: { status: "changed", preview: preview(), invoiceId: null, collected: true } } };
		render(<PlanPicker current={onTeam} />);
		const computers = await screen.findByTestId("billing-add-on-computers");
		fireEvent.click(within(computers).getByRole("button", { name: m.BILLING_ADD_ON_INCREASE("Extra computer") }));
		fireEvent.click(within(computers).getByRole("button", { name: m.BILLING_ADD_ON_ADD }));
		const box = await screen.findByTestId("billing-add-on-computers-preview");
		await waitFor(() => expect(within(box).getByText(m.BILLING_ADD_ON_PREVIEW_NOW("$0.47"))).toBeTruthy());
		expect(requests("GET", "/api/billing/addons/preview")[0][0]).toContain("addonKey=extra_computers_monthly");
		fireEvent.click(within(box).getByRole("button", { name: m.BILLING_ADD_ON_CONFIRM }));
		await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith(m.BILLING_ADD_ON_DONE.attached));
		expect(JSON.parse(String(requests("POST", "/api/billing/addons")[0][1]!.body))).toEqual({ addonKey: "extra_computers_monthly", quantity: 2 });
	});

	it("previews a removal as taking effect at the period end, with nothing charged now", async () => {
		answers["GET /api/billing/addons"] = listing([offer("apps", { attachment: { id: "subadd_1", quantity: 2, scheduledQuantity: null } })]);
		answers["GET /api/billing/addons/preview"] = {
			status: 200,
			body: { data: { status: "preview", preview: preview({ quantity: 0, direction: "decrease", effective: "period_end", total: "0", effectiveAt: "2026-11-01T12:00:00.000Z" }) } },
		};
		render(<PlanPicker current={onTeam} />);
		const apps = await screen.findByTestId("billing-add-on-apps");
		fireEvent.click(within(apps).getByRole("button", { name: m.BILLING_ADD_ON_REMOVE }));
		const box = await screen.findByTestId("billing-add-on-apps-preview");
		await waitFor(() => expect(within(box).getByText(m.BILLING_ADD_ON_PREVIEW_NOTHING_NOW)).toBeTruthy());
		expect(within(box).getByText(m.BILLING_ADD_ON_PREVIEW_LATER("Nov 1, 2026"))).toBeTruthy();
		expect(requests("GET", "/api/billing/addons/preview")[0][0]).toContain("quantity=0");
		fireEvent.click(within(box).getByRole("button", { name: m.BILLING_ADD_ON_CANCEL }));
		expect(screen.queryByTestId("billing-add-on-apps-preview")).toBeNull();
	});

	it("shows a scheduled decrease and a scheduled removal, and can withdraw one", async () => {
		answers["GET /api/billing/addons"] = [
			listing([
				offer("apps", { attachment: { id: "subadd_1", quantity: 5, scheduledQuantity: 2 } }),
				offer("computers", { attachment: { id: "subadd_2", quantity: 3, scheduledQuantity: 0 } }),
			]),
			listing([]),
		];
		answers["PATCH /api/billing/addons"] = {
			status: 200,
			body: { data: { status: "changed", preview: preview({ direction: "unchanged", quantity: 5 }), invoiceId: null, collected: false } },
		};
		render(<PlanPicker current={onTeam} />);
		const apps = await screen.findByTestId("billing-add-on-apps-scheduled");
		expect(within(apps).getByText(m.BILLING_ADD_ON_SCHEDULED(2, "Nov 1, 2026"))).toBeTruthy();
		const computers = screen.getByTestId("billing-add-on-computers");
		expect(within(computers).getByText(m.BILLING_ADD_ON_SCHEDULED(0, "Nov 1, 2026"))).toBeTruthy();
		// Already being removed: no second Remove.
		expect(within(computers).queryByRole("button", { name: m.BILLING_ADD_ON_REMOVE })).toBeNull();
		fireEvent.click(within(apps).getByRole("button", { name: m.BILLING_ADD_ON_KEEP(5) }));
		await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith(m.BILLING_ADD_ON_DONE.withdrawn));
		expect(JSON.parse(String(requests("PATCH", "/api/billing/addons")[0][1]!.body))).toEqual({ attachmentId: "subadd_1", quantity: 5 });
	});

	it("links to adding a card when Base316 refuses for want of one", async () => {
		answers["GET /api/billing/addons"] = listing([offer("computers")]);
		answers["GET /api/billing/addons/preview"] = { status: 200, body: { data: { status: "preview", preview: preview({ attachmentId: null }) } } };
		answers["POST /api/billing/addons"] = {
			status: 402,
			body: { err: m.BILLING_ADD_ON_REFUSED.no_payment_method, code: "no_payment_method", paymentMethodUrl: "/settings/billing#billing-payment-method" },
		};
		render(<PlanPicker current={onTeam} />);
		const computers = await screen.findByTestId("billing-add-on-computers");
		fireEvent.click(within(computers).getByRole("button", { name: m.BILLING_ADD_ON_ADD }));
		const box = await screen.findByTestId("billing-add-on-computers-preview");
		await waitFor(() => expect((within(box).getByRole("button", { name: m.BILLING_ADD_ON_CONFIRM }) as HTMLButtonElement).disabled).toBe(false));
		fireEvent.click(within(box).getByRole("button", { name: m.BILLING_ADD_ON_CONFIRM }));
		const error = await screen.findByTestId("billing-add-on-computers-error");
		expect(within(error).getByText(m.BILLING_ADD_ON_REFUSED.no_payment_method)).toBeTruthy();
		expect(within(error).getByRole("link", { name: m.BILLING_ADD_ON_ADD_CARD }).getAttribute("href")).toBe("/settings/billing#billing-payment-method");
	});

	it("offers a quantity change when the add-on is already on the subscription", async () => {
		answers["GET /api/billing/addons"] = [
			listing([offer("apps")]),
			listing([offer("apps", { attachment: { id: "subadd_1", quantity: 1, scheduledQuantity: null } })]),
		];
		answers["GET /api/billing/addons/preview"] = {
			status: 409,
			body: { err: m.BILLING_ADD_ON_REFUSED.already_attached, code: "already_attached", attachmentId: "subadd_1" },
		};
		render(<PlanPicker current={onTeam} />);
		const apps = await screen.findByTestId("billing-add-on-apps");
		fireEvent.click(within(apps).getByRole("button", { name: m.BILLING_ADD_ON_ADD }));
		const error = await screen.findByTestId("billing-add-on-apps-error");
		fireEvent.click(within(error).getByRole("button", { name: m.BILLING_ADD_ON_CHANGE_INSTEAD }));
		await waitFor(() =>
			expect(within(screen.getByTestId("billing-add-on-apps")).getByRole("button", { name: m.BILLING_ADD_ON_UPDATE })).toBeTruthy()
		);
	});
});

// SHIELD: plans (SaaS module add-ons, 2026-11-03) — Cost, Compliance, Security
// and the Governance bundle, on or off.
describe("module add-ons", () => {
	const moduleOffer = (addOn: string, modules: string[], amount: string, over: Record<string, unknown> = {}) => ({
		kind: "module",
		addOn,
		key: `extra_${addOn}_monthly`,
		name: addOn,
		amount,
		currency: "USD",
		interval: "monthly",
		modules,
		attachment: null,
		available: true,
		...over,
	});

	it("lists the four pillars and the bundle on Free, priced, with the Team and Business hint and nothing to buy", () => {
		render(<PlanPicker />);
		const section = screen.getByTestId("billing-module-add-ons");
		expect(within(section).getByText(new RegExp(m.BILLING_MODULE_ADD_ONS_FREE_HINT))).toBeTruthy();
		const cost = screen.getByTestId("billing-module-add-on-cost");
		expect(within(cost).getByText(m.BILLING_MODULE_ADD_ON_TEXT.cost.name)).toBeTruthy();
		expect(within(cost).getByText(m.BILLING_MODULE_ADD_ON_PRICE("$49", false))).toBeTruthy();
		// SHIELD: four-pillar billing — the bundle and the new pillars; the legacy Governance and Compliance are not offered.
		expect(within(screen.getByTestId("billing-module-add-on-bundle_all")).getByText(m.BILLING_MODULE_ADD_ON_PRICE("$359", false))).toBeTruthy();
		expect(within(screen.getByTestId("billing-module-add-on-compliance_risk")).getByText(m.BILLING_MODULE_ADD_ON_PRICE("$199", false))).toBeTruthy();
		expect(screen.getByTestId("billing-module-add-on-engineering")).toBeTruthy();
		expect(screen.queryByTestId("billing-module-add-on-governance")).toBeNull();
		expect(screen.queryByTestId("billing-module-add-on-compliance")).toBeNull();
		expect(within(section).queryByRole("button")).toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("shows a module already held as included, not for sale", async () => {
		answers["GET /api/billing/addons"] = listing([moduleOffer("cost", ["finance"], "49")]);
		render(<PlanPicker current={{ ...onTeam, modules: ["developer", "observability", "finance"] }} />);
		const cost = await screen.findByTestId("billing-module-add-on-cost");
		await waitFor(() => expect(cost.getAttribute("data-state")).toBe("included"));
		expect(within(cost).queryByRole("button", { name: m.BILLING_MODULE_ADD_ON_TURN_ON })).toBeNull();
	});

	it("turns a module on at quantity 1 after a preview", async () => {
		answers["GET /api/billing/addons"] = [
			listing([moduleOffer("security", ["security"], "149")]),
			listing([moduleOffer("security", ["security"], "149", { attachment: { id: "subadd_7", quantity: 1, scheduledQuantity: null } })]),
		];
		answers["GET /api/billing/addons/preview"] = { status: 200, body: { data: { status: "preview", preview: preview({ quantity: 1, total: "100" }) } } };
		answers["POST /api/billing/addons"] = { status: 200, body: { data: { status: "changed", preview: preview({ quantity: 1 }) } } };
		render(<PlanPicker current={onTeam} />);
		const security = await screen.findByTestId("billing-module-add-on-security");
		fireEvent.click(within(security).getByRole("button", { name: m.BILLING_MODULE_ADD_ON_TURN_ON }));
		const box = await screen.findByTestId("billing-module-add-on-security-preview");
		await waitFor(() => expect(within(box).getByText(m.BILLING_ADD_ON_PREVIEW_NOW("$100"))).toBeTruthy());
		expect(requests("GET", "/api/billing/addons/preview")[0][0]).toContain("addonKey=extra_security_monthly&quantity=1");
		fireEvent.click(within(box).getByRole("button", { name: m.BILLING_ADD_ON_CONFIRM }));
		await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith(m.BILLING_MODULE_ADD_ON_DONE.attached));
		expect(JSON.parse(String(requests("POST", "/api/billing/addons")[0][1]?.body))).toEqual({ addonKey: "extra_security_monthly", quantity: 1 });
		await waitFor(() => expect(screen.getByTestId("billing-module-add-on-security").getAttribute("data-state")).toBe("on"));
	});

	it("shows a module turning off at the period end, with a way to keep it", async () => {
		answers["GET /api/billing/addons"] = listing([
			moduleOffer("compliance", ["compliance"], "99", { attachment: { id: "subadd_8", quantity: 1, scheduledQuantity: 0 } }),
		]);
		answers["PATCH /api/billing/addons"] = { status: 200, body: { data: { status: "changed", preview: preview({ quantity: 1, direction: "unchanged" }) } } };
		render(<PlanPicker current={onTeam} />);
		const ending = await screen.findByTestId("billing-module-add-on-compliance-ending");
		fireEvent.click(within(ending).getByRole("button", { name: m.BILLING_MODULE_ADD_ON_KEEP }));
		await waitFor(() => expect(mockToast.success).toHaveBeenCalledWith(m.BILLING_MODULE_ADD_ON_DONE.withdrawn));
		expect(JSON.parse(String(requests("PATCH", "/api/billing/addons")[0][1]?.body))).toEqual({ attachmentId: "subadd_8", quantity: 1 });
	});

	it("cannot buy a module Base316 does not list yet, and says when the list fails", async () => {
		answers["GET /api/billing/addons"] = [listing([]), { status: 502, body: { err: m.BILLING_PURCHASE_UNAVAILABLE } }];
		const { unmount } = render(<PlanPicker current={onTeam} />);
		expect(screen.getByTestId("billing-module-add-ons-loading")).toBeTruthy();
		const cost = await screen.findByTestId("billing-module-add-on-cost");
		expect((within(cost).getByRole("button", { name: m.BILLING_MODULE_ADD_ON_NOT_ON_SALE }) as HTMLButtonElement).disabled).toBe(true);
		unmount();
		render(<PlanPicker current={onTeam} />);
		expect((await screen.findByTestId("billing-module-add-ons-error")).textContent).toBe(m.BILLING_PURCHASE_UNAVAILABLE);
	});
});
