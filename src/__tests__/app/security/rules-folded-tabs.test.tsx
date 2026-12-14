/**
 * @jest-environment jsdom
 *
 * SHIELD: security consolidation — Security → Rules is the one Rules screen:
 * Detection rules, the AI usage policy and OpenShell are tabs of it, each
 * behind its old page's gate (none of them needed collector.read; the rules
 * engine's own tabs still do), and hidden for the free app-protection tool.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import getMessage from "@/constants/messages";

const replace = jest.fn();
let search = "";
let narrowed = false;
jest.mock("next/navigation", () => ({ useRouter: () => ({ replace }), usePathname: () => "/security/rules", useSearchParams: () => new URLSearchParams(search) }));
jest.mock("@/components/rbac/feature-access", () => ({
	__esModule: true,
	default: ({ access, children }: { access: string; children: React.ReactNode }) => <div data-testid={`gate-${access}`}>{children}</div>,
}));
jest.mock("@/features/module-access", () => ({ useModuleAccess: () => ({ lockedModuleForApi: () => (narrowed ? "security" : null) }) }));
jest.mock("@/components/(playground)/security/rules/security-rules", () => ({ __esModule: true, default: () => <div data-testid="security-rules" /> }));
jest.mock("@/components/(playground)/security/rules/protection-settings", () => ({ __esModule: true, default: () => <div data-testid="protection-settings" /> }));
jest.mock("@/components/(playground)/ai-defense-rogue/ai-defense-panel", () => ({ __esModule: true, default: () => <div data-testid="ai-defense" /> }));
jest.mock("@/components/(playground)/security/rules/folded-tabs", () => ({
	__esModule: true,
	default: ({ tab, threatIntel }: { tab: string; threatIntel?: { section: string | null; feed: string | null } }) => (
		<div data-testid="folded-tab" data-section={threatIntel?.section ?? ""} data-feed={threatIntel?.feed ?? ""}>
			{tab}
		</div>
	),
}));

import SecurityRulesPage from "@/app/(playground)/security/rules/page";

const m = getMessage();

beforeEach(() => {
	replace.mockClear();
	search = "";
	narrowed = false;
});

describe("the one Rules screen", () => {
	it("offers every rules tab, and opens each by its address", () => {
		render(<SecurityRulesPage />);
		for (const label of [m.SR_HUB_TAB_LABELS.rules, m.SR_HUB_TAB_LABELS.settings, m.SR_HUB_TAB_LABELS.detection, m.SR_HUB_TAB_LABELS.policy, m.SR_HUB_TAB_LABELS.openshell, m.SR_HUB_TAB_LABELS.threat_intel]) {
			expect(screen.getByRole("tab", { name: label })).toBeInTheDocument();
		}
		// SHIELD: one Security command center — AI Defense moved to the hub's AI containment tab.
		expect(screen.queryByRole("tab", { name: m.AIDR_TAB_LABEL })).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("tab", { name: m.SR_HUB_TAB_LABELS.policy }));
		expect(replace).toHaveBeenLastCalledWith("/security/rules?tab=policy", { scroll: false });
	});

	it.each(["detection", "policy", "openshell", "threat_intel"])("shows the %s tab without the rules engine's collector.read gate", (tab) => {
		search = `tab=${tab}`;
		render(<SecurityRulesPage />);
		expect(screen.getByTestId("folded-tab")).toHaveTextContent(tab);
		expect(screen.queryByTestId("gate-collector.read")).not.toBeInTheDocument();
		expect(screen.getByRole("tab", { name: m.SR_HUB_TAB_LABELS[tab as "policy"] })).toHaveAttribute("aria-selected", "true");
	});

	// SHIELD: threat intel in Rules — the tab opens at a part, or at one feed; anything else in ?feed= is dropped.
	it("opens the Threat intel tab at its part and its feed", () => {
		search = "tab=threat_intel&section=feeds&feed=feed_1";
		render(<SecurityRulesPage />);
		expect(screen.getByTestId("folded-tab")).toHaveAttribute("data-section", "feeds");
		expect(screen.getByTestId("folded-tab")).toHaveAttribute("data-feed", "feed_1");
		search = "tab=threat_intel&section=nope&feed=%3Cscript%3E";
		render(<SecurityRulesPage />);
		const tabs = screen.getAllByTestId("folded-tab");
		expect(tabs[1]).toHaveAttribute("data-section", "");
		expect(tabs[1]).toHaveAttribute("data-feed", "");
	});

	it("drops the Threat intel part and feed when another tab is chosen", () => {
		search = "tab=threat_intel&section=feeds&feed=feed_1";
		render(<SecurityRulesPage />);
		fireEvent.click(screen.getByRole("tab", { name: m.SR_HUB_TAB_LABELS.rules }));
		expect(replace).toHaveBeenLastCalledWith("/security/rules", { scroll: false });
	});

	// SHIELD: one Security command center — the old AI Defense tab address still works: it leads to AI containment.
	it("sends the old AI Defense tab address to the Security command center's AI containment tab", () => {
		search = "tab=defense";
		const { container } = render(<SecurityRulesPage />);
		expect(replace).toHaveBeenCalledWith("/security/ai-defense/containment", { scroll: false });
		expect(container.querySelector("[role=tablist]")).toBeNull();
		expect(screen.queryByTestId("ai-defense")).not.toBeInTheDocument();
	});

	it("keeps collector.read on the rules engine's own tabs", () => {
		render(<SecurityRulesPage />);
		expect(screen.getByTestId("gate-collector.read")).toContainElement(screen.getByTestId("security-rules"));
	});

	it("shows only Protection settings on the free app-protection tool, whatever tab is asked for", () => {
		narrowed = true;
		search = "tab=policy";
		render(<SecurityRulesPage />);
		expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([m.SR_HUB_TAB_LABELS.settings]);
		expect(screen.queryByTestId("folded-tab")).not.toBeInTheDocument();
		expect(screen.getByTestId("protection-settings")).toBeInTheDocument();
	});
});
