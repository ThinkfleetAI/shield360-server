/**
 * @jest-environment jsdom
 *
 * SHIELD: demo fixes before the 2026-10-14 demo — the weekly briefing's
 * "Write now" is read-only in the demo; tools, websites and vendors read as
 * their product names, not the collector's keys.
 */
const briefingState = { canManage: true };
jest.mock("@/components/(playground)/alerts/parts", () => ({
	useAlertsData: () => [{ state: "ready", data: { canManage: briefingState.canManage, running: false, finding: null, nextManualRunAt: null } }, jest.fn(), jest.fn()],
	alertsApi: jest.fn(),
}));
jest.mock("@/components/(playground)/analyst/finding-body", () => ({ FindingSummary: () => null }));

import { render, screen } from "@testing-library/react";
import WeeklyBriefingCard from "@/components/(playground)/analyst/weekly-briefing-card";
import { DemoProvider } from "@/components/(playground)/demo/demo-banner";
import { usageToolLabel } from "@/components/(playground)/costs/tool-label";
import getMessage from "@/constants/messages";
import { assetDisplayName, vendorName } from "@/lib/platform/governance/inventory/display";

jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/" }));

const m = getMessage();

describe("the weekly briefing's Write now", () => {
	it("is disabled with the read-only tooltip in the demo", () => {
		render(
			<DemoProvider snapshot={{ signUpUrl: "https://example.test/sign-up" }}>
				<WeeklyBriefingCard />
			</DemoProvider>
		);
		const button = screen.getByRole("button", { name: new RegExp(m.ANALYST_NARRATIVE_RUN_NOW) });
		expect(button).toHaveProperty("disabled", true);
		expect(screen.getByTestId("demo-read-only").getAttribute("title")).toBe(m.DEMO_READ_ONLY_HINT);
	});

	it("is enabled outside the demo", () => {
		render(<WeeklyBriefingCard />);
		expect(screen.getByRole("button", { name: new RegExp(m.ANALYST_NARRATIVE_RUN_NOW) })).toHaveProperty("disabled", false);
		expect(screen.queryByTestId("demo-read-only")).toBeNull();
	});
});

describe("names on screen", () => {
	it("shows the tools outside the approved list by their product names", () => {
		expect(["internal-search", "openrouter", "python3", "copilot", "cursor"].map((tool) => usageToolLabel(tool))).toEqual([
			"Internal search",
			"OpenRouter",
			"Python script",
			"GitHub Copilot",
			"Cursor",
		]);
		// An unknown key is shown as reported.
		expect(usageToolLabel("acme-agent")).toBe("acme-agent");
	});

	it("shows websites and vendors by name", () => {
		expect(assetDisplayName({ type: "tool", name: "perplexity" })).toBe("Perplexity");
		expect(assetDisplayName({ type: "tool", name: "lechat" })).toBe("Le Chat");
		expect(["vercel", "perplexity", "mistral"].map(vendorName)).toEqual(["Vercel", "Perplexity", "Mistral"]);
	});
});
