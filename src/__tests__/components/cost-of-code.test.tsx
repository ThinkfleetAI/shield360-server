/**
 * @jest-environment jsdom
 */

const fetchState: { data?: unknown; error?: unknown; isFetched?: boolean; isLoading?: boolean } = {};
const fireRequest = jest.fn();

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/components/common/code-block", () => ({ __esModule: true, default: ({ code }: { code: string }) => <pre>{code}</pre> }));
jest.mock("@/utils/hooks/useFetchWrapper", () => () => ({ fireRequest, ...fetchState }));
jest.mock("@/helpers/client/filter", () => ({ getFilterParamsForDashboard: () => ({ timeLimit: { start: "a", end: "b" } }) }));

import { fireEvent, render, screen } from "@testing-library/react";
import CostOfCode from "@/components/(playground)/costs/cost-of-code";
import * as m from "@/constants/messages/en";
import type { CostOfCodeReport } from "@/lib/platform/cost-of-code/types";
import { useRootStore } from "@/store";

const REPORT: CostOfCodeReport = {
	window: { start: "2026-10-03T00:00:00.000Z", end: "2026-10-10T00:00:00.000Z", days: 7, clamped: false },
	currency: "USD",
	totals: { cost: 12.5, calls: 500, pricedCalls: 500, services: 2, coverage: { entry: 0.8, route: 0.6, code: null, version: 0.5, revision: 0.5, repository: 0.4, file: 0.2 } },
	paths: [
		{
			service: "shop-api", entry: "POST /checkout", entryKind: "route", operation: "chat gpt-4o", codeFunction: "", codeFile: "", model: "gpt-4o", provider: "openai",
			calls: 400, traces: 200, errors: 0, toolCalls: 0, cost: 10, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cachedCalls: 0, inputP05: 0, inputP50: 0, outputP90: 0,
			callsFirst: 0, callsSecond: 0, inputAvgFirst: 0, inputAvgSecond: 0, outputAvgFirst: 0, outputAvgSecond: 0, costWithVersion: 0, versions: 0, repository: "", revision: "", codeLine: 0, example: { traceId: "t1", spanId: "s1" },
		},
		{
			service: "worker", entry: "", entryKind: "self", operation: "batch", codeFunction: "run", codeFile: "jobs.py", model: "gpt-4o-mini", provider: "openai",
			calls: 100, traces: 100, errors: 0, toolCalls: 0, cost: 2.5, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cachedCalls: 0, inputP05: 0, inputP50: 0, outputP90: 0,
			callsFirst: 0, callsSecond: 0, inputAvgFirst: 0, inputAvgSecond: 0, outputAvgFirst: 0, outputAvgSecond: 0, costWithVersion: 0, versions: 0, repository: "", revision: "", codeLine: 0, example: null,
		},
	],
	truncated: false,
	findings: [
		{
			id: "redundant_calls|shop-api||chat gpt-4o|gpt-4o", detector: "redundant_calls", service: "shop-api", operation: "chat gpt-4o", model: "gpt-4o", provider: "openai",
			entry: "POST /checkout", windowWaste: 5, monthlyLow: 10.71, monthlyHigh: 21.43, confidence: "medium", priceBasis: "recorded",
			metrics: { groups: 200, calls: 400, extraCalls: 200, contentMatched: 0 }, examples: [{ traceId: "t1", spanId: "s1" }],
		},
	],
	savings: { monthlyLow: 10.71, monthlyHigh: 21.43 },
	pricesAvailable: false,
	versions: [
		{
			service: "shop-api", version: "1.5.0", revision: "b".repeat(40), repository: "https://github.com/acme/shop", refName: "main", calls: 300, requests: 100,
			cost: 6, inputTokens: 30000, outputTokens: 3000, errors: 0, firstSeen: "2026-10-08T00:00:00.000Z", lastSeen: "2026-10-10T00:00:00.000Z", example: { traceId: "t2", spanId: "s2" },
		},
		{
			service: "shop-api", version: "1.4.2", revision: "a".repeat(40), repository: "https://github.com/acme/shop", refName: "main", calls: 100, requests: 100,
			cost: 4, inputTokens: 20000, outputTokens: 2000, errors: 0, firstSeen: "2026-10-03T00:00:00.000Z", lastSeen: "2026-10-08T00:00:00.000Z", example: null,
		},
	],
	comparisons: [],
	authorship: {
		status: "available", matchedFiles: 1, unmatchedFiles: 1, agentAtLeast: 0.7, humanAtMost: 0.3,
		buckets: [
			{ bucket: "agent", paths: 1, calls: 100, requests: 100, cost: 2.5, costPerCall: 0.025 },
			{ bucket: "unknown", paths: 1, calls: 400, requests: 200, cost: 10, costPerCall: 0.025 },
		],
		files: [{ file: "jobs.py", repoKey: "github.com/acme/shop", repoPath: "worker/jobs.py", addedLines: 100, agentLines: 90, agentShare: 0.9, bucket: "agent", cost: 2.5 }],
	},
};
REPORT.comparisons = [
	{
		service: "shop-api",
		latest: { ...REPORT.versions[0], costPerRequest: 0.06, tokensPerRequest: 330, callsPerRequest: 3 },
		previous: { ...REPORT.versions[1], costPerRequest: 0.04, tokensPerRequest: 220, callsPerRequest: 1 },
		enoughTraffic: true,
		delta: { costPerRequest: 0.02, costPerRequestPct: 0.5, tokensPerRequest: 110, tokensPerRequestPct: 0.5, callsPerRequest: 2, callsPerRequestPct: 2, monthlyCost: 30 },
		release: {
			status: "attributed", repoKey: "github.com/acme/shop", fromRevision: "a".repeat(40), toRevision: "b".repeat(40), truncated: false, addedLines: 100, agentLines: 70, agentShare: 0.7,
			commits: [{ sha: "c".repeat(40), committedAt: "2026-10-07T00:00:00.000Z", addedLines: 100, agentLines: 70, agentShare: 0.7, url: "https://github.com/acme/shop/commit/" + "c".repeat(40) }],
		},
	},
];

// One state object, as the real store keeps: a new Date each render would read as a new range.
const STATE = {
	filter: { details: { timeLimit: { start: new Date("2026-10-03"), end: new Date("2026-10-10") } } },
	databaseConfig: { ping: { status: "success" } },
};

beforeEach(() => {
	fireRequest.mockReset();
	for (const key of Object.keys(fetchState)) delete fetchState[key as keyof typeof fetchState];
	(useRootStore as unknown as jest.Mock).mockImplementation((selector) => selector(STATE));
});

describe("CostOfCode", () => {
	it("asks for the report once the database is reachable", () => {
		Object.assign(fetchState, { isLoading: true });
		render(<CostOfCode />);
		expect(fireRequest).toHaveBeenCalledWith(expect.objectContaining({ url: "/api/costs/code", requestType: "POST" }));
		expect(JSON.parse(fireRequest.mock.calls[0][0].body)).toEqual({ timeLimit: { start: "a", end: "b" }, service: "" });
		expect(screen.getByText("Loading...")).toBeTruthy();
	});

	it("shows findings with savings, evidence and hotspots", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<CostOfCode />);
		expect(screen.getByText(m.COST_OF_CODE_DETECTOR_REDUNDANT)).toBeTruthy();
		expect(screen.getAllByText("$10.71–$21.43 a month").length).toBeGreaterThan(0);
		expect(screen.getByText(m.COST_OF_CODE_REDUNDANT_EVIDENCE(200, 200, false), { exact: false })).toBeTruthy();
		// SHIELD: workspace isolation — the example traces are Engineering's pages: not linked from Finance.
		expect(Array.from(document.querySelectorAll("a")).some((a) => (a.getAttribute("href") || "").startsWith("/telemetry"))).toBe(false);
		expect(screen.getByText("POST /checkout")).toBeTruthy();
		expect(screen.getByText(m.COST_OF_CODE_ENTRY_SELF)).toBeTruthy();
		expect(screen.getByText("jobs.py:run")).toBeTruthy();
		expect(screen.getByText(m.COST_OF_CODE_NO_PRICES)).toBeTruthy();
		expect(screen.getByText(m.COST_OF_CODE_AUTHORSHIP_TITLE)).toBeTruthy();
	});

	it("compares builds and ties the release to its commits", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<CostOfCode />);
		expect(screen.getByText(m.COST_OF_CODE_VERSIONS_TITLE)).toBeTruthy();
		expect(screen.getByText("1.5.0")).toBeTruthy();
		expect(screen.getAllByText("+50%").length).toBe(2);
		expect(screen.getByText("+$30.00")).toBeTruthy();
		expect(screen.getByText(m.COST_OF_CODE_RELEASE_SUMMARY(1, "70%", false))).toBeTruthy();
		expect(screen.getByText("c".repeat(12)).closest("a")?.getAttribute("href")).toBe("https://github.com/acme/shop/commit/" + "c".repeat(40));
	});

	it("shows cost by authorship of the calling file, with its method", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<CostOfCode />);
		expect(screen.getByText(m.COST_OF_CODE_AUTHORSHIP_METHOD("70%", "30%"))).toBeTruthy();
		expect(screen.getByText(m.COST_OF_CODE_BUCKET_AGENT)).toBeTruthy();
		expect(screen.getByText("worker/jobs.py")).toBeTruthy();
		expect(screen.getByText(m.COST_OF_CODE_AUTHORSHIP_UNMATCHED(1))).toBeTruthy();
		expect(screen.getByText(m.COST_OF_CODE_COVERAGE_REVISION)).toBeTruthy();
	});

	it("says why authorship is missing", () => {
		Object.assign(fetchState, { data: { ...REPORT, authorship: { ...REPORT.authorship, status: "no_access", buckets: [], files: [] } }, isFetched: true });
		render(<CostOfCode />);
		expect(screen.getByText(m.COST_OF_CODE_AUTHORSHIP_NO_ACCESS)).toBeTruthy();
	});

	it("groups by build and by file", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<CostOfCode />);
		fireEvent.change(screen.getByLabelText(m.COST_OF_CODE_GROUP_BY), { target: { value: "version" } });
		expect(screen.getByText("b".repeat(12))).toBeTruthy();
		fireEvent.change(screen.getByLabelText(m.COST_OF_CODE_GROUP_BY), { target: { value: "file" } });
		expect(screen.getByText(m.COST_OF_CODE_CODE_NOT_REPORTED)).toBeTruthy();
	});

	it("regroups the hotspots without asking again", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<CostOfCode />);
		const calls = fireRequest.mock.calls.length;
		fireEvent.change(screen.getByLabelText(m.COST_OF_CODE_GROUP_BY), { target: { value: "model" } });
		expect(screen.queryByText("POST /checkout")).toBeNull();
		expect(screen.getByText("gpt-4o-mini")).toBeTruthy();
		expect(fireRequest.mock.calls.length).toBe(calls);
	});

	it("explains an empty range", () => {
		Object.assign(fetchState, { data: { ...REPORT, paths: [], findings: [] }, isFetched: true });
		render(<CostOfCode />);
		expect(screen.getByText(m.COST_OF_CODE_EMPTY)).toBeTruthy();
	});

	it("opens the setup steps when there is nothing to show", () => {
		Object.assign(fetchState, { data: { ...REPORT, paths: [], findings: [] }, isFetched: true });
		render(<CostOfCode />);
		expect(screen.getByText(m.COST_OF_CODE_SETUP_STEP_KEY)).toBeTruthy();
		// The snippet names this deployment's own URL, not a placeholder.
		expect(screen.getByText(new RegExp(`SHIELD360_URL=${window.location.origin}`))).toBeTruthy();
		expect(screen.getByText(m.COST_OF_CODE_SETUP_NOT_HERE)).toBeTruthy();
	});

	it("keeps the setup steps folded once there is data, one click away", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<CostOfCode />);
		expect(screen.queryByText(m.COST_OF_CODE_SETUP_STEP_KEY)).toBeNull();
		fireEvent.click(screen.getByText(m.COST_OF_CODE_SETUP_SHOW));
		expect(screen.getByText(m.COST_OF_CODE_SETUP_STEP_KEY)).toBeTruthy();
	});

	it("says when there is no waste", () => {
		Object.assign(fetchState, { data: { ...REPORT, findings: [], savings: { monthlyLow: 0, monthlyHigh: 0 } }, isFetched: true });
		render(<CostOfCode />);
		expect(screen.getByText(m.COST_OF_CODE_NO_FINDINGS)).toBeTruthy();
	});

	it("offers a retry when the report fails", () => {
		Object.assign(fetchState, { error: "Operation failed!", isFetched: true });
		render(<CostOfCode />);
		expect(screen.getByText(m.COST_OF_CODE_LOAD_FAILED)).toBeTruthy();
		const calls = fireRequest.mock.calls.length;
		fireEvent.click(screen.getByText(m.COST_OF_CODE_RETRY));
		expect(fireRequest.mock.calls.length).toBe(calls + 1);
	});
});
