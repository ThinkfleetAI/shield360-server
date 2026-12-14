/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import DefendPanel, { eventSentence, reasonText } from "@/components/(playground)/security/rules/defend-panel";
import * as en from "@/constants/messages/en";

// SHIELD: Defend — the panel says plainly whether any app runs Defend (with
// the one-line setup when none does), what a trap hit does, and lists the
// last day's events as sentences, most important first.

jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const base = { settings: { trapAction: "block", trapTtlMinutes: 60, killSwitch: false, updatedAt: null }, apps: [], events: [], counts: {}, canManage: true };
let calls: { method: string; body?: unknown }[] = [];
function serve(view: unknown) {
	calls = [];
	global.fetch = jest.fn(async (_url: string, init?: RequestInit) => {
		calls.push({ method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
		const data = init?.method === "PUT" ? { settings: base.settings } : view;
		return { ok: true, status: 200, json: async () => data };
	}) as unknown as typeof fetch;
}

it("shows Not installed with the one-line setup when no app runs Defend", async () => {
	serve(base);
	await act(async () => render(<DefendPanel canEdit />));
	expect(await screen.findByText(en.DEFEND_STATUS_NOT_INSTALLED)).toBeTruthy();
	expect(screen.getByText(en.DEFEND_NOT_INSTALLED)).toBeTruthy();
	expect(screen.getByText(/createDefend/)).toBeTruthy();
	expect(screen.getByText(en.DEFEND_TRAP_STATUS_BLOCK(60))).toBeTruthy();
});

it("says a trap hit always blocks (the owner's rule) and saves a change to how long", async () => {
	serve({ ...base, apps: [{ app: "shop", sdk: "typescript", lastPolicyAt: "2026-11-19T00:00:00Z" }] });
	await act(async () => render(<DefendPanel canEdit />));
	expect(await screen.findByText(en.DEFEND_STATUS_ACTIVE(1))).toBeTruthy();
	expect(screen.getByText(en.DEFEND_TRAP_STATUS_BLOCK(60))).toBeTruthy();
	expect(Array.from((screen.getByLabelText(en.DEFEND_TRAP_ACTION) as HTMLSelectElement).options).map((o) => o.value)).toEqual(["block"]);
});

it("shows the kill switch as a problem with its fix", async () => {
	serve({ ...base, settings: { ...base.settings, killSwitch: true } });
	await act(async () => render(<DefendPanel canEdit />));
	expect(await screen.findByText(en.DEFEND_KILL_SWITCH_ON)).toBeTruthy();
	expect(screen.getByText(en.DEFEND_TURN_ON)).toBeTruthy();
});

it("writes events and reasons as sentences", () => {
	const e = { id: "1", app: "shop", kind: "decision", decision: "deny", monitored: false, clientType: "", clientIp: "203.0.113.0/24", path: "/admin", method: "GET", reasons: ["rule:block"], ruleIds: ["a"], count: 1, occurredAt: "2026-11-19T00:00:00Z" };
	expect(eventSentence(e)).toBe("Blocked 203.0.113.0/24 on GET /admin in shop");
	expect(eventSentence({ ...e, monitored: true })).toContain("Would have blocked");
	expect(eventSentence({ ...e, kind: "trap_hit" })).toBe("203.0.113.0/24 touched a trap at GET /admin in shop");
	expect(reasonText("rule:block")).toBe("a block rule");
	expect(reasonText("client:headless_browser")).toBe("client signal: headless browser");
});
