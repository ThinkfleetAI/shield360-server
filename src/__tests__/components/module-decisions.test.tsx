/** @jest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import {
	EnterpriseFeatureAccessProvider,
	EnterpriseFeatureRouteGate,
} from "@/components/enterprise-feature-access-provider";
import { CrossModulePanel } from "@/components/module-teaser";
import { SPAN_DETAIL_API, SpanDetailSheet } from "@/components/(playground)/traffic/span-rows";
import { useIsNavLinkLocked } from "@/features/nav-locks";
import { moduleAccessOf } from "@/lib/modules/access";
import type { ModuleAccessSnapshot } from "@/lib/modules/snapshot";

// SHIELD: product modules — the 2026-10 decisions on screen: Personal's
// read-only Security discovery view, legal holds shown without Compliance,
// seat warnings for owners and admins, and a teaser in place of a panel that
// reads another module's data.

const mockPath = { value: "/visibility" };
jest.mock("next/navigation", () => ({ usePathname: () => mockPath.value }));
jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

const personal = (over: Partial<ModuleAccessSnapshot> = {}): ModuleAccessSnapshot => ({
	enforced: true,
	granted: ["developer"],
	channel: "hosted",
	auditor: false,
	grants: [],
	discover: ["security"],
	seatWarnings: [],
	...over,
});

const wrap = (modules: ModuleAccessSnapshot | undefined, children: React.ReactNode) => (
	<EnterpriseFeatureAccessProvider snapshot={{ accounts: [], selectedAccountId: "", accessByAccountId: {}, ...(modules ? { modules } : {}) }}>
		{children}
	</EnterpriseFeatureAccessProvider>
);

function NavProbe({ link }: { link: string }) {
	return <p data-testid={link}>{useIsNavLinkLocked(link) ? "locked" : "open"}</p>;
}

beforeEach(() => {
	try {
		window.sessionStorage.clear();
	} catch {
		// jsdom always has it
	}
});

describe("Personal's read-only Security discovery view (decision 1)", () => {
	it.each(["/visibility", "/visibility/people", "/visibility/computers", "/visibility/person", "/visibility/computer", "/visibility/ai-accounts"])(
		"opens %s read-only, with the upsell banner",
		(path) => {
			mockPath.value = path;
			render(wrap(personal(), <EnterpriseFeatureRouteGate><p>page</p></EnterpriseFeatureRouteGate>));
			expect(screen.getByText("page")).toBeTruthy();
			const banner = screen.getByTestId("module-read-only-banner");
			expect(banner.getAttribute("data-module")).toBe("security");
			expect(banner.textContent).toContain("Security discovery: read-only");
			expect(screen.getByText("Add Security").getAttribute("href")).toBe("/settings/billing");
		}
	);

	it.each([
		"/compliance/policies",
		"/settings/ai-accounts",
		"/agent-access",
		"/settings/integrations/siem",
		"/rule-engine",
		"/compliance/data-protection",
		"/traffic",
	])("keeps %s locked with the upgrade panel", (path) => {
		mockPath.value = path;
		render(wrap(personal(), <EnterpriseFeatureRouteGate><p>page</p></EnterpriseFeatureRouteGate>));
		expect(screen.queryByText("page")).toBeNull();
		expect(screen.getByTestId("module-upgrade-panel").getAttribute("data-module")).toBe("security");
	});

	it("leaves the discovery links unlocked in the sidebar, and the rest locked", () => {
		render(wrap(personal(), <><NavProbe link="/visibility/people" /><NavProbe link="/compliance/policies" /></>));
		expect(screen.getByTestId("/visibility/people").textContent).toBe("open");
		expect(screen.getByTestId("/compliance/policies").textContent).toBe("locked");
	});

	it("shows no banner where Security is held, and no discovery for an Auditor", () => {
		mockPath.value = "/visibility";
		const { unmount } = render(wrap(personal({ granted: ["developer", "security"], discover: [] }), <EnterpriseFeatureRouteGate><p>page</p></EnterpriseFeatureRouteGate>));
		expect(screen.queryByTestId("module-read-only-banner")).toBeNull();
		unmount();
		render(wrap(personal({ granted: ["compliance"], discover: [], auditor: true }), <EnterpriseFeatureRouteGate><p>page</p></EnterpriseFeatureRouteGate>));
		expect(screen.queryByText("page")).toBeNull();
	});

	it("tells the client which API reads the tier opens", () => {
		const access = moduleAccessOf(personal());
		expect(access.lockedModuleForApi("/api/visibility/summary")).toBeNull();
		expect(access.lockedModuleForApi("/api/visibility/roster")).toBeNull();
		expect(access.lockedModuleForApi("/api/visibility/ai-accounts/reveal")).toBe("security");
		expect(access.lockedModuleForApi("/api/governance/approved-models", "GET")).toBe("security");
		expect(access.lockedModuleForApi("/api/visibility/spend-report")).toBe("finance");
		expect(access.lockedModuleForApi("/api/prompt", "GET")).toBeNull();
		expect(access.lockedModuleForApi("/api/guard/check")).toBeNull();
	});
});

describe("legal holds without Compliance (decision 5)", () => {
	it("shows the page with a banner saying placing a hold needs Compliance", () => {
		mockPath.value = "/compliance/legal-holds";
		render(wrap(personal(), <EnterpriseFeatureRouteGate><p>holds</p></EnterpriseFeatureRouteGate>));
		expect(screen.getByText("holds")).toBeTruthy();
		const banner = screen.getByTestId("module-read-only-banner");
		expect(banner.getAttribute("data-module")).toBe("compliance");
		expect(banner.textContent).toContain("Placing a new hold is part of Compliance");
	});

	it("still locks the rest of Compliance", () => {
		mockPath.value = "/compliance/controls";
		render(wrap(personal(), <EnterpriseFeatureRouteGate><p>controls</p></EnterpriseFeatureRouteGate>));
		expect(screen.queryByText("controls")).toBeNull();
	});

	it("lets the client view, export and release, but not place or preserve", () => {
		const access = moduleAccessOf(personal());
		expect(access.lockedModuleForApi("/api/compliance/legal-holds", "GET")).toBeNull();
		expect(access.lockedModuleForApi("/api/compliance/legal-holds/h1/release", "POST")).toBeNull();
		expect(access.lockedModuleForApi("/api/compliance/legal-holds/h1/export", "POST")).toBeNull();
		expect(access.lockedModuleForApi("/api/compliance/legal-holds", "POST")).toBe("compliance");
		expect(access.lockedModuleForApi("/api/compliance/legal-holds/h1/preserve", "POST")).toBe("compliance");
	});
});

describe("seat warnings for owners and admins (decision 4)", () => {
	it("shows a dismissible banner when a module is over its seats, and keeps the page", () => {
		mockPath.value = "/costs";
		const modules = personal({ granted: ["developer", "finance"], seatWarnings: [{ module: "finance", seats: 250, used: 312 }] });
		render(wrap(modules, <EnterpriseFeatureRouteGate><p>costs</p></EnterpriseFeatureRouteGate>));
		expect(screen.getByText("costs")).toBeTruthy();
		const banner = screen.getByTestId("module-seat-banner");
		expect(banner.textContent).toContain("Finance: 312 monitored, 250 paid for.");
		expect(banner.textContent).toContain("Everything keeps working");
		fireEvent.click(screen.getByLabelText("Dismiss"));
		expect(screen.queryByTestId("module-seat-banner")).toBeNull();
	});

	it("shows nothing without warnings, or where modules are not sold", () => {
		mockPath.value = "/costs";
		render(wrap(personal({ granted: ["developer", "finance"] }), <EnterpriseFeatureRouteGate><p>costs</p></EnterpriseFeatureRouteGate>));
		expect(screen.queryByTestId("module-seat-banner")).toBeNull();
		expect(moduleAccessOf({ ...personal(), enforced: false, seatWarnings: [{ module: "finance", seats: 1, used: 2 }] }).seatWarnings).toEqual([]);
	});
});

describe("cross-module panels (decision 6)", () => {
	const fetches = jest.fn();
	function SpendPanel() {
		fetches();
		return <p>spend numbers</p>;
	}

	beforeEach(() => fetches.mockClear());

	it("shows the teaser, and never mounts the panel, without the module", () => {
		render(wrap(personal(), <CrossModulePanel api="/api/visibility/vendor-spend" what="spend"><SpendPanel /></CrossModulePanel>));
		expect(screen.queryByText("spend numbers")).toBeNull();
		expect(fetches).not.toHaveBeenCalled();
		const teaser = screen.getByTestId("module-teaser");
		expect(teaser.getAttribute("data-module")).toBe("finance");
		expect(teaser.textContent).toContain("Add Finance to see spend");
	});

	it("shows the panel with the module, or where modules are not sold", () => {
		const { unmount } = render(wrap(personal({ granted: ["developer", "finance"] }), <CrossModulePanel api="/api/visibility/vendor-spend" what="spend"><SpendPanel /></CrossModulePanel>));
		expect(screen.getByText("spend numbers")).toBeTruthy();
		unmount();
		render(wrap(undefined, <CrossModulePanel api="/api/visibility/vendor-spend" what="spend"><SpendPanel /></CrossModulePanel>));
		expect(screen.getByText("spend numbers")).toBeTruthy();
	});

	it("can show nothing instead, where a teaser on the same page already says it", () => {
		render(wrap(personal(), <CrossModulePanel api="/api/visibility/vendor-spend" what="spend" fallback={null}><SpendPanel /></CrossModulePanel>));
		expect(screen.queryByTestId("module-teaser")).toBeNull();
		expect(fetches).not.toHaveBeenCalled();
	});

	it("shows 'Add Developer to see coding-agent detail' in place of a coding agent's tabs on a Security page", () => {
		const security = personal({ granted: ["security"], discover: [] });
		render(wrap(security, <CrossModulePanel api="/api/coding-agents/sessions" what="coding_agent"><SpendPanel /></CrossModulePanel>));
		expect(fetches).not.toHaveBeenCalled();
		const teaser = screen.getByTestId("module-teaser");
		expect(teaser.getAttribute("data-module")).toBe("developer");
		expect(teaser.textContent).toContain("Add Developer to see coding-agent detail");
	});

	it("opens the traffic map's span sheet on a teaser without Observability", () => {
		render(wrap(personal({ granted: ["security"], discover: [] }), <SpanDetailSheet spanId="span-1" onClose={() => {}} />));
		const teaser = screen.getByTestId("module-teaser");
		expect(teaser.getAttribute("data-module")).toBe("observability");
		expect(teaser.textContent).toContain("Add App observability to see the span behind it");
	});

	it("lets the span sheet read telemetry where Developer (which brings Observability) or Observability is held", () => {
		expect(moduleAccessOf(personal({ granted: ["developer", "security"] })).lockedModuleForApi(SPAN_DETAIL_API, "GET")).toBeNull();
		expect(moduleAccessOf(personal({ granted: ["observability", "security"] })).lockedModuleForApi(SPAN_DETAIL_API, "GET")).toBeNull();
		expect(moduleAccessOf(personal({ granted: ["security"] })).lockedModuleForApi(SPAN_DETAIL_API, "GET")).toBe("observability");
	});

	it("never gates Rex's read of the model providers (core)", () => {
		const access = moduleAccessOf(personal({ granted: ["security"], discover: [] }));
		expect(access.lockedModuleForApi("/api/openground/providers", "GET")).toBeNull();
		expect(access.lockedModuleForApi("/api/openground/providers", "PUT")).toBe("observability");
	});

	it("opens a discovery read without Security, so Visibility panels on other pages still show", () => {
		render(wrap(personal(), <CrossModulePanel api="/api/visibility/drilldown" what="drilldown"><SpendPanel /></CrossModulePanel>));
		expect(screen.getByText("spend numbers")).toBeTruthy();
	});
});
