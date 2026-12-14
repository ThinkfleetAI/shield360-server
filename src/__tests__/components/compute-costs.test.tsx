/**
 * @jest-environment jsdom
 */
// SHIELD: compute cost — Costs → Compute: loading, error, the empty state that
// says how to turn the metrics on, and a report with each cluster's basis, the
// app table and the right-sizing findings.

const fetchState: { data?: unknown; error?: unknown; isFetched?: boolean; isLoading?: boolean } = {};
const fireRequest = jest.fn();

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/hooks/useFetchWrapper", () => () => ({ fireRequest, ...fetchState }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("sonner", () => ({ toast: { success: jest.fn() } }));
jest.mock("@/helpers/client/filter", () => ({ getFilterParamsForDashboard: () => ({ timeLimit: { start: "a", end: "b" } }) }));

import { fireEvent, render, screen } from "@testing-library/react";
import ComputeCosts, { bytes, cores } from "@/components/(playground)/costs/compute-costs";
import * as m from "@/constants/messages/en";
import type { ComputeCostReport } from "@/lib/platform/compute-cost/shared";
import { useRootStore } from "@/store";

const GIB = 1024 ** 3;

const REPORT: ComputeCostReport = {
	window: { start: "2026-11-01T00:00:00.000Z", end: "2026-11-02T00:00:00.000Z" },
	hours: 24,
	currency: "USD",
	clusters: [
		{
			cluster: "prod",
			basis: "billed",
			rates: { cpuCoreHour: 0.04, memGiBHour: 0.005 },
			billProject: "prod",
			capacityKnown: true,
			requestsKnown: true,
			capacity: 120,
			allocated: 80,
			idle: 40,
			overhead: 6,
			nodes: 3,
			pods: 12,
		},
		{
			cluster: "(unnamed)",
			basis: "list",
			rates: { cpuCoreHour: 0.031611, memGiBHour: 0.004237 },
			billProject: null,
			capacityKnown: false,
			requestsKnown: false,
			capacity: null,
			allocated: 5,
			idle: null,
			overhead: 0,
			nodes: 0,
			pods: 2,
		},
	],
	apps: [{ app: "shop-api", source: "traces", clusters: ["prod"], namespaces: ["shop"], pods: 4, cost: 60, cpuCost: 40, memoryCost: 10, servicesCost: 7, serversCost: 3, monthly: 1825, efficiency: 0.31, services: [{ service: "Amazon RDS", amount: 7 }] }],
	sizing: [
		{
			key: "prod/shop/api",
			workload: "api",
			namespace: "shop",
			cluster: "prod",
			app: "shop-api",
			pods: 4,
			podNames: ["api-1", "api-2"],
			cpuRequest: 2,
			cpuP95: 0.3,
			cpuSuggested: 0.36,
			memoryRequest: 4 * GIB,
			memoryTypical: 0.5 * GIB,
			memoryPeak: 2 * GIB,
			memorySuggested: 2.3 * GIB,
			monthlySaving: 210,
			flags: ["over", "spiky"],
		},
	],
	servers: [{ name: "vm-1", kind: "host", basis: "list", apps: ["shop-api"], cost: 3, cores: 2, memoryBytes: 8 * GIB, inBill: false }],
	unassigned: [{ project: "marketing", amount: 24, services: [{ service: "Amazon CloudFront", amount: 24 }] }],
	totals: { cost: 85, idle: 40, overhead: 6, unassigned: 24, monthly: 3802, monthlySaving: 210 },
	requests: {
		routes: [{ app: "shop-api", route: "POST /export", requests: 120, share: 0.6, cost: 36, monthly: 1095, perThousand: 300 }],
		customers: [{ customer: "t-1", name: "Acme Corp", requests: 80, cost: 20, monthly: 608, apps: [{ app: "shop-api", cost: 20 }] }],
		untagged: { customer: "", name: null, requests: 40, cost: 16, monthly: 486, apps: [{ app: "shop-api", cost: 16 }] },
		unsplitApps: ["batch"],
	},
	empty: false,
	truncated: false,
};

const STATE = {
	filter: { details: { timeLimit: { start: new Date("2026-11-01"), end: new Date("2026-11-02") } } },
	databaseConfig: { ping: { status: "success" } },
};

beforeEach(() => {
	fireRequest.mockReset();
	for (const key of Object.keys(fetchState)) delete fetchState[key as keyof typeof fetchState];
	(useRootStore as unknown as jest.Mock).mockImplementation((selector) => selector(STATE));
});

describe("ComputeCosts", () => {
	it("asks for the report for the filter's window", () => {
		Object.assign(fetchState, { isLoading: true });
		render(<ComputeCosts />);
		expect(fireRequest).toHaveBeenCalledWith(expect.objectContaining({ url: "/api/costs/compute", requestType: "POST" }));
	});

	it("says when it could not load, and retries", () => {
		Object.assign(fetchState, { error: "boom", isFetched: true });
		render(<ComputeCosts />);
		fireEvent.click(screen.getByText(m.COMPUTE_COSTS_RETRY));
		expect(fireRequest).toHaveBeenCalledTimes(2);
	});

	it("says how to turn the metrics on when no pod reported", () => {
		Object.assign(fetchState, { data: { ...REPORT, empty: true, clusters: [], apps: [], sizing: [] }, isFetched: true });
		render(<ComputeCosts />);
		expect(screen.getByText(m.COMPUTE_COSTS_EMPTY)).toBeTruthy();
		expect(screen.getByText(m.COMPUTE_COSTS_EMPTY_HINT)).toBeTruthy();
	});

	it("shows each cluster's basis, the apps and the findings, and what is missing", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<ComputeCosts />);
		expect(screen.getByText(m.COMPUTE_COSTS_BASIS_BILLED("prod"))).toBeTruthy();
		expect(screen.getByText(m.COMPUTE_COSTS_BASIS_LIST)).toBeTruthy();
		expect(screen.getByText(m.COMPUTE_COSTS_UNNAMED_CLUSTER)).toBeTruthy();
		expect(screen.getAllByText("shop-api").find((el) => el.tagName === "TD" && el.getAttribute("title"))?.getAttribute("title")).toBe(m.COMPUTE_COSTS_SOURCE_TRACES);
		expect(screen.getByText(m.COMPUTE_COSTS_FLAG_OVER)).toBeTruthy();
		expect(screen.getByText(m.COMPUTE_COSTS_FLAG_SPIKY)).toBeTruthy();
		expect(screen.getByText(m.COMPUTE_COSTS_REQUESTS_MISSING)).toBeTruthy();
		expect(screen.getByText(m.COMPUTE_COSTS_CAPACITY_MISSING)).toBeTruthy();
		// The saving shows on its tile and on the workload's row.
		expect(screen.getAllByText("$210")).toHaveLength(2);
	});

	it("shows servers, what no app is named after, and the rate form only to someone who may change it", async () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		const fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ data: { rates: [], canManage: true } }) });
		(global as unknown as { fetch: unknown }).fetch = fetchMock;
		render(<ComputeCosts />);
		expect(screen.getByText("vm-1")).toBeTruthy();
		expect(screen.getByText("marketing")).toBeTruthy();
		expect(screen.getByText(m.COMPUTE_COSTS_UNASSIGNED_TITLE)).toBeTruthy();
		const edit = await screen.findAllByRole("button", { name: m.COMPUTE_COSTS_RATES_EDIT });
		// One per cluster and one for servers.
		expect(edit).toHaveLength(3);
		fireEvent.click(edit[0]);
		expect(screen.getByText(m.COMPUTE_COSTS_RATES_TITLE("prod"))).toBeTruthy();
	});

	it("hides the rate form from someone who may not change rates", async () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		const fetchMock = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ data: { rates: [], canManage: false } }) });
		(global as unknown as { fetch: unknown }).fetch = fetchMock;
		render(<ComputeCosts />);
		await screen.findByText("vm-1");
		await Promise.resolve();
		expect(screen.queryAllByRole("button", { name: m.COMPUTE_COSTS_RATES_EDIT })).toHaveLength(0);
	});

	it("shows cost by route and the cost to serve each customer", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<ComputeCosts />);
		expect(screen.getByText("POST /export")).toBeTruthy();
		expect(screen.getByText("Acme Corp")).toBeTruthy();
		expect(screen.getByText(m.COMPUTE_COSTS_UNTAGGED)).toBeTruthy();
		expect(screen.getByText(m.COMPUTE_COSTS_UNSPLIT("batch"))).toBeTruthy();
	});

	it("says how to tag requests when no customer is tagged", () => {
		Object.assign(fetchState, { data: { ...REPORT, requests: { routes: [], customers: [], untagged: null, unsplitApps: [] } }, isFetched: true });
		render(<ComputeCosts />);
		expect(screen.getByText(m.COMPUTE_COSTS_ROUTES_EMPTY)).toBeTruthy();
		expect(screen.getByText(m.COMPUTE_COSTS_CUSTOMERS_HOW)).toBeTruthy();
	});

	it("opens what runs at the peak for a spiky workload, asking about its own pods", async () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		const fetchMock = jest.fn(async (url: string) => ({
			ok: true,
			json: async () =>
				url.includes("/peak")
					? { data: { peaks: [{ pod: "api-1", at: "2026-11-01T02:00:00.000Z", memoryBytes: 2 * GIB }], typicalBytes: 0.5 * GIB, noTraces: false, suspects: [{ app: "shop-api", request: "POST /export", atPeak: 6, peakShare: 0.6, usualShare: 0.01, lift: 60 }] } }
					: { data: { rates: [], canManage: false } },
		}));
		(global as unknown as { fetch: unknown }).fetch = fetchMock;
		render(<ComputeCosts />);
		fireEvent.click(screen.getByRole("button", { name: m.COMPUTE_COSTS_PEAK_OPEN }));
		expect(await screen.findByText(m.COMPUTE_COSTS_PEAK_LIFT("60"))).toBeTruthy();
		const peakCall = fetchMock.mock.calls.find(([url]) => String(url).includes("/peak")) as unknown as [string, { body: string }];
		expect(JSON.parse(peakCall[1].body).pods).toEqual(["api-1", "api-2"]);
		expect(screen.getByText(m.COMPUTE_COSTS_PEAK_INTRO("2Gi", "512Mi"))).toBeTruthy();
	});

	it("writes cores and bytes the way Kubernetes does", () => {
		expect(cores(0.25)).toBe("250m");
		expect(cores(1.5)).toBe("1.5");
		expect(cores(null)).toBe("—");
		expect(bytes(512 * 1024 ** 2)).toBe("512Mi");
		expect(bytes(2.5 * GIB)).toBe("2.5Gi");
	});
});
