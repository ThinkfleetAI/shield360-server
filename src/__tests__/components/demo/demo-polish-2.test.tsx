/**
 * @jest-environment jsdom
 *
 * SHIELD: demo polish, second pass — pages the demo leaves out say so when
 * opened directly and drop out of the navigation and Home's links; the GPU
 * and Vector DB boards drop out of its dashboard list; long chart labels fit.
 */
import { render, screen } from "@testing-library/react";
import DemoGate, { type DemoFeature } from "@/components/(playground)/demo/demo-gate";
import { DemoProvider } from "@/components/(playground)/demo/demo-banner";
import { centreLabel } from "@/components/(playground)/pie-chart-card";
import { shortTick } from "@/components/(playground)/manage-dashboard/board-creator/widgets/bar-chart-widget";
import { SIDEBAR_ITEMS_V2 } from "@/constants/sidebar-v2";
import * as en from "@/constants/messages/en";
import { isDemoHiddenDashboard } from "@/lib/demo/hidden-dashboards";
import { isDemoHiddenRoute } from "@/lib/demo/hidden-routes";

const HIDDEN: Array<[string, DemoFeature]> = [
	["/activity-provenance", "provenance"],
	["/rule-engine", "detections"],
	["/compliance/legal-holds", "legalHolds"],
	["/documents", "documents"],
	["/scanner", "scans"],
	["/agent-tests", "agentTests"],
	["/settings/integrations/siem", "siem"],
];

type Item = { link?: string; hiddenInDemo?: boolean; children?: Item[]; groups?: { children: Item[] }[] };
const flat = (items: Item[]): Item[] => items.flatMap((i) => [i, ...flat(i.children || []), ...flat((i.groups || []).flatMap((g) => g.children))]);

describe("pages left out of the demo", () => {
	it.each(HIDDEN)("%s is hidden from the demo's sidebar and from Home's links", (route) => {
		const entry = flat(SIDEBAR_ITEMS_V2 as unknown as Item[]).find((i) => i.link === route);
		// SHIELD: security consolidation — detection rules are a tab of Rules now (behind the same demo gate), no sidebar entry.
		if (route === "/rule-engine") expect(entry).toBeUndefined();
		else expect(entry?.hiddenInDemo).toBe(true);
		expect(isDemoHiddenRoute(route)).toBe(true);
		expect(isDemoHiddenRoute(`${route}?tab=x`)).toBe(true);
	});

	it("keeps the pages the demo shows", () => {
		for (const route of ["/home", "/compliance", "/compliance/legal", "/costs?tab=budgets", "/documentsx"]) expect(isDemoHiddenRoute(route)).toBe(false);
	});

	it.each(HIDDEN)("%s says it is not part of the demo when opened directly, and renders normally outside it", (_route, feature) => {
		const { unmount } = render(
			<DemoProvider snapshot={{ signUpUrl: "https://example.test/sign-up" }}>
				<DemoGate feature={feature}>
					<p>the page</p>
				</DemoGate>
			</DemoProvider>
		);
		expect(screen.getByTestId(`demo-unavailable-${feature}`)).toBeInTheDocument();
		expect(screen.queryByText("the page")).toBeNull();
		unmount();
		render(
			<DemoGate feature={feature}>
				<p>the page</p>
			</DemoGate>
		);
		expect(screen.getByText("the page")).toBeInTheDocument();
	});
});

describe("dashboards left out of the demo", () => {
	it("matches the seeded GPU and Vector DB boards by title or tag, and nothing else", () => {
		expect(isDemoHiddenDashboard({ title: "GPU dashboard", tags: "[]" })).toBe(true);
		expect(isDemoHiddenDashboard({ title: "Vector DB" })).toBe(true);
		expect(isDemoHiddenDashboard({ title: "Renamed", tags: '["gpu"]' })).toBe(true);
		expect(isDemoHiddenDashboard({ title: "Coding Agents", tags: "" })).toBe(false);
		expect(isDemoHiddenDashboard({ title: "LLM dashboard", tags: '["llm"]' })).toBe(false);
		expect(isDemoHiddenDashboard({ title: "x", tags: "not json" })).toBe(false);
	});
});

describe("chart labels that fit", () => {
	it("cuts a donut's center label to the hole, keeping short names whole", () => {
		expect(centreLabel("anthropic", 60)).toBe("anthropic");
		const cut = centreLabel("claude-sonnet-4-5-20250929", 60);
		expect(cut.endsWith("…")).toBe(true);
		expect(cut.length).toBeLessThanOrEqual(16);
		expect(cut.startsWith("claude-sonnet")).toBe(true);
	});

	it("shortens a bar chart's category labels: a URL to its last two parts, anything long with an ellipsis", () => {
		expect(shortTick("https://github.com/northwind/orders-api")).toBe("northwind/ord…");
		expect(shortTick("git.northwind-demo.example/platform/web-storefront/")).toBe("platform/web-…");
		expect(shortTick("ben.dunmore")).toBe("ben.dunmore");
		expect(shortTick("christopher.merriweather")).toBe("christopher.m…");
	});
});

describe("AI code repositories", () => {
	it("does not say no repository is connected when results from earlier walks are shown", () => {
		expect(en.AI_CODE_REPOS_DATA_ONLY(6)).toMatch(/^Results below are from earlier walks of 6 repositories\./);
		expect(en.AI_CODE_REPOS_DATA_ONLY(1)).toMatch(/^Results below are from earlier walks of 1 repository\./);
		expect(en.AI_CODE_REPOS_DATA_ONLY(6)).not.toMatch(/Connectors\.$/);
	});
});
