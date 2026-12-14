/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import ServicesPage, { sortServices } from "@/components/(playground)/apm/services-page";
import ServicePerformance from "@/components/(playground)/apm/service-performance";
import { apdexTone, errorTone, fmtMs } from "@/components/(playground)/apm/format";
import type { ServiceRow } from "@/lib/apm/shared";
import * as en from "@/constants/messages/en";

// SHIELD: APM — the Services list and an app's Performance tab.

jest.mock("next/navigation", () => ({ ...jest.requireActual("next/navigation"), useRouter: () => ({ push: jest.fn() }) }));
jest.mock("recharts", () => {
	const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return { ResponsiveContainer: Box, AreaChart: Box, LineChart: Box, BarChart: Box, Bar: Box, ReferenceLine: Box, CartesianGrid: Box, XAxis: Box, YAxis: Box, Tooltip: Box, Area: Box, Line: Box };
});

const row = (service: string, perSecond: number, errorRate: number, p95: number | null): ServiceRow => ({
	service,
	environment: "prod",
	agentKey: `${service}-key`,
	requests: perSecond * 3600,
	perSecond,
	errorRate,
	p50: p95 == null ? null : p95 / 2,
	p95,
	p99: p95 == null ? null : p95 * 2,
	apdex: 0.97,
	lastSeen: Date.now() - 30_000,
});

const respond = (data: unknown) =>
	jest.fn(async () => ({ ok: true, json: async () => ({ data }) })) as unknown as typeof fetch;

it("sorts services by any column", () => {
	const rows = [row("b", 1, 0.2, 300), row("a", 5, 0, 100), row("c", 3, 0.01, null)];
	expect(sortServices(rows, "perSecond", true).map((r) => r.service)).toEqual(["a", "c", "b"]);
	expect(sortServices(rows, "service", false).map((r) => r.service)).toEqual(["a", "b", "c"]);
	expect(sortServices(rows, "p95", true).map((r) => r.service)).toEqual(["b", "a", "c"]);
});

it("formats latency, errors and Apdex", () => {
	expect(fmtMs(12.34)).toBe("12.3 ms");
	expect(fmtMs(1500)).toBe("1.50 s");
	expect(fmtMs(null)).toBe("—");
	expect(errorTone(0.1)).toContain("rose");
	expect(apdexTone(0.5)).toContain("rose");
	expect(apdexTone(0.99)).toContain("emerald");
});

it("lists services, links each to its app, and filters by name", async () => {
	global.fetch = respond({ range: "1h", services: [row("checkout", 12, 0.002, 120), row("orders", 3, 0.08, 900)] });
	await act(async () => {
		render(<ServicesPage />);
	});
	// SHIELD: workspace isolation — the app page is Security's; a service opens its traces in Engineering.
	const link = screen.getByTitle(en.APM_OPEN_APP_TRACES("checkout"));
	expect(link.getAttribute("href")).toBe("/logs/traces?services=checkout");
	expect(screen.getByText("8.00%").className).toContain("rose");
	fireEvent.change(screen.getByLabelText(en.APM_SEARCH), { target: { value: "ord" } });
	expect(screen.queryByTitle(en.APM_OPEN_APP_TRACES("checkout"))).toBeNull();
	expect(screen.getByTitle(en.APM_OPEN_APP_TRACES("orders"))).toBeTruthy();
});

it("says what to do when no service reported", async () => {
	global.fetch = respond({ range: "1h", services: [] });
	await act(async () => {
		render(<ServicesPage />);
	});
	expect(screen.getByText(en.APM_EMPTY)).toBeTruthy();
});

it("shows an error with a retry", async () => {
	global.fetch = jest.fn(async () => ({ ok: false, json: async () => ({ err: "down" }) })) as unknown as typeof fetch;
	await act(async () => {
		render(<ServicesPage />);
	});
	expect(screen.getByRole("alert").textContent).toContain("down");
	expect(screen.getByText(en.APM_RETRY)).toBeTruthy();
});

it("shows an app's operations, database and external calls", async () => {
	const lat = { p50: 10, p95: 40, p99: 90 };
	global.fetch = respond({
		service: "orders",
		range: "1h",
		bucketSec: 60,
		series: [{ at: Date.now(), requests: 60, errorRate: 0, ...lat }],
		operations: [{ operation: "GET /orders/{id}", requests: 60, perSecond: 1, errorRate: 0, timeShare: 1, apdex: 1, ...lat }],
		databases: [{ target: "postgresql", operation: "SELECT orders", calls: 60, errorRate: 0, timeShare: 1, ...lat }],
		externals: [],
		partial: ["externals"],
	});
	await act(async () => {
		render(<ServicePerformance service="orders" />);
	});
	expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe("/api/telemetry/services/detail?service=orders&range=1h");
	expect(screen.getByText("GET /orders/{id}")).toBeTruthy();
	expect(screen.getByText("SELECT orders")).toBeTruthy();
	expect(screen.getByText(en.APM_EXTERNALS_EMPTY)).toBeTruthy();
	expect(screen.getByText(en.APM_PARTIAL("externals"))).toBeTruthy();
});

// SHIELD: eBPF request telemetry.
it("labels services traced with eBPF and links one without an SDK to its setup", async () => {
	global.fetch = respond({
		range: "1h",
		services: [
			{ ...row("billing", 2, 0, 50), telemetrySource: "ebpf", runtime: "python" },
			{ ...row("orders", 3, 0, 80), telemetrySource: "both" },
			row("checkout", 12, 0, 120),
		],
	});
	await act(async () => {
		render(<ServicesPage />);
	});
	expect(screen.getAllByText(en.APM_EBPF_BADGE)).toHaveLength(2);
	const upgrade = screen.getAllByText(en.APM_UPGRADE_SDK);
	expect(upgrade).toHaveLength(1);
	expect(upgrade[0].getAttribute("href")).toBe("https://docs.shield360.ai/latest/sdk/zero-code-setup");
});

// SHIELD: APM — errors grouped with their latest trace, the latency spread and deploys.
it("shows grouped errors with their latest trace, and the deploys in the range", async () => {
	const lat = { p50: 10, p95: 40, p99: 90 };
	const at = Date.now() - 600_000;
	global.fetch = respond({
		service: "orders",
		range: "1h",
		bucketSec: 60,
		series: [
			{ at, requests: 60, errorRate: 0.1, ...lat },
			{ at: at + 60_000, requests: 60, errorRate: 0, ...lat },
		],
		operations: [],
		databases: [],
		externals: [],
		errors: [{ operation: "GET /orders", type: "TimeoutError", message: "upstream timed out", count: 4, lastSeen: at, traceId: "t9", spanId: "s9" }],
		histogram: [{ fromMs: 10, toMs: 15.8, requests: 50, errors: 4 }],
		deploys: [{ version: "1.1.0", at: at + 61_000, revision: "abc" }],
		partial: [],
	});
	await act(async () => {
		render(<ServicePerformance service="orders" />);
	});
	expect(screen.getByText(/TimeoutError: upstream timed out/)).toBeTruthy();
	expect(screen.getByRole("link", { name: en.APM_OPEN_TRACE }).getAttribute("href")).toContain("/telemetry/traces/s9?");
	expect(screen.getByText(new RegExp(en.APM_DEPLOYS(1)))).toBeTruthy();
	expect(screen.getByText(en.APM_CHART_DISTRIBUTION)).toBeTruthy();
});

// SHIELD: cost behind everything — the list renders first, then one cost read for every service on it.
it("reads every service's cost in one request after the list renders, and labels each figure", async () => {
	const calls: string[] = [];
	global.fetch = jest.fn(async (url: string) => {
		calls.push(url);
		if (url.startsWith("/api/telemetry/cost")) {
			return {
				ok: true,
				status: 200,
				json: async () => ({
					data: {
						kind: "service",
						window: { start: "2026-11-17T11:00:00Z", end: "2026-11-17T12:00:00Z" },
						scope: "project",
						currency: "USD",
						costs: { checkout: { amount: 6, label: "estimated", parts: [{ source: "ai_usage", amount: 2 }, { source: "compute", amount: 4, basis: "billed" }] } },
						partial: [],
						asOf: "2026-11-17T12:00:00Z",
					},
				}),
			};
		}
		return { ok: true, status: 200, json: async () => ({ data: { range: "1h", services: [row("checkout", 12, 0.002, 120), row("orders", 3, 0.08, 900)] } }) };
	}) as unknown as typeof fetch;
	await act(async () => {
		render(<ServicesPage />);
	});
	const costCalls = calls.filter((u) => u.startsWith("/api/telemetry/cost"));
	expect(costCalls).toEqual(["/api/telemetry/cost?kind=service&id=checkout&id=orders&range=1h"]);
	expect(screen.getByText("$6.00")).toBeTruthy();
	expect(screen.getByText(en.COST_LABEL.estimated)).toBeTruthy();
	// A service with nothing priced says so, not $0.
	expect(screen.getAllByTitle(en.COST_NONE_TITLE).length).toBe(1);
	// Filtering the list does not read again.
	fireEvent.change(screen.getByLabelText(en.APM_SEARCH), { target: { value: "ord" } });
	expect(calls.filter((u) => u.startsWith("/api/telemetry/cost")).length).toBe(1);
});
