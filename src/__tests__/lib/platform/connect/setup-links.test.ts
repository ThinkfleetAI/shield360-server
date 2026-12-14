/**
 * SHIELD: /connect, /getting-started and /settings/setup-guides redirect to
 * the one setup page, keeping their query strings and opening the right tab.
 */
const mockRedirect = jest.fn();
jest.mock("next/navigation", () => ({ redirect: (url: string) => mockRedirect(url) }));

import ConnectPage from "@/app/(playground)/connect/page";
import GettingStartedPage from "@/app/(playground)/getting-started/page";
import SetupGuidesPage from "@/app/(playground)/settings/setup-guides/page";
import { SETUP_TABS, setupRedirectTarget, setupTab, setupTabLink } from "@/lib/platform/connect/setup-links";

beforeEach(() => mockRedirect.mockReset());

describe("setupRedirectTarget", () => {
	it("opens the tab and keeps every query value", () => {
		expect(setupRedirectTarget({ from: "onboarding", app: ["a", "b"] }, SETUP_TABS.connect)).toBe("/setup?tab=connect&from=onboarding&app=a&app=b");
	});

	it("lets a ?tab= in the link win, once", () => {
		expect(setupRedirectTarget({ tab: "logs" }, SETUP_TABS.guides)).toBe("/setup?tab=logs");
	});

	it("is the bare page when there is nothing to carry", () => {
		expect(setupRedirectTarget({})).toBe("/setup");
		expect(setupRedirectTarget(undefined)).toBe("/setup");
	});

	it("encodes what it carries, so a value cannot add a parameter or leave the page", () => {
		expect(setupRedirectTarget({ next: "https://evil.example/?a=1&b=2" })).toBe("/setup?next=https%3A%2F%2Fevil.example%2F%3Fa%3D1%26b%3D2");
	});
});

describe("setupTab", () => {
	// SHIELD: install everything — the first tab, so a bare /setup shows every layer.
	it("opens a known tab and falls back to the first", () => {
		expect(setupTab("collector")).toBe("collector");
		expect(setupTab("connect")).toBe("connect");
		expect(setupTab("nope")).toBe("everything");
		expect(setupTab(null)).toBe("everything");
		expect(setupTabLink(SETUP_TABS.guides)).toBe("/setup?tab=guides");
	});
});

describe("the old pages", () => {
	it("/connect opens the guided flow", async () => {
		await ConnectPage({ searchParams: Promise.resolve({ ref: "signup" }) });
		expect(mockRedirect).toHaveBeenCalledWith("/setup?tab=connect&ref=signup");
	});

	it("/getting-started opens the page", async () => {
		await GettingStartedPage({ searchParams: Promise.resolve({}) });
		expect(mockRedirect).toHaveBeenCalledWith("/setup");
		await GettingStartedPage({ searchParams: Promise.resolve({ ref: "signup" }) });
		expect(mockRedirect).toHaveBeenLastCalledWith("/setup?ref=signup");
	});

	it("/settings/setup-guides opens the guides", async () => {
		await SetupGuidesPage({ searchParams: Promise.resolve({ stage: "ci" }) });
		expect(mockRedirect).toHaveBeenCalledWith("/setup?tab=guides&stage=ci");
	});
});
