/**
 * @jest-environment jsdom
 *
 * SHIELD: runtime protection (RASP) — the Runtime protection section of an
 * app's Security tab: loading, error, read-only and editable settings (XSS
 * offers monitor only, snippets need stored content, the kill switch shows a
 * banner), decoy paths (presets only fill the list), the save request, and
 * the activity's empty and filled states.
 */

const mockFetch = { data: undefined as unknown, error: undefined as unknown, isLoading: false, isFetched: true, fireRequest: jest.fn() };
jest.mock("@/utils/hooks/useFetchWrapper", () => ({ __esModule: true, default: () => mockFetch }));
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/selectors/filter", () => ({ getFilterDetails: "filter" }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: "ping" }));

import { act, fireEvent, render, screen } from "@testing-library/react";
import { ConfigPublicKey, RaspActivity, RaspSettingsPanel } from "@/components/(playground)/agents/runtime-protection";
import getMessage from "@/constants/messages";
import { defaultRaspSettings } from "@/lib/security/rasp/types";
import { useRootStore } from "@/store";

const m = getMessage();
const FILTER = { timeLimit: { start: "2026-10-20T00:00:00Z", end: "2026-10-27T00:00:00Z" }, selectedConfig: {} };
let ping = "success";

const settingsResponse = (over: Record<string, unknown> = {}, settings: Record<string, unknown> = {}) => ({
	settings: { ...defaultRaspSettings("orders-api"), ...settings },
	saved: false,
	updatedAt: null,
	storesContent: false,
	canManage: true,
	...over,
});

function serve(response: unknown) {
	mockFetch.data = response;
	mockFetch.fireRequest.mockImplementation((req: { requestType: string; successCb?: (d: unknown) => void }) => {
		if (req.requestType === "GET") req.successCb?.(response && typeof response === "object" ? response : undefined);
	});
}

beforeEach(() => {
	jest.clearAllMocks();
	ping = "success";
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: string) => (selector === "ping" ? ping : FILTER));
	mockFetch.error = undefined;
	mockFetch.isLoading = false;
	mockFetch.isFetched = true;
});

describe("RaspSettingsPanel", () => {
	it("waits for the database to answer", () => {
		ping = "pending";
		serve(settingsResponse());
		render(<RaspSettingsPanel serviceName="orders-api" />);
		expect(screen.queryByText(m.RASP_SETTINGS_TITLE)).toBeNull();
		expect(mockFetch.fireRequest).not.toHaveBeenCalled();
	});

	it("says when the settings cannot be loaded", () => {
		serve(undefined);
		mockFetch.error = "boom";
		render(<RaspSettingsPanel serviceName="orders-api" />);
		expect(screen.getByText(m.RASP_SETTINGS_LOAD_FAILED)).toBeTruthy();
	});

	it("asks for the app's settings, and shows the defaults when none were saved", () => {
		serve(settingsResponse());
		render(<RaspSettingsPanel serviceName="orders api" />);
		expect(mockFetch.fireRequest.mock.calls[0][0].url).toBe("/api/app-security/rasp?app=orders%20api");
		expect(screen.getByText(m.RASP_SETTINGS_DEFAULTS)).toBeTruthy();
	});

	it("is read-only for a role that cannot manage policies", () => {
		serve(settingsResponse({ canManage: false }));
		render(<RaspSettingsPanel serviceName="orders-api" />);
		expect(screen.getByText(m.RASP_SETTINGS_READ_ONLY)).toBeTruthy();
		expect(screen.queryByRole("button", { name: m.RASP_SAVE })).toBeNull();
		expect((screen.getByLabelText(m.RASP_DEFAULT_MODE) as HTMLSelectElement).disabled).toBe(true);
	});

	it("offers monitor only for XSS, and no snippets without stored content", () => {
		serve(settingsResponse());
		render(<RaspSettingsPanel serviceName="orders-api" />);
		const xss = screen.getByLabelText(m.RASP_ATTACK_LABELS.xss) as HTMLSelectElement;
		expect(Array.from(xss.options).map((o) => o.value)).toEqual(["default", "off", "monitor"]);
		const sql = screen.getByLabelText(m.RASP_ATTACK_LABELS.sql_injection) as HTMLSelectElement;
		expect(Array.from(sql.options).map((o) => o.value)).toContain("block");
		expect(screen.getByText(m.RASP_SNIPPETS_NEEDS_CONTENT)).toBeTruthy();
		expect(screen.getByRole("switch", { name: m.RASP_SNIPPETS }).hasAttribute("disabled")).toBe(true);
	});

	it("shows the kill switch banner", () => {
		serve(settingsResponse({}, { killSwitch: true }));
		render(<RaspSettingsPanel serviceName="orders-api" />);
		expect(screen.getByRole("alert").textContent).toContain(m.RASP_KILL_SWITCH_ON);
	});

	it("saves the whole set, with allow-lists one per line", () => {
		serve(settingsResponse());
		render(<RaspSettingsPanel serviceName="orders-api" />);
		fireEvent.change(screen.getByLabelText(m.RASP_ATTACK_LABELS.sql_injection), { target: { value: "block" } });
		fireEvent.change(screen.getByLabelText(m.RASP_ALLOW_HOSTS), { target: { value: "api.example.com\n\n*.example.org " } });
		fireEvent.click(screen.getByRole("switch", { name: m.RASP_KILL_SWITCH }));
		fireEvent.click(screen.getByRole("button", { name: m.RASP_SAVE }));
		const put = mockFetch.fireRequest.mock.calls.find(([req]) => req.requestType === "PUT")![0];
		expect(put.url).toBe("/api/app-security/rasp");
		expect(JSON.parse(put.body)).toMatchObject({
			app: "orders-api",
			killSwitch: true,
			attacks: { sql_injection: "block" },
			allow: { commands: [], outboundHosts: ["api.example.com", "*.example.org"], fileRoots: [] },
		});
	});

	// SHIELD: RASP environment defaults — set once for every app.
	it("shows the defaults a following app gets, and copies them in when the app leaves them", () => {
		serve(settingsResponse({ defaults: { mode: "block", attacks: { ssrf: "off" }, iast: true } }));
		render(<RaspSettingsPanel serviceName="orders-api" />);
		const mode = screen.getByLabelText(m.RASP_DEFAULT_MODE) as HTMLSelectElement;
		expect(mode.disabled).toBe(true);
		expect(mode.value).toBe("block");
		expect(screen.getByRole("option", { name: m.RASP_FROM_DEFAULTS(m.RASP_MODE_LABELS.off.toLowerCase()) })).toBeTruthy();
		expect(screen.getByText(m.RASP_FOLLOW_DEFAULTS_ON_HINT)).toBeTruthy();
		fireEvent.click(screen.getByRole("switch", { name: m.RASP_FOLLOW_DEFAULTS }));
		expect((screen.getByLabelText(m.RASP_DEFAULT_MODE) as HTMLSelectElement).disabled).toBe(false);
		fireEvent.click(screen.getByRole("button", { name: m.RASP_SAVE }));
		const put = mockFetch.fireRequest.mock.calls.find(([req]) => req.requestType === "PUT")![0];
		expect(JSON.parse(put.body)).toMatchObject({ followDefaults: false, mode: "block", attacks: { ssrf: "off" }, iast: true });
	});

	it("saves a following app as following", () => {
		serve(settingsResponse());
		render(<RaspSettingsPanel serviceName="orders-api" />);
		fireEvent.click(screen.getByRole("button", { name: m.RASP_SAVE }));
		const put = mockFetch.fireRequest.mock.calls.find(([req]) => req.requestType === "PUT")![0];
		expect(JSON.parse(put.body)).toMatchObject({ followDefaults: true });
	});
});

describe("decoy paths", () => {
	it("starts empty, and a preset only fills the list until the settings are saved", () => {
		serve(settingsResponse());
		render(<RaspSettingsPanel serviceName="orders-api" />);
		const list = screen.getByLabelText(m.RASP_DECEPTION_TITLE) as HTMLTextAreaElement;
		expect(list.value).toBe("");
		fireEvent.click(screen.getByRole("button", { name: m.RASP_DECEPTION_ADD_PRESET("/wp-admin") }));
		expect(list.value).toBe("/wp-admin");
		expect(screen.queryByRole("button", { name: m.RASP_DECEPTION_ADD_PRESET("/wp-admin") })).toBeNull();
		expect(mockFetch.fireRequest.mock.calls.some(([req]) => req.requestType === "PUT")).toBe(false);
	});

	it("sends the paths one per line, the action and the TTL", () => {
		serve(settingsResponse());
		render(<RaspSettingsPanel serviceName="orders-api" />);
		fireEvent.change(screen.getByLabelText(m.RASP_DECEPTION_TITLE), { target: { value: "/wp-admin\n\n /.git/config " } });
		fireEvent.change(screen.getByLabelText(m.RASP_DECEPTION_ACTION), { target: { value: "block" } });
		fireEvent.change(screen.getByLabelText(m.RASP_DECEPTION_TTL), { target: { value: "600" } });
		fireEvent.click(screen.getByRole("button", { name: m.RASP_SAVE }));
		const put = mockFetch.fireRequest.mock.calls.find(([req]) => req.requestType === "PUT")![0];
		expect(JSON.parse(put.body).deception).toEqual({ paths: ["/wp-admin", "/.git/config"], action: "block", ttlSeconds: 600 });
	});

	it("shows inherited decoys read-only, and never saves them as the app's own", () => {
		serve({ ...settingsResponse(), inheritedDecoys: ["/.env", "/wp-admin"] });
		render(<RaspSettingsPanel serviceName="orders-api" />);
		expect(screen.getByText(m.RASP_DECEPTION_INHERITED(2))).toBeTruthy();
		expect(screen.queryByRole("button", { name: m.RASP_DECEPTION_ADD_PRESET("/.env") })).toBeNull();
		expect(screen.queryByText(m.RASP_DECEPTION_NEEDS_PATHS)).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: m.RASP_SAVE }));
		const put = mockFetch.fireRequest.mock.calls.find(([req]) => req.requestType === "PUT")![0];
		expect(JSON.parse(put.body).deception.paths).toEqual([]);
	});

	it("keeps a block action with no paths, and says it has no effect until there are some", () => {
		serve(settingsResponse({}, { deception: { paths: [], action: "block", ttlSeconds: 600 } }));
		render(<RaspSettingsPanel serviceName="orders-api" />);
		expect((screen.getByLabelText(m.RASP_DECEPTION_ACTION) as HTMLSelectElement).value).toBe("block");
		expect((screen.getByLabelText(m.RASP_DECEPTION_TTL) as HTMLInputElement).value).toBe("600");
		expect(screen.getByText(m.RASP_DECEPTION_NEEDS_PATHS)).toBeTruthy();
		fireEvent.change(screen.getByLabelText(m.RASP_DECEPTION_TITLE), { target: { value: "/wp-admin" } });
		expect(screen.queryByText(m.RASP_DECEPTION_NEEDS_PATHS)).toBeNull();
	});

	it("shows saved decoys, and the server's message when a save is refused", () => {
		serve(settingsResponse({}, { deception: { paths: ["/phpmyadmin"], action: "block", ttlSeconds: 120 } }));
		mockFetch.fireRequest.mockImplementation((req: { requestType: string; successCb?: (d: unknown) => void; failureCb?: (msg?: string) => void }) => {
			if (req.requestType === "GET") req.successCb?.(mockFetch.data);
			else req.failureCb?.(m.RASP_SETTINGS_DECEPTION_PATH_INVALID(1));
		});
		render(<RaspSettingsPanel serviceName="orders-api" />);
		expect((screen.getByLabelText(m.RASP_DECEPTION_TITLE) as HTMLTextAreaElement).value).toBe("/phpmyadmin");
		expect((screen.getByLabelText(m.RASP_DECEPTION_ACTION) as HTMLSelectElement).value).toBe("block");
		expect((screen.getByLabelText(m.RASP_DECEPTION_TTL) as HTMLInputElement).value).toBe("120");
		fireEvent.click(screen.getByRole("button", { name: m.RASP_SAVE }));
		expect(screen.getByText(m.RASP_SETTINGS_DECEPTION_PATH_INVALID(1))).toBeTruthy();
	});

	it("is read-only, without presets, for a role that cannot manage policies", () => {
		serve(settingsResponse({ canManage: false }));
		render(<RaspSettingsPanel serviceName="orders-api" />);
		expect((screen.getByLabelText(m.RASP_DECEPTION_TITLE) as HTMLTextAreaElement).disabled).toBe(true);
		expect((screen.getByLabelText(m.RASP_DECEPTION_ACTION) as HTMLSelectElement).disabled).toBe(true);
		expect(screen.queryByRole("button", { name: m.RASP_DECEPTION_ADD_PRESET("/wp-admin") })).toBeNull();
	});
});

describe("RaspActivity", () => {
	const report = (over: Record<string, unknown> = {}) => ({
		app: "orders-api",
		summary: { events: 4, blocked: 3, monitored: 1, rules: 2, lastSeen: "2026-10-28 11:00:00.000" },
		byAttack: [{ attack: "sql_injection", events: 3, blocked: 3 }],
		topRoutes: [{ route: "/api/orders/:id", method: "GET", events: 3, blocked: 3 }],
		recent: [{ eventId: "e1", occurredAt: "2026-10-28 11:00:00.000", attack: "sql_injection", rule: "sqli.userinput", decision: "blocked", sink: "pg.query", source: "request", route: "/api/orders/:id", method: "GET", cve: "", language: "node", count: 3 }],
		components: { reported: 12, vulnerable: [{ app: "orders-api", ecosystem: "npm", name: "next", version: "14.2.10", advisory: "CVE-2025-29927", aliases: [], severity: "critical", title: "Next.js middleware bypass", fixed: "14.2.25", references: ["https://github.com/vercel/next.js/security/advisories/GHSA-f82v-jwr5-mffw"], virtualPatch: "vp.next-middleware-bypass" }] },
		unavailable: [],
		...over,
	});

	it("asks for the app's report over the dashboard's window", () => {
		mockFetch.data = report();
		render(<RaspActivity serviceName="orders-api" />);
		const [req] = mockFetch.fireRequest.mock.calls[0];
		expect(req.url).toBe("/api/app-security/rasp/report");
		expect(JSON.parse(req.body)).toMatchObject({ app: "orders-api", timeLimit: FILTER.timeLimit });
	});

	it("shows counts, attack types, routes, the latest events and vulnerable components", () => {
		mockFetch.data = report();
		render(<RaspActivity serviceName="orders-api" />);
		expect(screen.getAllByText(m.RASP_ATTACK_LABELS.sql_injection).length).toBeGreaterThan(0);
		expect(screen.getByText("sqli.userinput")).toBeTruthy();
		expect(screen.getByText("CVE-2025-29927")).toBeTruthy();
		expect(screen.getByText(/fixed in 14\.2\.25/)).toBeTruthy();
	});

	it("shows the empty state and the components note when nothing was seen", () => {
		mockFetch.data = report({ summary: { events: 0, blocked: 0, monitored: 0, rules: 0, lastSeen: null }, byAttack: [], topRoutes: [], recent: [], components: { reported: 0, vulnerable: [] } });
		render(<RaspActivity serviceName="orders-api" />);
		expect(screen.getByText(m.RASP_EMPTY_TITLE)).toBeTruthy();
		expect(screen.getByText(m.RASP_COMPONENTS_NOT_REPORTED)).toBeTruthy();
	});

	it("says when the events cannot be loaded, and which parts are not there yet", () => {
		mockFetch.data = report({ unavailable: ["components"], components: null });
		const { unmount } = render(<RaspActivity serviceName="orders-api" />);
		expect(screen.getByText(m.RASP_UNAVAILABLE([m.RASP_PART_LABELS.components]))).toBeTruthy();
		unmount();
		mockFetch.error = "boom";
		render(<RaspActivity serviceName="orders-api" />);
		expect(screen.getByText(m.RASP_ACTIVITY_FAILED)).toBeTruthy();
	});
});

describe("ConfigPublicKey", () => {
	const JWK = { kty: "OKP", crv: "Ed25519", x: "abc", kid: "kid_a", alg: "EdDSA", use: "sig" };

	it("shows the JWK and JWKS and copies each", async () => {
		const writeText = jest.fn(async () => undefined);
		Object.assign(navigator, { clipboard: { writeText } });
		render(<ConfigPublicKey jwk={JWK} />);
		expect(screen.getByLabelText(m.RASP_PUBLIC_KEY_JWK).textContent).toBe(JSON.stringify(JWK));
		expect(screen.getByLabelText(m.RASP_PUBLIC_KEY_JWKS).textContent).toBe(JSON.stringify({ keys: [JWK] }));
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.RASP_PUBLIC_KEY_COPY(m.RASP_PUBLIC_KEY_JWKS) }));
		});
		expect(writeText).toHaveBeenCalledWith(JSON.stringify({ keys: [JWK] }));
		expect(screen.getByText(m.RASP_PUBLIC_KEY_COPIED)).toBeTruthy();
	});

	it("says when the key cannot be read", () => {
		render(<ConfigPublicKey jwk={null} />);
		expect(screen.getByText(m.RASP_PUBLIC_KEY_UNAVAILABLE)).toBeTruthy();
	});

	it("is part of the settings panel", () => {
		serve(settingsResponse({ publicKey: JWK }));
		render(<RaspSettingsPanel serviceName="orders-api" />);
		expect(screen.getByText(m.RASP_PUBLIC_KEY_TITLE)).toBeTruthy();
	});
});
