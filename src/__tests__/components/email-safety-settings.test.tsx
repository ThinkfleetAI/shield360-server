/**
 * @jest-environment jsdom
 *
 * SHIELD: email safety — Settings → Email safety: each opt-in with the plain
 * sentence of what it sends where, read-only without the permission, a bad
 * domain explained and never sent, a save sent once; loading and error states.
 */
import * as React from "react";

type Reply = { data?: unknown; err?: string };
const mockReplies: Record<string, Reply> = {};
const mockCalls: { requestType: string; url: string; body?: string }[] = [];
jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	default: function useMockFetch() {
		const R = jest.requireActual("react") as typeof React;
		const [state, setState] = R.useState<{ data: unknown; error: string | null; isLoading: boolean }>({ data: null, error: null, isLoading: false });
		const fireRequest = R.useCallback(async (opts: { requestType: string; url: string; body?: string; successCb?: (r: unknown) => void; failureCb?: (e?: string) => void }) => {
			mockCalls.push({ requestType: opts.requestType, url: opts.url, body: opts.body });
			if (opts.requestType === "GET") setState((s) => ({ ...s, isLoading: true }));
			const reply = mockReplies[`${opts.requestType} ${opts.url}`];
			if (!reply) return;
			if (reply.err) {
				setState((s) => ({ ...s, error: reply.err!, isLoading: false }));
				opts.failureCb?.(reply.err);
				return;
			}
			setState({ data: reply.data, error: null, isLoading: false });
			opts.successCb?.(reply.data);
		}, []);
		return { ...state, fireRequest };
	},
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import EmailSafetySettings from "@/components/(playground)/settings/email-safety/email-safety-settings";
import * as m from "@/constants/messages/en";

const URL = "/api/security/email-safety/settings";
const SETTINGS = { aiAssist: true, linkExpansion: false, domainAgeLookups: true, storeDetails: false, protectedDomains: ["partner.example"], approvedOauthAppIds: [], quarantineAllowed: false, storeBodies: false, blockedSenderDomains: [] };

beforeEach(() => {
	for (const k of Object.keys(mockReplies)) delete mockReplies[k];
	mockCalls.length = 0;
	(toast.success as jest.Mock).mockReset();
});

it("loading: a placeholder until the settings arrive", () => {
	const { container } = render(<EmailSafetySettings />);
	expect(container.querySelector(".animate-pulse")).toBeTruthy();
	expect(mockCalls[0]).toMatchObject({ requestType: "GET", url: URL });
});

it("error: says it could not load and retries", async () => {
	mockReplies[`GET ${URL}`] = { err: "boom" };
	render(<EmailSafetySettings />);
	fireEvent.click(await screen.findByText(m.ESS_RETRY));
	expect(mockCalls.filter((c) => c.requestType === "GET")).toHaveLength(2);
});

it("explains what each opt-in sends where, next to its switch", async () => {
	mockReplies[`GET ${URL}`] = { data: { settings: SETTINGS, canManage: true } };
	render(<EmailSafetySettings />);
	for (const key of ["aiAssist", "linkExpansion", "domainAgeLookups", "storeDetails"] as const) {
		const toggle = await screen.findByLabelText(m.ESS_TOGGLES[key].label);
		const described = document.getElementById(toggle.getAttribute("aria-describedby") || "");
		expect(described?.textContent).toBe(m.ESS_TOGGLES[key].sends);
	}
	expect((screen.getByLabelText(m.ESS_TOGGLES.linkExpansion.label) as HTMLButtonElement).getAttribute("aria-checked")).toBe("false");
});

it("turns link expansion on and saves once", async () => {
	mockReplies[`GET ${URL}`] = { data: { settings: SETTINGS, canManage: true } };
	mockReplies[`PUT ${URL}`] = { data: { settings: { ...SETTINGS, linkExpansion: true }, canManage: true } };
	render(<EmailSafetySettings />);
	fireEvent.click(await screen.findByLabelText(m.ESS_TOGGLES.linkExpansion.label));
	fireEvent.click(screen.getByText(m.ESS_SAVE));
	await waitFor(() => expect(toast.success).toHaveBeenCalledWith(m.ESS_SAVED));
	const puts = mockCalls.filter((c) => c.requestType === "PUT");
	expect(puts).toHaveLength(1);
	expect(JSON.parse(puts[0].body!)).toEqual({ ...SETTINGS, linkExpansion: true });
});

it("a bad domain is explained and never sent", async () => {
	mockReplies[`GET ${URL}`] = { data: { settings: SETTINGS, canManage: true } };
	render(<EmailSafetySettings />);
	fireEvent.change(await screen.findByLabelText(m.ESS_PROTECTED_DOMAINS), { target: { value: "partner.example\nnot_a_domain" } });
	fireEvent.click(screen.getByText(m.ESS_SAVE));
	expect(screen.getByRole("alert").textContent).toBe(m.ESS_INVALID("protectedDomains"));
	expect(mockCalls.some((c) => c.requestType === "PUT")).toBe(false);
});

it("is read-only without the permission to change it", async () => {
	mockReplies[`GET ${URL}`] = { data: { settings: SETTINGS, canManage: false } };
	render(<EmailSafetySettings />);
	expect(await screen.findByText(m.ESS_READ_ONLY)).toBeTruthy();
	expect((screen.getByLabelText(m.ESS_TOGGLES.storeDetails.label) as HTMLButtonElement).disabled).toBe(true);
	expect(screen.queryByText(m.ESS_SAVE)).toBeNull();
});
