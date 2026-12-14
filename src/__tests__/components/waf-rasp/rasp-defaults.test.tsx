/**
 * @jest-environment jsdom
 *
 * SHIELD: RASP environment defaults — the "Defaults for all apps" panel:
 * saves the whole set, names the apps on their own settings and switches
 * them over only after a confirmation, and is read-only without
 * policies.manage.
 */
jest.mock("@/store", () => ({ useRootStore: jest.fn(() => "success") }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: "ping" }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h?: Record<string, string>) => h || {} }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import RaspDefaultsPanel from "@/components/(playground)/waf-rasp/rasp-defaults";
import getMessage from "@/constants/messages";

const m = getMessage();
const DATA = (over: Record<string, unknown> = {}) => ({
	defaults: { mode: "monitor", attacks: {}, iast: false },
	saved: false,
	updatedAt: null,
	own: ["billing"],
	overrides: [{ app: "orders", attacks: ["sql_injection"] }],
	canManage: true,
	...over,
});
let data = DATA();
const calls = () => (global.fetch as jest.Mock).mock.calls.map(([url, init]) => ({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined }));

beforeEach(() => {
	data = DATA();
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		if (init?.method === "POST") return { ok: true, status: 200, json: async () => ({ data: { switched: ["billing"] } }) } as Response;
		if (init?.method === "PUT") return { ok: true, status: 200, json: async () => ({ data: { defaults: JSON.parse(String(init.body)) } }) } as Response;
		return { ok: true, status: 200, json: async () => ({ data }) } as Response;
	}) as unknown as typeof fetch;
});

it("saves the defaults for every app", async () => {
	render(<RaspDefaultsPanel />);
	await waitFor(() => expect(screen.getByText(m.RASP_DEFAULTS_BUILT_IN)).toBeInTheDocument());
	fireEvent.change(screen.getByLabelText(m.RASP_DEFAULT_MODE), { target: { value: "block" } });
	fireEvent.change(screen.getByLabelText(m.RASP_ATTACK_LABELS.ssrf), { target: { value: "off" } });
	fireEvent.click(screen.getByRole("button", { name: m.RASP_SAVE }));
	await waitFor(() => expect(calls().some((c) => c.method === "PUT")).toBe(true));
	expect(calls().find((c) => c.method === "PUT")).toEqual({ url: "/api/app-security/rasp/defaults", method: "PUT", body: { mode: "block", attacks: { ssrf: "off" }, iast: false } });
});

it("names the apps on their own settings and switches them over after a confirmation", async () => {
	render(<RaspDefaultsPanel />);
	await waitFor(() => expect(screen.getByText(m.RASP_DEFAULTS_OWN(1, "billing"))).toBeInTheDocument());
	expect(screen.getByText(m.RASP_DEFAULTS_OVERRIDES(1))).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: m.RASP_DEFAULTS_FOLLOW_ALL }));
	expect(calls().some((c) => c.method === "POST")).toBe(false);
	fireEvent.click(screen.getByRole("button", { name: m.RASP_DEFAULTS_FOLLOW_ALL_YES }));
	await waitFor(() => expect(calls().some((c) => c.url === "/api/app-security/rasp/defaults/follow-all" && c.method === "POST")).toBe(true));
	await waitFor(() => expect(screen.getByText(m.RASP_DEFAULTS_FOLLOW_ALL_DONE(1))).toBeInTheDocument());
});

it("is read-only without permission to manage policies", async () => {
	data = DATA({ canManage: false, own: [] });
	render(<RaspDefaultsPanel />);
	await waitFor(() => expect(screen.getByText(m.RASP_DEFAULTS_READ_ONLY)).toBeInTheDocument());
	expect(screen.getByLabelText(m.RASP_DEFAULT_MODE)).toBeDisabled();
	expect(screen.queryByRole("button", { name: m.RASP_SAVE })).not.toBeInTheDocument();
	expect(screen.getByText(m.RASP_DEFAULTS_ALL_FOLLOW)).toBeInTheDocument();
});
