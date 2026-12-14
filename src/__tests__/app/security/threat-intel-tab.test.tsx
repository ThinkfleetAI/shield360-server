/**
 * @jest-environment jsdom
 *
 * SHIELD: threat intel in Rules — /security/threat-intel is the Threat intel
 * tab of Security → Rules: the old address redirects there with its query
 * (its ?tab= becomes the tab's ?section=), the tab keeps the page's
 * policies.read gate, and every link to it lands on the tab.
 */
import { render, screen } from "@testing-library/react";
import getMessage from "@/constants/messages";

const redirect = jest.fn((url: string) => {
	throw new Error(`NEXT_REDIRECT ${url}`);
});
jest.mock("next/navigation", () => ({ redirect: (url: string) => redirect(url) }));
jest.mock("@/components/rbac/feature-access", () => ({
	__esModule: true,
	default: ({ access, requireProject, children }: { access: string; requireProject?: boolean; children: React.ReactNode }) => (
		<div data-testid={`gate-${access}${requireProject ? "-project" : ""}`}>{children}</div>
	),
}));
jest.mock("@/components/(playground)/security/automation/threat-intel", () => ({
	__esModule: true,
	default: ({ section, feed }: { section: string | null; feed: string | null }) => <div data-testid="threat-intel" data-section={section ?? ""} data-feed={feed ?? ""} />,
}));
jest.mock("@/components/(playground)/demo/demo-gate", () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
jest.mock("@/components/(playground)/rule-engine/header", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/rule-engine/detections/workspace", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/compliance/ai-usage-policy", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/compliance/openshell", () => ({ __esModule: true, default: () => null }));
jest.mock("posthog-js/react", () => ({ usePostHog: () => null }));

import ThreatIntelPage from "@/app/(playground)/security/threat-intel/page";
import FoldedRulesTab from "@/components/(playground)/security/rules/folded-tabs";
import { threatIntelRedirect } from "@/lib/security/rules/legacy-pages";
import { threatIntelHref } from "@/lib/security/rules/view";
import { JOURNEY_DEFINITIONS } from "@/lib/security/journey/shared";
import { WORKSPACE_MENUS } from "@/constants/workspace-menus";
import { SIDEBAR_ITEMS_V2 } from "@/constants/sidebar-v2";
import { THREAT_INTEL_PATH } from "@/lib/security/automation/links";

const m = getMessage();

describe("the old Threat intel address", () => {
	it("redirects to the Rules page's Threat intel tab, query kept", async () => {
		await expect(ThreatIntelPage({ searchParams: Promise.resolve({ tab: "indicators", q: "1.2.3.4" }) })).rejects.toThrow("NEXT_REDIRECT /security/rules?tab=threat_intel&section=indicators&q=1.2.3.4");
		await expect(ThreatIntelPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("NEXT_REDIRECT /security/rules?tab=threat_intel");
	});

	it("maps the old ?tab= to a part, drops an unknown one and keeps repeated keys", () => {
		expect(threatIntelRedirect({ tab: "matches" })).toBe("/security/rules?tab=threat_intel&section=matches");
		expect(threatIntelRedirect({ tab: "feeds", feed: "f1" })).toBe("/security/rules?tab=threat_intel&section=feeds&feed=f1");
		expect(threatIntelRedirect({ tab: "rules", a: ["1", "2"] })).toBe("/security/rules?tab=threat_intel&a=1&a=2");
	});

	it("is linked nowhere any more: menus, the journey and alerts use the tab", () => {
		expect(threatIntelHref()).toBe("/security/rules?tab=threat_intel");
		expect(threatIntelHref({ section: "matches" })).toBe("/security/rules?tab=threat_intel&section=matches");
		expect(threatIntelHref({ feed: "f1" })).toBe("/security/rules?tab=threat_intel&section=feeds&feed=f1");
		expect(JOURNEY_DEFINITIONS.find((i) => i.id === "detection.threat_intel")?.href).toBe(threatIntelHref());
		const menus = JSON.stringify(WORKSPACE_MENUS) + JSON.stringify(SIDEBAR_ITEMS_V2.map((s) => JSON.stringify(s, (k, v) => (k === "icon" ? undefined : v))));
		expect(menus).not.toContain(THREAT_INTEL_PATH);
	});
});

describe("the Threat intel tab", () => {
	it("keeps the old page's policies.read gate and passes the part and feed", () => {
		render(<FoldedRulesTab tab="threat_intel" threatIntel={{ section: "feeds", feed: "f1" }} />);
		const tab = screen.getByTestId("threat-intel");
		expect(screen.getByTestId("gate-policies.read-project")).toContainElement(tab);
		expect(tab).toHaveAttribute("data-section", "feeds");
		expect(tab).toHaveAttribute("data-feed", "f1");
		expect(screen.getByText(m.SR_FOLDED_TAB_PURPOSE.threat_intel)).toBeInTheDocument();
	});
});
