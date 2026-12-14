/**
 * @jest-environment jsdom
 *
 * SHIELD: security navigation — WAF and RASP have pages of their own, built
 * from the old WAF & RASP page's parts, and that page's old ?tab= links reach them.
 *
 * SHIELD: one rules engine — WAF and RASP "Rules & setup" are sections of
 * Security → Rules → Protection settings now, built from the same parts; their
 * old pages redirect there with their query.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import getMessage from "@/constants/messages";

const replace = jest.fn();
let search = "";
const mockFetch = { data: undefined as unknown, error: undefined as unknown, isLoading: false, isFetched: true, fireRequest: jest.fn() };
jest.mock("@/utils/hooks/useFetchWrapper", () => ({ __esModule: true, default: () => mockFetch }));
jest.mock("@/store", () => ({ useRootStore: () => "success" }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: "ping" }));
jest.mock("@/components/(playground)/waf-rasp/use-edge-overview", () => ({
	useEdgeOverview: () => ({ settings: null, instances: [], loading: false, failed: false, reload: jest.fn() }),
}));
jest.mock("@/components/rbac/feature-access", () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
jest.mock("@/components/(playground)/detections/runtime-events", () => ({
	__esModule: true,
	default: ({ only }: { only?: string }) => <div data-testid="runtime-events">{only}</div>,
}));
jest.mock("@/components/(playground)/waf-rasp/waf-status", () => ({ __esModule: true, default: () => <div data-testid="waf-status" /> }));
jest.mock("@/components/(playground)/waf-rasp/ai-app-checks", () => ({ __esModule: true, default: () => <div data-testid="ai-checks" /> }));
// SHIELD: crawler handling — the Crawlers section reads its own route (crawler tests cover it).
jest.mock("@/components/(playground)/security/crawlers/crawler-settings", () => ({ __esModule: true, default: () => <div data-testid="crawler-settings" /> }));
// SHIELD: honeypot controls — the Honeypots section reads its own routes (honeypot-controls.test.ts covers them).
jest.mock("@/components/(playground)/security/rules/honeypot-controls", () => ({ __esModule: true, default: () => <div data-testid="honeypot-controls" /> }));
// SHIELD: Edge WAF sub-tabs — the real settings form (its fetch is mocked), so its tabs and ?wafTab= are exercised here.
jest.mock("@/components/(playground)/security/rules/security-rules", () => ({ __esModule: true, default: () => <div data-testid="security-rules" /> }));
jest.mock("@/components/(playground)/ai-defense-rogue/ai-defense-panel", () => ({ __esModule: true, default: () => <div data-testid="ai-defense" /> }));
jest.mock("@/features/module-access", () => ({ useModuleAccess: () => ({ lockedModuleForApi: () => null }) }));
jest.mock("@/components/(playground)/waf-rasp/edge-status", () => ({ __esModule: true, default: () => <div data-testid="edge-status" /> }));
// SHIELD: Edge instances page — the selected tab reaches the settings component.
jest.mock("@/components/(playground)/collector/edge-settings", () => ({ __esModule: true, default: ({ tab }: { tab?: string }) => <div data-testid="edge-settings">{tab}</div> }));
// SHIELD: Protection settings sub-tabs — the RASP section's tab, app and unsaved edits reach the page (rasp-tab and protection-settings-tabs tests cover the tabs themselves).
jest.mock("@/components/(playground)/waf-rasp/rasp-tab", () => {
	const { useUnsavedForm } = jest.requireActual("@/components/(playground)/security/rules/unsaved-changes");
	const { useState } = jest.requireActual("react");
	type P = { app: string; ruleDraft?: { route?: string; attack?: string }; tab?: string; onSelectTab?: (t: string) => void; onSelectApp: (a: string) => void };
	return {
		__esModule: true,
		default: function RaspTab({ app, ruleDraft, tab, onSelectTab, onSelectApp }: P) {
			const [dirty, setDirty] = useState(false);
			useUnsavedForm("rasp-app", { label: "app", dirty, save: () => undefined, discard: () => setDirty(false) });
			return (
				<div>
					<div data-testid="rasp-tab">{`${app}|${ruleDraft?.route ?? ""}|${ruleDraft?.attack ?? ""}`}</div>
					<div data-testid="rasp-subtab">{tab}</div>
					<button onClick={() => onSelectTab?.("defaults")}>rasp defaults tab</button>
					<button onClick={() => onSelectTab?.("overview")}>rasp overview tab</button>
					<button
						onClick={() => {
							onSelectApp("");
							onSelectTab?.("defaults");
						}}
					>
						defaults for all apps
					</button>
					<button onClick={() => setDirty(true)}>edit rasp</button>
				</div>
			);
		},
	};
});

jest.mock("@/components/(playground)/response-rules/response-rules", () => ({ __esModule: true, default: ({ sections }: { sections?: string[] }) => <div data-testid="response-rules">{(sections ?? []).join(",")}</div> }));
jest.mock("@/components/(playground)/security/rules/defend-panel", () => ({ __esModule: true, default: () => <div data-testid="defend-panel" /> }));
jest.mock("@/components/(playground)/security/rules/rules-settings", () => ({ __esModule: true, default: () => <div data-testid="rules-settings" /> }));
jest.mock("@/components/(playground)/security/rules/our-networks", () => ({ __esModule: true, default: () => <div data-testid="our-networks" /> }));
// SHIELD: Edge firewall rules — the Edge firewall and Honeypots sections' own cards (tested on their own).
jest.mock("@/components/(playground)/security/rules/edge-ip-sets", () => ({ __esModule: true, default: () => <div data-testid="edge-ip-sets" /> }));
jest.mock("@/components/(playground)/collector/edge-firewall-settings", () => ({ __esModule: true, default: () => <div data-testid="edge-listeners" /> }));
jest.mock("@/components/(playground)/collector/edge-honeypots", () => ({ __esModule: true, default: () => <div data-testid="edge-honeypots" /> }));
const mockApi = jest.fn(async (..._a: unknown[]) => ({ ok: true, status: 200, data: { canManage: true, changeControl: { frozen: false } } }));
jest.mock("@/components/(playground)/security/rules/rule-text", () => ({ api: (...a: unknown[]) => mockApi(...a) }));
const mockRedirect = jest.fn((to: string) => {
	throw new Error(`redirect:${to}`);
});
jest.mock("next/navigation", () => ({
	useRouter: () => ({ replace }),
	usePathname: () => "/here",
	useSearchParams: () => new URLSearchParams(search),
	redirect: (to: string) => mockRedirect(to),
}));

import WafEventsPage from "@/app/(playground)/security/waf/page";
import ProtectionEventsPage from "@/app/(playground)/security/events/page";
import WafRulesPage from "@/app/(playground)/security/waf/rules/page";
import EdgeInstancesPage from "@/app/(playground)/security/waf/edge/page";
import RaspRulesPage from "@/app/(playground)/security/rasp/rules/page";
import ProtectionSettings from "@/components/(playground)/security/rules/protection-settings";
import WafRaspPage from "@/app/(playground)/waf-rasp/page";
import SecurityRulesPage from "@/app/(playground)/security/rules/page";

const m = getMessage();

beforeEach(() => {
	replace.mockReset();
	search = "";
});

describe("the WAF pages", () => {
	// SHIELD: security consolidation — WAF events are the Edge WAF layer of App protection → Events.
	it("shows the Edge's events alone, without the Tetragon switch, on Events", async () => {
		render(<ProtectionEventsPage />);
		expect(screen.getByRole("heading", { name: m.PEV_PAGE_TITLE })).toBeInTheDocument();
		expect(screen.getByTestId("runtime-events")).toHaveTextContent("waf");
		expect(screen.getByRole("button", { name: m.PEV_LAYER_LABELS.waf })).toHaveAttribute("aria-pressed", "true");
		await expect(WafEventsPage({ searchParams: Promise.resolve({ route: "api", layer: "x" }) })).rejects.toThrow("redirect:/security/events?route=api");
	});

	it("Rules & setup leads to the Edge WAF section of Protection settings, query kept", async () => {
		await expect(WafRulesPage({ searchParams: Promise.resolve({ route: "api" }) })).rejects.toThrow("redirect:/security/rules?tab=settings&section=waf&route=api");
	});

	it("holds the instances on Edge instances", () => {
		render(<EdgeInstancesPage />);
		expect(screen.getByRole("heading", { name: m.EDGE_INSTANCES_PAGE_TITLE })).toBeInTheDocument();
		for (const id of ["edge-status", "edge-settings"]) expect(screen.getByTestId(id)).toBeInTheDocument();
	});

	// SHIELD: Edge instances page — tabs kept in ?tab=, Instances by default.
	it("opens Instances by default and keeps the selected tab in ?tab=", () => {
		render(<EdgeInstancesPage />);
		const tabs = within(screen.getByRole("tablist", { name: m.EDGE_PAGE_TABS_LABEL })).getAllByRole("tab");
		expect(tabs.map((t) => t.textContent)).toEqual(Object.values(m.EDGE_PAGE_TAB_LABELS));
		expect(screen.getByRole("tab", { name: m.EDGE_PAGE_TAB_LABELS.instances })).toHaveAttribute("aria-selected", "true");
		expect(screen.getByTestId("edge-settings")).toHaveTextContent("instances");
		fireEvent.click(screen.getByRole("tab", { name: m.EDGE_PAGE_TAB_LABELS.tokens }));
		expect(replace).toHaveBeenLastCalledWith("/here?tab=tokens", { scroll: false });
	});

	it("opens the tab ?tab= names, and drops ?tab= for Instances", () => {
		search = "tab=firewall";
		render(<EdgeInstancesPage />);
		expect(screen.getByRole("tab", { name: m.EDGE_PAGE_TAB_LABELS.firewall })).toHaveAttribute("aria-selected", "true");
		expect(screen.getByTestId("edge-settings")).toHaveTextContent("firewall");
		fireEvent.click(screen.getByRole("tab", { name: m.EDGE_PAGE_TAB_LABELS.instances }));
		expect(replace).toHaveBeenLastCalledWith("/here", { scroll: false });
	});
});

describe("RASP rules & setup", () => {
	it("leads to the RASP section with the app and the rule a detection started", async () => {
		await expect(RaspRulesPage({ searchParams: Promise.resolve({ app: "shop", ruleRoute: "/cart", ruleAttack: "sqli" }) })).rejects.toThrow(
			"redirect:/security/rules?tab=settings&section=rasp&app=shop&ruleRoute=%2Fcart&ruleAttack=sqli"
		);
	});

	it("a drafted expression opens on the Rules tab, where the rule is made", async () => {
		await expect(RaspRulesPage({ searchParams: Promise.resolve({ app: "shop", draftExpr: "path == '/x'", draftAction: "block" }) })).rejects.toThrow(
			"redirect:/security/rules?app=shop&draftExpr=path+%3D%3D+%27%2Fx%27&draftAction=block"
		);
	});
});

describe("Protection settings", () => {
	// SHIELD: settings sub-menu — one section at a time, every section in the grouped menu.
	const show = (section: Parameters<typeof ProtectionSettings>[0]["section"]) => render(<ProtectionSettings section={section} app="shop" ruleDraft={{ route: "/cart", attack: "sqli" }} onSelectApp={jest.fn()} />);

	it("lists every section in the menu, says they are defaults, and opens the Edge WAF section by default", () => {
		const onSelectSection = jest.fn();
		render(<ProtectionSettings section={null} app={null} ruleDraft={{}} onSelectApp={jest.fn()} onSelectSection={onSelectSection} />);
		expect(screen.getByText(m.SR_SETTINGS_DEFAULTS_NOTE)).toBeInTheDocument();
		const menu = screen.getByRole("navigation", { name: m.SR_SETTINGS_SECTIONS_LABEL });
		for (const label of [...(["waf", "rasp", "edge_firewall", "responses", "layers"] as const).map((s) => m.SR_SETTINGS_SECTION_LABELS[s]), m.OURNET_SECTION, m.CRAWL_SETTINGS_TITLE, m.HPC_TITLE]) {
			expect(within(menu).getByRole("button", { name: label })).toBeInTheDocument();
		}
		expect(within(menu).getByRole("button", { name: m.SR_SETTINGS_SECTION_LABELS.waf })).toHaveAttribute("aria-current", "page");
		// SHIELD: Edge WAF sub-tabs — Overview first: setup, the route summary and the AI app checks.
		expect(screen.getByRole("tab", { name: m.EDGE_WAF_TAB_LABELS.overview })).toHaveAttribute("aria-selected", "true");
		for (const id of ["waf-status", "ai-checks"]) expect(screen.getByTestId(id)).toBeInTheDocument();
		expect(screen.queryByTestId("rasp-tab")).not.toBeInTheDocument();
		fireEvent.click(within(menu).getByRole("button", { name: m.HPC_TITLE }));
		expect(onSelectSection).toHaveBeenCalledWith("honeypots");
	});

	it("shows each section's own parts when it is chosen", async () => {
		show("rasp");
		expect(screen.getByTestId("rasp-tab")).toHaveTextContent("shop|/cart|sqli");
		expect(screen.queryByTestId("waf-status")).not.toBeInTheDocument();
		cleanup();
		show("responses");
		expect(screen.getByTestId("response-rules")).toHaveTextContent("safety,allow,ai");
		cleanup();
		show("layers");
		expect(await screen.findByTestId("rules-settings")).toBeInTheDocument();
		expect(screen.getByTestId("defend-panel")).toBeInTheDocument();
		cleanup();
		show("networks");
		expect(screen.getByRole("heading", { name: m.OURNET_SECTION })).toBeInTheDocument();
		expect(screen.getByTestId("our-networks")).toBeInTheDocument();
		cleanup();
		show("crawlers");
		expect(screen.getByTestId("crawler-settings")).toBeInTheDocument();
		cleanup();
		show("edge_firewall");
		for (const id of ["edge-ip-sets", "edge-listeners"]) expect(screen.getByTestId(id)).toBeInTheDocument();
		cleanup();
		show("honeypots");
		expect(screen.getByRole("heading", { name: m.HPC_TITLE })).toBeInTheDocument();
		expect(screen.getByTestId("honeypot-controls")).toBeInTheDocument();
	});

	// SHIELD: Edge WAF sub-tabs — the tab comes from the page (?wafTab=), and a click asks the page to change it.
	it("opens the Edge WAF tab it is given and asks for another on a click", () => {
		const onSelectWafTab = jest.fn();
		render(<ProtectionSettings section="waf" app={null} ruleDraft={{}} onSelectApp={jest.fn()} wafTab="packs" onSelectWafTab={onSelectWafTab} />);
		expect(screen.getByRole("tab", { name: m.EDGE_WAF_TAB_LABELS.packs })).toHaveAttribute("aria-selected", "true");
		expect(screen.queryByTestId("waf-status")).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("tab", { name: m.EDGE_WAF_TAB_LABELS.bots }));
		expect(onSelectWafTab).toHaveBeenCalledWith("bots");
	});

	it("shows the Edge WAF settings read-only to someone who may not manage Edge", async () => {
		mockApi.mockResolvedValueOnce({ ok: true, status: 200, data: { canManage: false, canManageThreshold: false, changeControl: { frozen: false } } } as never);
		render(<ProtectionSettings section="waf" app={null} ruleDraft={{}} onSelectApp={jest.fn()} wafTab="defaults" />);
		expect(await screen.findByText(m.EDGE_WAF_READ_ONLY)).toBeInTheDocument();
		expect(screen.getByLabelText(m.EDGE_WAF_MODE, { selector: "#edge-waf-defaults-mode" })).toBeDisabled();
	});

	it("says so, with a retry, when the layer settings cannot be read", async () => {
		mockApi.mockResolvedValueOnce({ ok: false, status: 500, err: "boom" } as never);
		render(<ProtectionSettings section="layers" app={null} ruleDraft={{}} onSelectApp={jest.fn()} />);
		expect(await screen.findByText("boom")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: m.SR_RETRY })).toBeInTheDocument();
	});
});

// SHIELD: Edge WAF sub-tabs — the Rules page keeps the Edge WAF tab in ?wafTab= (absent: Overview).
describe("the Edge WAF tab in the address", () => {
	it("opens the tab ?wafTab= names, and an unknown one as Overview", () => {
		search = "tab=settings&section=waf&wafTab=threats";
		render(<SecurityRulesPage />);
		expect(screen.getByRole("tab", { name: m.EDGE_WAF_TAB_LABELS.threats })).toHaveAttribute("aria-selected", "true");
		cleanup();
		search = "tab=settings&section=waf&wafTab=nope";
		render(<SecurityRulesPage />);
		expect(screen.getByRole("tab", { name: m.EDGE_WAF_TAB_LABELS.overview })).toHaveAttribute("aria-selected", "true");
	});

	it("writes the tab to the address, drops it for Overview and when another section opens", () => {
		search = "tab=settings&section=waf&app=shop";
		render(<SecurityRulesPage />);
		fireEvent.click(screen.getByRole("tab", { name: m.EDGE_WAF_TAB_LABELS.routes }));
		expect(replace).toHaveBeenLastCalledWith("/here?tab=settings&section=waf&app=shop&wafTab=routes", { scroll: false });
		cleanup();
		search = "tab=settings&section=waf&wafTab=routes";
		render(<SecurityRulesPage />);
		fireEvent.click(screen.getByRole("tab", { name: m.EDGE_WAF_TAB_LABELS.overview }));
		expect(replace).toHaveBeenLastCalledWith("/here?tab=settings&section=waf", { scroll: false });
		const menu = screen.getByRole("navigation", { name: m.SR_SETTINGS_SECTIONS_LABEL });
		fireEvent.click(within(menu).getByRole("button", { name: m.SR_SETTINGS_SECTION_LABELS.rasp }));
		expect(replace).toHaveBeenLastCalledWith("/here?tab=settings&section=rasp", { scroll: false });
	});
});

// SHIELD: Protection settings sub-tabs — RASP, Honeypots and "Defend, defaults and network" keep their tab in ?<section>Tab=.
describe("the other sections' tabs in the address", () => {
	const page = (q: string) => {
		search = q;
		return render(<SecurityRulesPage />);
	};
	const subtab = () => screen.getByTestId("rasp-subtab").textContent;

	it("opens RASP on the tab ?raspTab= names, else on what the link carries", () => {
		const cases: [string, string][] = [
			["tab=settings&section=rasp", "overview"],
			["tab=settings&section=rasp&app=shop", "app"],
			["tab=settings&section=rasp&app=shop&ruleRoute=%2Fcart", "rules"],
			["tab=settings&section=rasp&app=shop&raspTab=defaults", "defaults"],
			["tab=settings&section=rasp&raspTab=nope", "overview"],
		];
		for (const [q, want] of cases) {
			page(q);
			expect(subtab()).toBe(want);
			cleanup();
		}
	});

	it("writes the RASP tab, leaving it out when it is the link's own, and builds an app change and a tab change on each other", () => {
		page("tab=settings&section=rasp&app=shop");
		fireEvent.click(screen.getByRole("button", { name: "rasp defaults tab" }));
		expect(replace).toHaveBeenLastCalledWith("/here?tab=settings&section=rasp&app=shop&raspTab=defaults", { scroll: false });
		cleanup();
		page("tab=settings&section=rasp&raspTab=defaults");
		fireEvent.click(screen.getByRole("button", { name: "rasp overview tab" }));
		expect(replace).toHaveBeenLastCalledWith("/here?tab=settings&section=rasp", { scroll: false });
		cleanup();
		page("tab=settings&section=rasp&app=shop");
		fireEvent.click(screen.getByRole("button", { name: "defaults for all apps" }));
		expect(replace).toHaveBeenLastCalledWith("/here?tab=settings&section=rasp&raspTab=defaults", { scroll: false });
	});

	it("opens Honeypots and Defend, defaults and network on their named tab, and drops the parameter for the first", () => {
		page("tab=settings&section=honeypots&honeypotsTab=traps");
		expect(screen.getByRole("tab", { name: m.SR_HONEYPOTS_TAB_LABELS.traps })).toHaveAttribute("aria-selected", "true");
		fireEvent.click(screen.getByRole("tab", { name: m.SR_HONEYPOTS_TAB_LABELS.activity }));
		expect(replace).toHaveBeenLastCalledWith("/here?tab=settings&section=honeypots", { scroll: false });
		cleanup();
		page("tab=settings&section=layers&layersTab=network");
		expect(screen.getByRole("tab", { name: m.SR_LAYERS_TAB_LABELS.network })).toHaveAttribute("aria-selected", "true");
		fireEvent.click(screen.getByRole("tab", { name: m.SR_LAYERS_TAB_LABELS.rasp }));
		expect(replace).toHaveBeenLastCalledWith("/here?tab=settings&section=layers&layersTab=rasp", { scroll: false });
		cleanup();
		page("tab=settings&section=layers&layersTab=nope");
		expect(screen.getByRole("tab", { name: m.SR_LAYERS_TAB_LABELS.defend })).toHaveAttribute("aria-selected", "true");
	});

	it("drops every section's tab when another section or page tab opens", () => {
		page("tab=settings&section=layers&layersTab=network&raspTab=defaults&honeypotsTab=traps&wafTab=routes");
		fireEvent.click(within(screen.getByRole("navigation", { name: m.SR_SETTINGS_SECTIONS_LABEL })).getByRole("button", { name: m.HPC_TITLE }));
		expect(replace).toHaveBeenLastCalledWith("/here?tab=settings&section=honeypots", { scroll: false });
		cleanup();
		page("tab=settings&section=layers&layersTab=network");
		fireEvent.click(screen.getByRole("tab", { name: m.SR_HUB_TAB_LABELS.rules }));
		expect(replace).toHaveBeenLastCalledWith("/here", { scroll: false });
	});

	it("asks before leaving Protection settings with unsaved edits", () => {
		const confirm = jest.spyOn(window, "confirm").mockReturnValue(false);
		page("tab=settings&section=rasp&app=shop");
		fireEvent.click(screen.getByRole("button", { name: "edit rasp" }));
		fireEvent.click(screen.getByRole("tab", { name: m.SR_HUB_TAB_LABELS.rules }));
		expect(confirm).toHaveBeenCalledWith(m.SR_UNSAVED_CONFIRM);
		expect(replace).not.toHaveBeenCalled();
		fireEvent.click(within(screen.getByRole("navigation", { name: m.SR_SETTINGS_SECTIONS_LABEL })).getByRole("button", { name: m.HPC_TITLE }));
		expect(replace).not.toHaveBeenCalled();
		confirm.mockReturnValue(true);
		fireEvent.click(screen.getByRole("tab", { name: m.SR_HUB_TAB_LABELS.rules }));
		expect(replace).toHaveBeenLastCalledWith("/here?app=shop", { scroll: false });
		confirm.mockRestore();
	});
});

describe("the protection overview", () => {
	it("is the overview, with no tabs of its own", () => {
		render(<WafRaspPage />);
		expect(screen.getByRole("heading", { name: m.PROTECTION_OVERVIEW_TITLE })).toBeInTheDocument();
		expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
		expect(replace).not.toHaveBeenCalled();
	});

	it("sends an old tab link on to the page that holds it", () => {
		search = "tab=rasp&app=shop";
		render(<WafRaspPage />);
		expect(replace).toHaveBeenCalledWith("/security/rules?tab=settings&section=rasp&app=shop");
		expect(screen.queryByRole("heading", { name: m.PROTECTION_OVERVIEW_TITLE })).not.toBeInTheDocument();
	});
});
