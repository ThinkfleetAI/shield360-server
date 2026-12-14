/**
 * @jest-environment jsdom
 *
 * SHIELD: "Secured by Shield360" badge — the settings panel on an app's
 * Security tab: the set-up state, each check's current state, the status
 * line and the embed code (no script).
 */
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { render, screen, waitFor } from "@testing-library/react";
import AppBadgePanel from "@/components/(playground)/agents/app-badge-panel";
import getMessage from "@/constants/messages";

const m = getMessage();
const BADGE = {
	id: "cbadge00000000000000000001",
	publicId: "AbCdEfGhIjKlMnOpQrStUvWx",
	app: "checkout-api",
	displayName: null,
	enabled: true,
	checks: ["reporting", "guard", "plan"],
	allowedDomains: ["acme.com"],
	showOrganisation: false,
	status: "failing",
	verifiesNow: false,
	results: [
		{ id: "reporting", passed: true, lastSeen: "2026-10-29T11:00:00.000Z" },
		{ id: "guard", passed: false },
		{ id: "plan", passed: false, error: true },
	],
	evaluatedAt: "2026-10-29T11:45:00.000Z",
	lastVerifiedAt: null,
	failingSince: "2026-10-29T11:45:00.000Z",
	baseUrl: "https://app.shield360.ai",
};

const respond = (data: unknown, ok = true) => (global.fetch as jest.Mock).mockResolvedValueOnce({ ok, json: async () => ({ data }) });

beforeEach(() => {
	global.fetch = jest.fn();
});

it("offers to set a badge up when the app has none", async () => {
	respond(null);
	render(<AppBadgePanel serviceName="checkout-api" />);
	expect(await screen.findByRole("button", { name: m.APP_BADGE_CREATE })).toBeTruthy();
	expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe("/api/app-badges?app=checkout-api");
});

it("shows each check's state, the failing status and script-free embed code", async () => {
	respond(BADGE);
	render(<AppBadgePanel serviceName="checkout-api" />);
	await waitFor(() => expect(screen.getByText(m.APP_BADGE_STATUS_FAILING)).toBeTruthy());
	expect(screen.getByText(m.APP_BADGE_CHECK_FAILED)).toBeTruthy();
	expect(screen.getByText(m.APP_BADGE_CHECK_ERROR)).toBeTruthy();
	expect(screen.getByText(m.APP_BADGE_CHECK_NOT_STATED)).toBeTruthy();
	const code = screen.getAllByText((_t, el) => el?.tagName === "PRE").map((el) => el.textContent || "");
	expect(code).toHaveLength(2);
	expect(code[0]).toContain("https://app.shield360.ai/badge/AbCdEfGhIjKlMnOpQrStUvWx.svg");
	expect(code[0]).toContain("https://app.shield360.ai/verify/badge/AbCdEfGhIjKlMnOpQrStUvWx");
	for (const c of code) expect(c).not.toMatch(/<script/i);
});

it("says when the badge cannot be loaded", async () => {
	respond(null, false);
	render(<AppBadgePanel serviceName="checkout-api" />);
	expect(await screen.findByText(m.APP_BADGE_LOAD_FAILED)).toBeTruthy();
});
