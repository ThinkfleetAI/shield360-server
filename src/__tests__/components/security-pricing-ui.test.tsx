/** @jest-environment jsdom */
// SHIELD: security-first pricing — Settings → Billing on a security plan: the
// covered types against the allowance with the overage and its banner, Edge
// Community on Free, Engineering usage not billed without the plugin, the
// Free cap message, the plan cards' lines, and the plugins section (Free
// included) with the bundle's price.
import { render, screen, waitFor } from "@testing-library/react";
import PillarUsage from "@/components/base316/pillar-usage";
import AddOns from "@/components/base316/add-ons";
import { planCardLines } from "@/components/base316/plan-picker";
import getMessage from "@/constants/messages";
import { buildPillarUsageView } from "@/lib/billing/pillars";
import { SECURITY_ALLOWANCES, SAAS_ALLOWANCES } from "@/lib/base316/plans";

jest.mock("@base316/react", () => ({ usePlans: () => ({ plans: [], error: null }) }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const respond = (body: unknown, ok = true) => (global.fetch as jest.Mock).mockResolvedValue({ ok, json: async () => body });

beforeEach(() => {
	global.fetch = jest.fn() as unknown as typeof fetch;
});

const meters = {
	protectedApps: { used: 2, included: 3, projected: 2 },
	computers: { used: 27, included: 25, projected: 27 },
	hosts: { used: 1, included: 5, projected: 1 },
	mailboxes: { used: 10, included: 25, projected: 10 },
	edgeInstances: { used: 1, included: 1, projected: 1 },
	aiAgents: { used: 3, included: 10, projected: 3 },
	spans: { used: 2_000_000, included: 1_000_000, projected: 2_000_000 },
	logGb: { used: 1, included: 10, projected: 1 },
	metricSamples: { used: 0, included: 100_000_000, projected: null },
};

it("paid security plan: the six covered types, the overage, the plain-sentence banner, Engineering not billed without the plugin", async () => {
	const m = getMessage();
	respond({ data: buildPillarUsageView({ month: "2026-11", tier: "team", free: false, modules: ["security"], meters, catalog: "security" }) });
	render(<PillarUsage />);
	await waitFor(() => expect(screen.getByTestId("pillar-usage")).toBeTruthy());
	for (const id of ["protectedApps", "computers", "hosts", "mailboxes", "edgeInstances", "aiAgents"]) expect(screen.getByTestId(`pillar-meter-${id}`)).toBeTruthy();
	expect(screen.getByTestId("pillar-meter-computers").textContent).toContain("$10.00 overage (estimated)");
	expect(screen.getByTestId("pillar-banner-covered_over").textContent).toBe(m.SECURITY_PILLAR_BANNERS.covered_over);
	expect(screen.getByText(m.SECURITY_PILLAR_NAMES.security)).toBeTruthy();
	expect(screen.getByTestId("pillar-meter-spans-unbilled").textContent).toBe(m.SECURITY_USAGE_NOT_BILLED);
	expect(screen.getByTestId("pillar-usage-total").textContent).toContain("$10.00");
});

it("security Free: Edge Community is not counted, and a reached limit says what to do", async () => {
	const m = getMessage();
	respond({
		data: buildPillarUsageView({
			month: "2026-11",
			tier: "free",
			free: true,
			modules: ["security"],
			meters: { ...meters, computers: { used: 3, included: 3, projected: 3 }, edgeInstances: { used: 2, included: null, projected: 2 } },
			catalog: "security",
		}),
	});
	render(<PillarUsage />);
	await waitFor(() => expect(screen.getByTestId("pillar-usage")).toBeTruthy());
	expect(screen.getByTestId("pillar-meter-edgeInstances").textContent).toContain(m.SECURITY_USAGE_EDGE_COMMUNITY(2));
	expect(screen.getByTestId("pillar-banner-free_cap_reached").textContent).toBe(m.SECURITY_PILLAR_BANNERS.free_cap_reached);
	expect(screen.getByTestId("pillar-usage-total").textContent).toBe(m.PILLAR_USAGE_NO_OVERAGE);
});

it("plan cards list the covered types and the core, Business's extras, and the legacy allowances for a legacy plan", () => {
	const m = getMessage();
	const business = planCardLines(m, "security", "business", SECURITY_ALLOWANCES.business);
	expect(business).toEqual(["10 protected apps", "100 computers", "20 servers", "100 mailboxes", "3 Edge instances", "50 AI agents", m.BILLING_SECURITY_CORE, m.BILLING_SECURITY_BUSINESS_EXTRAS]);
	const free = planCardLines(m, "security", "free", SECURITY_ALLOWANCES.free);
	expect(free.slice(0, 6)).toEqual(["1 protected app", "3 computers", "1 server", "No mailboxes", "Edge Community", "2 AI agents"]);
	expect(free).not.toContain(m.BILLING_SECURITY_BUSINESS_EXTRAS);
	const legacy = planCardLines(m, "legacy", "team", SAAS_ALLOWANCES.team);
	expect(legacy[0]).toBe("3 protected apps");
	expect(legacy.join(" ")).not.toContain("servers");
});

it("plugins: offered on the security Free with the bundle's price; covered-type extras need Team or Business", async () => {
	const m = getMessage();
	respond({ data: { addOns: [], currentPeriodEnd: null } });
	render(<AddOns paid={false} included={SECURITY_ALLOWANCES.free} catalog="security" pluginsOpen />);
	await waitFor(() => expect(screen.getByTestId("billing-module-add-on-plugin_bundle")).toBeTruthy());
	expect(screen.getByText(m.BILLING_PLUGINS_TITLE)).toBeTruthy();
	expect(screen.getByTestId("billing-module-add-on-plugin_bundle").textContent).toContain("$237.60");
	expect(screen.getByTestId("billing-module-add-on-plugin_engineering")).toBeTruthy();
	// The legacy four-pillar add-ons are not on sale here.
	expect(screen.queryByTestId("billing-module-add-on-bundle_all")).toBeNull();
	expect(screen.getByTestId("billing-add-ons").textContent).toContain(m.BILLING_ADD_ONS_FREE_HINT);
	expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe("/api/billing/addons");
});

it("plugins on the security catalog without a plan yet: says to choose one first", () => {
	const m = getMessage();
	render(<AddOns paid={false} included={SECURITY_ALLOWANCES.free} catalog="security" pluginsOpen={false} />);
	expect(screen.getByTestId("billing-module-add-ons").textContent).toContain(m.BILLING_PLUGINS_NEEDS_PLAN);
	expect(global.fetch as jest.Mock).not.toHaveBeenCalled();
});
