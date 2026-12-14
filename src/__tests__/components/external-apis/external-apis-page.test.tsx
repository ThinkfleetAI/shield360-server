/** @jest-environment jsdom */
// SHIELD: external APIs — the page: how to get client spans when there are
// none, each cost labelled an estimate with its source, costs hidden for a
// caller who may not see them, and the filters reaching the request.

import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import ExternalApisPage, { overviewUrl, sortHosts } from "@/components/(playground)/external-apis/external-apis-page";
import getMessage from "@/constants/messages";
import type { ExternalApiRow, ExternalApisOverview } from "@/lib/external-apis/shared";

jest.mock("@/components/(playground)/apm/app-picker", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/external-apis/host-detail", () => ({ __esModule: true, default: () => null }));

const m = getMessage();

const row = (over: Partial<ExternalApiRow>): ExternalApiRow => ({
	host: "api.stripe.com",
	kind: "api",
	provider: "",
	calls: 100,
	perSecond: 0.03,
	errors: 2,
	errorRate: 0.02,
	p50: 100,
	p95: 200,
	p99: 300,
	statusCodes: [{ code: "200", calls: 98 }],
	services: ["billing"],
	serviceCount: 1,
	lastSeen: null,
	cost: null,
	...over,
});

function respond(data: Partial<ExternalApisOverview>) {
	const body: ExternalApisOverview = { range: "1h", service: null, errorsOnly: false, hosts: [], costs: "ok", ledger: null, canManagePrices: false, partial: [], ...data };
	(global as any).fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data: body }) }));
}

describe("External APIs page", () => {
	it("says how to get client spans when there are none", async () => {
		respond({ hosts: [] });
		render(<ExternalApisPage />);
		expect(await screen.findByText(m.EXTERNAL_API_EMPTY_TITLE)).toBeTruthy();
		expect(screen.getByText(m.EXTERNAL_API_EMPTY_COMMAND)).toBeTruthy();
		expect(screen.getByText(m.EXTERNAL_API_EMPTY_DOCS).getAttribute("href")).toContain("zero-code-setup");
	});

	it("labels each cost an estimate with its source", async () => {
		respond({
			hosts: [
				row({ cost: { amount: 50, basis: "rate", estimated: true, price: 0.5, unit: "call" } }),
				row({ host: "api.openai.com", kind: "ai", provider: "openai", cost: { amount: 12.5, basis: "usage", estimated: true, vendor: "openai" } }),
			],
		});
		render(<ExternalApisPage />);
		expect(await screen.findByText("$50.00")).toBeTruthy();
		expect(screen.getAllByText(m.EXTERNAL_API_COST_ESTIMATED).length).toBeGreaterThanOrEqual(2);
		// SHIELD: cost behind everything — the shared cost chip: each figure is a labelled button whose tooltip explains it.
		expect(screen.getByRole("button", { name: `${m.COST_TOOLTIP_TITLE(m.COST_LABEL.estimated)}: $12.50` })).toBeTruthy();
		expect(m.COST_ESTIMATE_NOTE).toMatch(/not a bill/i);
		expect(screen.getByText(m.EXTERNAL_API_COST_NOTE)).toBeTruthy();
		expect(screen.getByText(m.EXTERNAL_API_KIND_AI)).toBeTruthy();
	});

	it("hides costs for a caller who may not see them", async () => {
		respond({ costs: "denied", hosts: [row({})] });
		render(<ExternalApisPage />);
		expect(await screen.findByText(m.EXTERNAL_API_COSTS_DENIED)).toBeTruthy();
		expect(screen.queryByText(m.EXTERNAL_API_COL_COST)).toBeNull();
	});

	it("asks for hosts with errors only when the switch is on", async () => {
		respond({ hosts: [row({})] });
		render(<ExternalApisPage />);
		await screen.findByText("api.stripe.com");
		fireEvent.click(screen.getByRole("switch"));
		await waitFor(() => expect(((global as any).fetch as jest.Mock).mock.calls.some(([u]) => String(u).includes("errors=1"))).toBe(true));
	});
});

describe("helpers", () => {
	it("builds the list URL from the filters", () => {
		expect(overviewUrl("1h", null, false)).toBe("/api/telemetry/external-apis?range=1h");
		expect(overviewUrl("24h", "check out", true)).toBe("/api/telemetry/external-apis?range=24h&service=check+out&errors=1");
	});

	it("sorts by cost with unpriced hosts last", () => {
		const rows = [row({ host: "a.com" }), row({ host: "b.com", cost: { amount: 3, basis: "rate", estimated: true } }), row({ host: "c.com", cost: { amount: 9, basis: "usage", estimated: true } })];
		expect(sortHosts(rows, "cost", true).map((r) => r.host)).toEqual(["c.com", "b.com", "a.com"]);
	});
});
