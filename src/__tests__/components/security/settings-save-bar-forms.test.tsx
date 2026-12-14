/**
 * @jest-environment jsdom
 *
 * SHIELD: Protection settings sub-tabs — the RASP app settings, the RASP
 * defaults and the AI auto-block forms with the section's save bar: each
 * says when it has unsaved changes, the bar sends byte for byte what the
 * form's own Save button sends (same URL, same body), and Discard returns
 * to what was loaded. Outside a provider the forms keep their own button.
 */
const mockFetch = { data: undefined as unknown, error: undefined as unknown, isLoading: false, isFetched: true, fireRequest: jest.fn() };
jest.mock("@/utils/hooks/useFetchWrapper", () => ({ __esModule: true, default: () => mockFetch }));
jest.mock("@/store", () => ({ useRootStore: jest.fn(() => "success") }));
jest.mock("@/selectors/filter", () => ({ getFilterDetails: "filter" }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: "ping" }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h?: Record<string, string>) => h || {} }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { RaspSettingsPanel } from "@/components/(playground)/agents/runtime-protection";
import RaspDefaultsPanel from "@/components/(playground)/waf-rasp/rasp-defaults";
import ResponseRules from "@/components/(playground)/response-rules/response-rules";
import { UnsavedChangesBar, UnsavedChangesProvider } from "@/components/(playground)/security/rules/unsaved-changes";
import getMessage from "@/constants/messages";
import { defaultRaspSettings } from "@/lib/security/rasp/types";

// The AI threshold slider measures itself.
global.ResizeObserver = class {
	observe() {}
	unobserve() {}
	disconnect() {}
} as unknown as typeof ResizeObserver;

const m = getMessage();
const bar =() => screen.queryByRole("region", { name: m.SR_UNSAVED });
const inSettings = (form: ReactNode) =>
	render(
		<UnsavedChangesProvider>
			{form}
			<UnsavedChangesBar />
		</UnsavedChangesProvider>
	);
const saveInBar = () => fireEvent.click(within(bar()!).getByRole("button", { name: m.SR_UNSAVED_SAVE }));

beforeEach(() => {
	jest.clearAllMocks();
	mockFetch.error = undefined;
	mockFetch.isLoading = false;
	mockFetch.isFetched = true;
});

describe("RASP app settings", () => {
	const response = {
		settings: { ...defaultRaspSettings("orders-api"), allow: { commands: ["git"], outboundHosts: [], fileRoots: [] } },
		saved: true,
		updatedAt: null,
		storesContent: true,
		canManage: true,
	};
	beforeEach(() => {
		mockFetch.data = response;
		mockFetch.fireRequest.mockImplementation((req: { requestType: string; successCb?: (d: unknown) => void }) => {
			if (req.requestType === "GET") req.successCb?.(response);
		});
	});
	const edit = () => {
		fireEvent.change(screen.getByLabelText(m.RASP_ATTACK_LABELS.sql_injection), { target: { value: "block" } });
		fireEvent.change(screen.getByLabelText(m.RASP_ALLOW_HOSTS), { target: { value: "api.example.com\n\n *.example.org " } });
		fireEvent.change(screen.getByLabelText(m.RASP_DECEPTION_TTL), { target: { value: "120" } });
		fireEvent.click(screen.getByRole("switch", { name: m.RASP_KILL_SWITCH }));
	};
	const put = () => mockFetch.fireRequest.mock.calls.map(([req]) => req).filter((req) => req.requestType === "PUT").map((req) => ({ url: req.url, body: req.body }));

	it("saves from the bar exactly what its Save button sends", () => {
		render(<RaspSettingsPanel serviceName="orders-api" />);
		edit();
		fireEvent.click(screen.getByRole("button", { name: m.RASP_SAVE }));
		const own = put();
		expect(own).toHaveLength(1);
		cleanup();
		mockFetch.fireRequest.mockClear();

		inSettings(<RaspSettingsPanel serviceName="orders-api" />);
		expect(bar()).toBeNull();
		expect(screen.queryByRole("button", { name: m.RASP_SAVE })).toBeNull();
		edit();
		expect(within(bar()!).getByText(m.SR_UNSAVED_IN(...[m.SR_UNSAVED_FORM_LABELS.raspApp("orders-api")]))).toBeInTheDocument();
		saveInBar();
		expect(put()).toEqual(own);
		expect(own[0].url).toBe("/api/app-security/rasp");
	});

	it("discards back to what was loaded", () => {
		inSettings(<RaspSettingsPanel serviceName="orders-api" />);
		edit();
		fireEvent.click(within(bar()!).getByRole("button", { name: m.SR_UNSAVED_DISCARD }));
		expect(bar()).toBeNull();
		expect(screen.getByLabelText(m.RASP_ALLOW_HOSTS)).toHaveValue("");
		expect(screen.getByLabelText(m.RASP_ALLOW_COMMANDS)).toHaveValue("git");
		expect(put()).toEqual([]);
	});

	it("offers a retry when the settings cannot be read", () => {
		mockFetch.data = undefined;
		mockFetch.error = "boom";
		render(<RaspSettingsPanel serviceName="orders-api" />);
		mockFetch.fireRequest.mockClear();
		fireEvent.click(screen.getByRole("button", { name: m.RASP_QUEUE_RETRY }));
		expect(mockFetch.fireRequest.mock.calls[0][0].url).toBe("/api/app-security/rasp?app=orders-api");
	});
});

describe("RASP defaults", () => {
	const DATA = { defaults: { mode: "monitor", attacks: { ssrf: "off" }, iast: false }, saved: true, updatedAt: null, own: [], overrides: [], canManage: true };
	let puts: { url: string; body: string }[] = [];
	beforeEach(() => {
		puts = [];
		global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
			if (init?.method === "PUT") {
				puts.push({ url: String(url), body: String(init.body) });
				return { ok: true, status: 200, json: async () => ({ data: { defaults: JSON.parse(String(init.body)) } }) } as Response;
			}
			return { ok: true, status: 200, json: async () => ({ data: DATA }) } as Response;
		}) as unknown as typeof fetch;
	});
	const edit = async () => {
		fireEvent.change(await screen.findByLabelText(m.RASP_DEFAULT_MODE), { target: { value: "block" } });
		fireEvent.change(screen.getByLabelText(m.RASP_ATTACK_LABELS.sql_injection), { target: { value: "off" } });
	};

	it("saves from the bar exactly what its Save button sends, and discards", async () => {
		render(<RaspDefaultsPanel />);
		await edit();
		await act(async () => fireEvent.click(screen.getByRole("button", { name: m.RASP_SAVE })));
		const own = puts.splice(0);
		cleanup();

		inSettings(<RaspDefaultsPanel />);
		await screen.findByLabelText(m.RASP_DEFAULT_MODE);
		expect(screen.queryByRole("button", { name: m.RASP_SAVE })).toBeNull();
		await edit();
		await act(async () => saveInBar());
		expect(puts).toEqual(own);
		expect(own).toEqual([{ url: "/api/app-security/rasp/defaults", body: JSON.stringify({ mode: "block", attacks: { ssrf: "off", sql_injection: "off" }, iast: false }) }]);
		cleanup();

		inSettings(<RaspDefaultsPanel />);
		await edit();
		fireEvent.click(within(bar()!).getByRole("button", { name: m.SR_UNSAVED_DISCARD }));
		expect(screen.getByLabelText(m.RASP_DEFAULT_MODE)).toHaveValue("monitor");
		expect(bar()).toBeNull();
	});
});

describe("AI auto-block", () => {
	const OVERVIEW = { canManage: true, settings: { aiAutoBlock: false, aiThreshold: 0.9, aiActions: ["block_ip"] }, allowList: [], rules: [], actions: [], callerAddress: null };
	beforeEach(() => {
		mockFetch.data = OVERVIEW;
		mockFetch.fireRequest.mockImplementation(() => undefined);
	});
	const put = () => mockFetch.fireRequest.mock.calls.map(([req]) => req).filter((req) => req.requestType === "PUT").map((req) => ({ url: req.url, body: req.body }));

	it("saves from the bar exactly what its Save button sends, and discards", () => {
		render(<ResponseRules sections={["ai"]} />);
		fireEvent.click(screen.getByRole("switch", { name: m.RESPONSE_AI_ENABLE }));
		fireEvent.click(screen.getByRole("button", { name: m.RESPONSE_SAVE }));
		const own = put();
		cleanup();
		mockFetch.fireRequest.mockClear();

		inSettings(<ResponseRules sections={["ai"]} />);
		expect(bar()).toBeNull();
		expect(screen.queryByRole("button", { name: m.RESPONSE_SAVE })).toBeNull();
		fireEvent.click(screen.getByRole("switch", { name: m.RESPONSE_AI_ENABLE }));
		saveInBar();
		expect(put()).toEqual(own);
		expect(own).toEqual([{ url: "/api/response-rules/settings", body: JSON.stringify({ aiAutoBlock: true, aiThreshold: 0.9, aiActions: ["block_ip"] }) }]);
		fireEvent.click(within(bar()!).getByRole("button", { name: m.SR_UNSAVED_DISCARD }));
		expect(screen.getByRole("switch", { name: m.RESPONSE_AI_ENABLE })).not.toBeChecked();
		expect(bar()).toBeNull();
	});

	it("says so, with a retry, when the response settings cannot be read", async () => {
		mockFetch.data = undefined;
		mockFetch.error = "boom";
		render(<ResponseRules sections={["ai"]} />);
		mockFetch.fireRequest.mockClear();
		fireEvent.click(screen.getByRole("button", { name: m.SR_RETRY }));
		await waitFor(() => expect(mockFetch.fireRequest).toHaveBeenCalledWith(expect.objectContaining({ url: "/api/response-rules" })));
	});
});
