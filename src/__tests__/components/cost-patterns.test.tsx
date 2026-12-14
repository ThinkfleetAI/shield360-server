/**
 * @jest-environment jsdom
 */
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { fireEvent, render, screen } from "@testing-library/react";
import CostPatterns from "@/components/(playground)/costs/cost-patterns";
import * as m from "@/constants/messages/en";
import { useRootStore } from "@/store";

const STATE = { databaseConfig: { ping: { status: "success" } } };
const f = (fingerprint: string, ruleId: string, title: string, severity: string, line: number) => ({
	fingerprint,
	app: "shop",
	ruleId,
	title,
	severity,
	file: "src/orders.ts",
	line,
	target: "github.com/acme/shop",
	commit: "abc",
	scannedAt: "2026-11-06T00:00:00.000Z",
	runtime: null as null | Record<string, unknown>,
});
const RUNTIME = { matched: 0, cost: 0, monthly: 0, since: "", until: "", unavailable: false };

const SEND = { channels: [{ id: "ch_1", name: "Eng tickets", type: "webhook" }], canSend: true };
let fetchMock: jest.Mock;
function respond(data: unknown, send: unknown = SEND) {
	fetchMock = jest.fn(async (url: string, init?: { method?: string }) => ({
		ok: true,
		json: async () => ({ data: url.includes("/send") ? (init?.method === "POST" ? { sent: true, channel: "Eng tickets" } : send) : data }),
	}));
	(global as unknown as { fetch: unknown }).fetch = fetchMock;
}

beforeEach(() => {
	(useRootStore as unknown as jest.Mock).mockImplementation((selector) => selector(STATE));
});

describe("CostPatterns", () => {
	it("lists each pattern where it is, and filters by pattern", async () => {
		respond({
			findings: [f("a", "cost.db-query-in-loop", "Database query inside a loop (N+1)", "MEDIUM", 12), f("b", "cost.select-star", "SELECT * reads every column", "LOW", 40)],
			byRule: [
				{ ruleId: "cost.db-query-in-loop", title: "Database query inside a loop (N+1)", count: 1 },
				{ ruleId: "cost.select-star", title: "SELECT * reads every column", count: 1 },
			],
			truncated: false,
			noScans: false,
			runtime: RUNTIME,
		});
		render(<CostPatterns />);
		expect(await screen.findByText("src/orders.ts:12")).toBeTruthy();
		expect(screen.getByText(m.COST_PATTERNS_IMPACT_MEDIUM)).toBeTruthy();
		fireEvent.change(screen.getByRole("combobox", { name: m.COST_PATTERNS_COL_PATTERN }), { target: { value: "cost.select-star" } });
		expect(screen.queryByText("src/orders.ts:12")).toBeNull();
		expect(screen.getByText("src/orders.ts:40")).toBeTruthy();
	});

	it("says how to run a scan when none has reached the project", async () => {
		respond({ findings: [], byRule: [], truncated: false, noScans: true, runtime: RUNTIME });
		render(<CostPatterns />);
		expect(await screen.findByText(m.COST_PATTERNS_HOW)).toBeTruthy();
	});

	it("shows what a pattern cost at runtime, and says when one was never seen running", async () => {
		const ran = { ...f("a", "cost.db-query-in-loop", "Database query inside a loop (N+1)", "MEDIUM", 12), runtime: { app: "shop", line: 12, calls: 3200000, seconds: 640, aiCost: 0, computeCost: 142.5, cost: 142.5, monthly: 619.24 } };
		respond({
			findings: [ran, f("b", "cost.select-star", "SELECT * reads every column", "LOW", 40)],
			byRule: [],
			truncated: false,
			noScans: false,
			runtime: { ...RUNTIME, matched: 1, cost: 142.5, monthly: 619.24 },
		});
		render(<CostPatterns />);
		expect(await screen.findByText(m.COST_PATTERNS_RAN("3,200,000", "640"))).toBeTruthy();
		expect(screen.getByText("$619")).toBeTruthy();
		expect(screen.getByText(m.COST_PATTERNS_RUNTIME_SUMMARY("1", "$619"))).toBeTruthy();
		expect(screen.getByText(m.COST_PATTERNS_NOT_SEEN)).toBeTruthy();
	});

	it("opens how to fix a finding, copies it as a ticket, and sends it to a channel", async () => {
		respond({ findings: [f("a", "cost.select-star", "SELECT * reads every column", "LOW", 40)], byRule: [], truncated: false, noScans: false, runtime: RUNTIME });
		const writeText = jest.fn().mockResolvedValue(undefined);
		Object.assign(navigator, { clipboard: { writeText } });
		render(<CostPatterns />);
		fireEvent.click(await screen.findByRole("button", { name: m.COST_FIX_OPEN }));
		expect(screen.getByText(m.COST_FIX_SELECT_STAR_HOW)).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: m.COST_FIX_COPY }));
		await screen.findByRole("button", { name: m.COST_FIX_COPY });
		expect(writeText.mock.calls[0][0]).toContain(m.COST_FIX_SELECT_STAR_HOW);
		fireEvent.change(await screen.findByRole("combobox", { name: m.COST_FIX_SEND }), { target: { value: "ch_1" } });
		fireEvent.click(screen.getByRole("button", { name: m.COST_FIX_SEND_BUTTON }));
		await screen.findByRole("button", { name: m.COST_FIX_SEND_BUTTON });
		const sent = fetchMock.mock.calls.find(([url, init]) => String(url).includes("/send") && init?.method === "POST");
		expect(JSON.parse(sent![1].body)).toEqual({ fingerprint: "a", channelId: "ch_1" });
	});

	it("does not offer sending to someone who may not send", async () => {
		respond({ findings: [f("a", "cost.select-star", "SELECT * reads every column", "LOW", 40)], byRule: [], truncated: false, noScans: false, runtime: RUNTIME }, { channels: SEND.channels, canSend: false });
		render(<CostPatterns />);
		fireEvent.click(await screen.findByRole("button", { name: m.COST_FIX_OPEN }));
		expect(screen.getByRole("button", { name: m.COST_FIX_COPY })).toBeTruthy();
		expect(screen.queryByRole("combobox", { name: m.COST_FIX_SEND })).toBeNull();
	});
});
