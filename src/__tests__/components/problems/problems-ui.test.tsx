/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import ProblemsPage, { applyFilter } from "@/components/(playground)/problems/problems-page";
import ProblemDetail, { timelineOf } from "@/components/(playground)/problems/problem-detail";
import ServiceMap, { healthOf } from "@/components/(playground)/apm/service-map";
import * as en from "@/constants/messages/en";
import type { ProblemDetailView, ProblemList, ProblemView } from "@/lib/problems/shared";

jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));

// SHIELD: problems — the list, the detail page and the map's problem outlines and panel.

const view = (over: Partial<ProblemView> = {}): ProblemView => ({
	id: "pb1",
	status: "open",
	title: "orders degraded · 3 services affected",
	severity: "critical",
	rootNode: "service:orders",
	rootLabel: "orders",
	signalCount: 4,
	affectedNodes: ["service:orders", "service:web"],
	affectedServices: 3,
	failedRequests: 120,
	incidentId: null,
	startedAt: "2026-11-09T10:00:00.000Z",
	lastSignalAt: "2026-11-09T10:10:00.000Z",
	closedAt: null,
	acknowledgedAt: null,
	acknowledgedByEmail: null,
	...over,
});

const list: ProblemList = {
	items: [view(), view({ id: "pb2", title: "search degraded", severity: "warning", rootNode: "service:search", rootLabel: "search", acknowledgedAt: "2026-11-09T10:20:00.000Z" })],
	counts: { open: 2, critical: 1, acknowledged: 1, closed: 0 },
};

const detail: ProblemDetailView = {
	...view({ incidentId: "inc1" }),
	rootCause: {
		node: "service:orders",
		label: "orders",
		kind: "service",
		rule: "deepest_first",
		startedAt: Date.parse("2026-11-09T10:00:00Z"),
		metrics: { requests: 600, errorRate: 0.4, p95: 900 },
		signalTypes: ["alert"],
		alternatives: [{ node: "service:web", label: "web", startedAt: Date.parse("2026-11-09T10:03:00Z"), reason: "calls_affected" }],
		topErrors: [{ operation: "POST /orders", type: "TimeoutError", message: null, count: 12, traceId: "t1", spanId: "s1" }],
		change: { kind: "deploy", label: "v42", at: "2026-11-09T09:57:00.000Z", minutesBefore: 3, sameEntity: true },
		agentKey: "abcd",
	},
	blastRadius: { nodes: [{ node: "service:web", label: "web", kind: "service", affected: true, requests: 900, errorRate: 0.2, depth: 1 }], requests: 300, failedRequests: 120 },
	signals: [
		{ type: "alert", sourceId: "al1", node: "service:web", severity: "warning", title: "web 5xx", startedAt: Date.parse("2026-11-09T10:03:00Z"), lastAt: 0, link: "/alerts" },
		{ type: "error_jump", sourceId: "orders", node: "service:orders", severity: "critical", title: "orders", startedAt: Date.parse("2026-11-09T10:00:00Z"), lastAt: 0 },
	],
	graph: { nodes: [{ id: "service:orders", label: "orders", kind: "service", affected: true, root: true }, { id: "service:web", label: "web", kind: "service", affected: true, root: false }], edges: [{ source: "service:web", target: "service:orders", requests: 300, errorRate: 0.4 }] },
	incident: { id: "inc1", title: "web incident", status: "triggered" },
	summary: null,
	canManage: true,
};

const respond = (data: unknown, ok = true) => ({ ok, json: async () => (ok ? { data } : { err: "nope" }) });

describe("problems list", () => {
	it("shows tiles, rows that open the problem, and filters by tile", async () => {
		global.fetch = jest.fn(async () => respond(list)) as unknown as typeof fetch;
		await act(async () => {
			render(<ProblemsPage />);
		});
		expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe("/api/telemetry/problems?status=open");
		expect(screen.getByText(list.items[0].title).closest("a")!.getAttribute("href")).toBe("/telemetry/problems/pb1");
		fireEvent.click(screen.getByRole("button", { name: new RegExp(en.PROBLEMS_TILES.critical) }));
		expect(screen.queryByText("search degraded")).toBeNull();
		fireEvent.click(screen.getAllByRole("button", { name: new RegExp(`^${en.PROBLEMS_TILES.closed}`) })[0]);
		await act(async () => undefined);
		expect((global.fetch as jest.Mock).mock.calls.at(-1)[0]).toBe("/api/telemetry/problems?status=closed");
	});

	it("says when there are none, and offers a retry on error", async () => {
		global.fetch = jest.fn(async () => respond({ items: [], counts: { open: 0, critical: 0, acknowledged: 0, closed: 0 } })) as unknown as typeof fetch;
		const { unmount } = render(<ProblemsPage />);
		await act(async () => undefined);
		expect(screen.getByText(en.PROBLEMS_EMPTY)).toBeTruthy();
		unmount();
		global.fetch = jest.fn(async () => respond(null, false)) as unknown as typeof fetch;
		await act(async () => {
			render(<ProblemsPage />);
		});
		expect(screen.getByRole("alert").textContent).toContain(en.PROBLEMS_LOAD_FAILED);
		expect(screen.getByRole("button", { name: en.PROBLEMS_RETRY })).toBeTruthy();
	});

	it("shows a spinner while loading", () => {
		global.fetch = jest.fn(() => new Promise(() => undefined)) as unknown as typeof fetch;
		render(<ProblemsPage />);
		expect(screen.getByRole("status")).toBeTruthy();
	});

	it("puts open problems first", () => {
		const rows = applyFilter([view({ id: "c", status: "closed", startedAt: "2026-11-10T00:00:00Z" }), view({ id: "o" })], "all");
		expect(rows.map((r) => r.id)).toEqual(["o", "c"]);
	});
});

describe("problem detail", () => {
	it("shows the root cause with its evidence, the blast radius, the incident and the actions", async () => {
		global.fetch = jest.fn(async () => respond(detail)) as unknown as typeof fetch;
		await act(async () => {
			render(<ProblemDetail id="pb1" />);
		});
		const card = screen.getByTestId("root-cause");
		expect(card.textContent).toContain(en.PROBLEM_ROOT_RULES.deepest_first);
		expect(card.textContent).toContain(en.PROBLEM_ERROR_LINE("POST /orders", "TimeoutError", 12));
		expect(card.textContent).toContain(en.PROBLEM_CHANGE_LINE(en.PROBLEM_CHANGE_KINDS.deploy, "v42", 3));
		expect(card.textContent).toContain(`web: ${en.PROBLEM_ALT_REASONS.calls_affected}`);
		expect(screen.getByText(en.PROBLEM_BLAST_SUMMARY(300, 120))).toBeTruthy();
		expect(screen.getByRole("img", { name: en.PROBLEM_MAP })).toBeTruthy();
		expect(screen.getByText(new RegExp(en.PROBLEM_OPEN_INCIDENT)).closest("a")!.getAttribute("href")).toBe("/alerts/incidents?incident=inc1");
		// SHIELD: workspace isolation — the app page is Security's: no link to it from a problem.
		expect(screen.queryByRole("link", { name: en.PROBLEM_OPEN_APP })).toBeNull();
		expect(screen.getByRole("link", { name: en.PROBLEM_OPEN_TRACE }).getAttribute("href")).toContain("/telemetry/traces/s1");
		const timeline = screen.getByTestId("problem-timeline").textContent || "";
		expect(timeline.indexOf(en.PROBLEM_TIMELINE_ROOT("orders"))).toBeLessThan(timeline.indexOf("web 5xx"));
	});

	it("acknowledges through its route and shows Rex's refusal", async () => {
		const calls: string[] = [];
		global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
			calls.push(`${init?.method || "GET"} ${url}`);
			if (String(url).endsWith("/summary")) return respond({ status: "refused", reason: "disabled" });
			return respond(detail);
		}) as unknown as typeof fetch;
		await act(async () => {
			render(<ProblemDetail id="pb1" />);
		});
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: en.PROBLEM_ACKNOWLEDGE }));
		});
		expect(calls).toContain("POST /api/telemetry/problems/pb1/acknowledge");
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: en.PROBLEM_REX_ASK }));
		});
		expect(screen.getByText(en.PROBLEM_REX_REFUSED.disabled)).toBeTruthy();
		expect(screen.getByText(en.PROBLEM_REX_ADVISORY)).toBeTruthy();
	});

	it("hides the change actions from someone who cannot manage alerts", async () => {
		global.fetch = jest.fn(async () => respond({ ...detail, canManage: false })) as unknown as typeof fetch;
		await act(async () => {
			render(<ProblemDetail id="pb1" />);
		});
		expect(screen.queryByRole("button", { name: en.PROBLEM_ACKNOWLEDGE })).toBeNull();
		expect(screen.queryByRole("button", { name: en.PROBLEM_REX_ASK })).toBeNull();
	});

	it("orders the timeline with the root's start first on a tie", () => {
		const t = timelineOf({ ...detail, acknowledgedAt: "2026-11-09T11:00:00.000Z", acknowledgedByEmail: "a@b.c" });
		expect(t[0].kind).toBe("root");
		expect(t.at(-1)!.label).toBe(en.PROBLEM_TIMELINE_ACKNOWLEDGED("a@b.c"));
	});
});

describe("service map with problems", () => {
	const map = {
		range: "1h",
		nodes: [
			{ id: "service:web", kind: "service", label: "web", agentKey: "aaaa", perSecond: 2, errorRate: 0, p95: 120, requests: 7200 },
			{ id: "service:orders", kind: "service", label: "orders", agentKey: "bbbb", perSecond: 1, errorRate: 0.4, p95: 300, requests: 3600 },
			{ id: "ai:openai", kind: "ai", label: "openai", perSecond: 0.5, errorRate: 0.1, p95: 900, requests: 1800 },
		],
		edges: [
			{ source: "service:web", target: "service:orders", perSecond: 1, errorRate: 0.4, p95: 300, requests: 3600 },
			{ source: "service:orders", target: "ai:openai", perSecond: 0.5, errorRate: 0.1, p95: 900, requests: 1800 },
		],
	};

	it("colors nodes by problem state", () => {
		expect(healthOf("service:orders", list)).toBe("root");
		expect(healthOf("service:web", list)).toBe("affected");
		expect(healthOf("ai:openai", list)).toBe("ok");
		expect(healthOf("service:orders", null)).toBe("ok");
	});

	it("opens a details panel with the node's numbers, calls and open problems", async () => {
		global.fetch = jest.fn(async (url: string) => respond(String(url).includes("/problems") ? list : map)) as unknown as typeof fetch;
		await act(async () => {
			render(<ServiceMap panel />);
		});
		fireEvent.click(screen.getByRole("button", { name: /^orders,/ }));
		const panel = screen.getByTestId("map-node-panel");
		expect(panel.textContent).toContain(en.APM_MAP_HEALTH_LABELS.root);
		expect(panel.textContent).toContain(en.APM_MAP_PANEL_CALLS_IN);
		expect(panel.textContent).toContain("openai");
		expect(screen.getByRole("link", { name: list.items[0].title }).getAttribute("href")).toBe("/telemetry/problems/pb1");
		// SHIELD: workspace isolation — the app page is Security's; the panel opens the service's traces.
		expect(screen.getByRole("link", { name: /^Traces for / }).getAttribute("href")).toMatch(/^\/logs\/traces\?services=/);
		fireEvent.click(screen.getByRole("button", { name: en.APM_MAP_PANEL_CLOSE }));
		expect(screen.queryByTestId("map-node-panel")).toBeNull();
	});

	it("shows an AI provider as a node with its numbers", async () => {
		global.fetch = jest.fn(async (url: string) => respond(String(url).includes("/problems") ? list : map)) as unknown as typeof fetch;
		await act(async () => {
			render(<ServiceMap panel />);
		});
		expect(screen.getByRole("button", { name: /^openai,/ })).toBeTruthy();
	});
});
