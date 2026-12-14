/** @jest-environment jsdom */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import ProblemDetail from "@/components/(playground)/problems/problem-detail";
import * as en from "@/constants/messages/en";
import type { ProblemDetailView } from "@/lib/problems/shared";
import type { Investigation, RootInvestigation } from "@/lib/problems/investigation-shared";

jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("next/navigation", () => ({ usePathname: () => "/telemetry/problems/pb1" }));

// SHIELD: problem investigation — every timeline entry and signal opens its
// panel (the right kind for each), the root card's change and errors open the
// root investigation at that part, the panel is deep-linked by ?event=, and a
// record Security owns shows a summary with no link out of Engineering.

const T0 = Date.parse("2026-11-18T10:00:00Z");
const MIN = 60_000;

const detail: ProblemDetailView = {
	id: "pb1",
	status: "open",
	title: "demo-saas degraded · 1 service affected",
	severity: "critical",
	rootNode: "service:demo-saas",
	rootLabel: "demo-saas",
	signalCount: 4,
	affectedNodes: ["service:demo-saas"],
	affectedServices: 1,
	failedRequests: 10,
	incidentId: null,
	startedAt: new Date(T0).toISOString(),
	lastSignalAt: new Date(T0 + 20 * MIN).toISOString(),
	closedAt: null,
	acknowledgedAt: null,
	acknowledgedByEmail: null,
	rootCause: {
		node: "service:demo-saas",
		label: "demo-saas",
		kind: "service",
		rule: "only_node",
		startedAt: T0,
		metrics: { requests: 600, errorRate: 0.2, p95: 900 },
		signalTypes: ["anomaly"],
		alternatives: [],
		topErrors: [{ operation: "POST /scan", type: "TimeoutError", message: null, count: 12, traceId: "t1", spanId: "s1" }],
		change: { kind: "config", label: "code_security.scan.create", at: new Date(T0 - 60 * MIN).toISOString(), minutesBefore: 60, sameEntity: false },
	},
	blastRadius: { nodes: [], requests: 0, failedRequests: 0 },
	signals: [
		{ type: "anomaly", sourceId: "bf1", node: "service:demo-saas", severity: "warning", title: "latency_p95 spike", startedAt: T0 + 2 * MIN, lastAt: T0 + 10 * MIN },
		{ type: "alert", sourceId: "al1", node: "service:demo-saas", severity: "critical", title: "demo 5xx", startedAt: T0 + 5 * MIN, lastAt: T0 + 9 * MIN, link: "/alerts" },
		{ type: "detection", sourceId: "bf9", node: "service:demo-saas", severity: "warning", title: "Virtual patch seen", startedAt: T0 + 6 * MIN, lastAt: T0 + 7 * MIN, link: "/detections" },
		{ type: "error_jump", sourceId: "demo-saas", node: "service:demo-saas", severity: "critical", title: "demo-saas", startedAt: T0 + MIN, lastAt: T0 + 9 * MIN, value: 0.2 },
	],
	graph: { nodes: [], edges: [] },
	incident: null,
	summary: null,
	canManage: true,
};

const facts = (type: "anomaly" | "alert" | "detection" | "error_jump") => {
	const s = detail.signals.find((x) => x.type === type)!;
	return { type, title: s.title, node: s.node, severity: s.severity, startedAt: s.startedAt, lastAt: s.lastAt, value: s.value ?? null };
};

const red = { requests: 600, perMinute: 10, errorRate: 0.01, p50: 50, p95: 120, p99: 300 };
const root: RootInvestigation = {
	kind: "root",
	node: "service:demo-saas",
	label: "demo-saas",
	service: "demo-saas",
	windows: { baseline: { from: T0 - 60 * MIN, to: T0 }, degraded: { from: T0, to: T0 + 30 * MIN }, truncated: false },
	red: { before: red, after: { ...red, perMinute: 30, errorRate: 0.2, p95: 900 } },
	charts: { requests: { points: [], band: null }, errorRate: { points: [], band: null }, p95: { points: [{ at: T0 - 30 * MIN, value: 120 }, { at: T0 + 10 * MIN, value: 900 }], band: { expected: 120, low: 100, high: 140 } }, bucketSec: 60 },
	endpoints: [],
	dependencies: [],
	errors: [{ operation: "POST /scan", type: "TimeoutError", before: 2, after: 100, isNew: false, traceId: "t1", spanId: "s1" }],
	patterns: [],
	logs: [{ Timestamp: "2026-11-18 10:04:00", SeverityText: "ERROR", ServiceName: "demo-saas", Body: "scan queue full", TraceId: "", SpanId: "", LogAttributes: {}, ResourceAttributes: {} }],
	infra: { hosts: [], instancesBefore: 2, instancesAfter: 2, newInstances: 0, goneInstances: 0, places: [] },
	changes: [{ kind: "config", label: "code_security.scan.create", at: T0 - 60 * MIN, minutesBefore: 60, sameEntity: false }],
	traces: { slowest: [{ traceId: "t9", spanId: "s9", operation: "POST /scan", ms: 2400, error: false, at: T0 + 3 * MIN }], failing: [] },
	causes: [{ kind: "change", strength: 0.6, section: "changes", change: { kind: "config", label: "code_security.scan.create", at: T0 - 60 * MIN, minutesBefore: 60, sameEntity: false } }],
	partial: [],
};

const answers: Record<string, Investigation> = {
	root,
	"anomaly:bf1": {
		kind: "metric",
		signal: facts("anomaly"),
		metric: "latency_p95",
		change: "spike",
		service: "demo-saas",
		link: "/telemetry/behavior?finding=bf1",
		windows: { chart: { from: T0 - 90 * MIN, to: T0 + 60 * MIN }, before: { from: T0 - 60 * MIN, to: T0 }, spike: { from: T0 + 2 * MIN, to: T0 + 10 * MIN } },
		series: { points: [{ at: T0, value: 900 }], band: { expected: 120, low: 90, high: 150 } },
		threshold: 500,
		expected: 120,
		observed: 900,
		endpoints: [],
		patterns: [],
		traces: { slowest: [], failing: [] },
		logs: [],
		partial: [],
	},
	"alert:al1": {
		kind: "alert",
		signal: facts("alert"),
		alert: { kind: "span.health", status: "firing", value: 0.2, occurrences: 4, firedAt: T0 + 5 * MIN, lastSeenAt: T0 + 9 * MIN, resolvedAt: null, rule: { name: "demo 5xx", type: "span.health", condition: [{ key: "threshold", value: "0.05" }] }, attributes: [], link: "/alerts" },
		service: "demo-saas",
		window: { from: T0, to: T0 + 10 * MIN },
		traces: { slowest: [], failing: [] },
		logs: [],
		partial: [],
	},
	"detection:bf9": { kind: "elsewhere", signal: facts("detection"), service: "demo-saas", count: 3, firstSeen: T0 + 6 * MIN, lastSeen: T0 + 7 * MIN },
	"error_jump:demo-saas": {
		kind: "metric",
		signal: facts("error_jump"),
		metric: "error_rate",
		change: "jump",
		service: "demo-saas",
		link: null,
		windows: { chart: { from: T0 - 90 * MIN, to: T0 + 60 * MIN }, before: { from: T0 - 60 * MIN, to: T0 }, spike: { from: T0 + MIN, to: T0 + 9 * MIN } },
		series: { points: [], band: null },
		threshold: 0.05,
		expected: 0.01,
		observed: 0.2,
		endpoints: [],
		patterns: [],
		traces: { slowest: [], failing: [] },
		logs: [],
		partial: [],
	},
};

const respond = (data: unknown, ok = true) => ({ ok, status: ok ? 200 : 500, json: async () => (ok ? { data } : { err: "nope" }) });
let urls: string[] = [];

beforeEach(() => {
	urls = [];
	window.history.replaceState(null, "", "/telemetry/problems/pb1");
	global.fetch = jest.fn(async (input: string) => {
		const url = String(input);
		urls.push(url);
		if (url.includes("/investigation?event=")) return respond(answers[decodeURIComponent(url.split("event=")[1])]);
		if (url.startsWith("/api/telemetry/request/span/")) return { ok: true, status: 200, json: async () => ({ record: { SpanId: "s9", TraceId: "t9", SpanName: "POST /scan", ServiceName: "demo-saas", Duration: 2_400_000_000, StatusCode: "Ok", Timestamp: "2026-11-18 10:03:00" } }) };
		if (url.startsWith("/api/telemetry/cost")) return { ok: false, status: 403, json: async () => ({}) };
		return respond(detail);
	}) as unknown as typeof fetch;
});

async function renderPage() {
	await act(async () => {
		render(<ProblemDetail id="pb1" />);
	});
}

const timeline = () => within(screen.getByTestId("problem-timeline"));
const panel = () => within(screen.getByTestId("investigation-panel"));

it("opens the root investigation from 'started to degrade', with the ranked why, RED deltas and a deep link", async () => {
	await renderPage();
	await act(async () => {
		fireEvent.click(timeline().getByRole("button", { name: en.PROBLEM_TIMELINE_ROOT("demo-saas") }));
	});
	expect(urls).toContain("/api/telemetry/problems/pb1/investigation?event=root");
	expect(window.location.search).toBe("?event=root");
	expect(screen.getByRole("dialog")).toBeTruthy();
	expect(panel().getByText(en.PROBLEM_INV_ROOT_TITLE("demo-saas"))).toBeTruthy();
	expect(panel().getByTestId("likely-causes").textContent).toContain(en.PROBLEM_INV_CAUSE_CHANGE(en.PROBLEM_CHANGE_KINDS.config, "code_security.scan.create", 60, false));
	expect(panel().getByTestId("red-deltas").textContent).toContain("20.00%");
	expect(panel().getByRole("button", { name: en.PROBLEM_INV_REX_ASK })).toBeTruthy();
	// Closing takes the event out of the address.
	await act(async () => {
		fireEvent.click(panel().getByRole("button", { name: en.PROBLEM_INV_CLOSE }));
	});
	expect(screen.queryByTestId("investigation-panel")).toBeNull();
	expect(window.location.search).toBe("");
});

it("opens each signal kind in its own panel, from the timeline and from the signals list", async () => {
	await renderPage();
	await act(async () => {
		fireEvent.click(timeline().getByRole("button", { name: /latency_p95 spike/ }));
	});
	expect(panel().getByTestId("expected-observed").textContent).toContain("900 ms");
	expect(panel().getByRole("link", { name: en.PROBLEM_INV_OPEN_SIGNAL }).getAttribute("href")).toBe("/telemetry/behavior?finding=bf1");
	expect(window.location.search).toBe(`?event=${encodeURIComponent("anomaly:bf1")}`);
	await act(async () => {
		fireEvent.click(panel().getByRole("button", { name: en.PROBLEM_INV_CLOSE }));
	});
	await act(async () => {
		fireEvent.click(timeline().getByRole("button", { name: /demo 5xx/ }));
	});
	expect(panel().getByText("demo 5xx · span.health")).toBeTruthy();
	expect(panel().getByRole("link", { name: en.PROBLEM_INV_OPEN_ALERT }).getAttribute("href")).toBe("/alerts");
	await act(async () => {
		fireEvent.click(panel().getByRole("button", { name: en.PROBLEM_INV_CLOSE }));
	});
	// The signals list opens the same panels.
	const signal = screen.getAllByRole("button", { name: "demo-saas" }).find((b) => !b.closest("[data-testid='problem-timeline']"))!;
	await act(async () => {
		fireEvent.click(signal);
	});
	expect(urls.at(-1)).toBe(`/api/telemetry/problems/pb1/investigation?event=${encodeURIComponent("error_jump:demo-saas")}`);
	expect(panel().getByTestId("expected-observed").textContent).toContain("20.0%");
});

it("shows a Security-owned detection as a read-only summary with no link, and never links its page from the timeline", async () => {
	await renderPage();
	expect(screen.queryByRole("link", { name: /Virtual patch seen/ })).toBeNull();
	await act(async () => {
		fireEvent.click(timeline().getByRole("button", { name: /Virtual patch seen/ }));
	});
	const summary = panel().getByTestId("owned-elsewhere");
	expect(summary.textContent).toContain(en.PROBLEM_INV_ELSEWHERE_NOTE);
	expect(summary.textContent).toContain("3");
	expect(panel().queryAllByRole("link")).toHaveLength(0);
});

it("opens from a deep link, at the section the root card names", async () => {
	window.history.replaceState(null, "", `/telemetry/problems/pb1?event=${encodeURIComponent("detection:bf9")}`);
	await renderPage();
	expect(screen.getByTestId("owned-elsewhere")).toBeTruthy();
	await act(async () => {
		fireEvent.click(panel().getByRole("button", { name: en.PROBLEM_INV_CLOSE }));
	});
	const card = within(screen.getByTestId("root-cause"));
	await act(async () => {
		fireEvent.click(card.getByRole("button", { name: en.PROBLEM_CHANGE_LINE(en.PROBLEM_CHANGE_KINDS.config, "code_security.scan.create", 60) }));
	});
	expect(window.location.search).toBe("?event=root&section=changes");
	expect(panel().getByTestId("inv-changes").textContent).toContain("code_security.scan.create");
	expect(document.activeElement?.id).toBe("inv-changes-title");
	await act(async () => {
		fireEvent.click(panel().getByRole("button", { name: en.PROBLEM_INV_CLOSE }));
	});
	await act(async () => {
		fireEvent.click(card.getByRole("button", { name: en.PROBLEM_ERROR_LINE("POST /scan", "TimeoutError", 12) }));
	});
	expect(window.location.search).toBe("?event=root&section=errors");
});

it("opens an example trace and a log line inside the panel, with a way back", async () => {
	window.history.replaceState(null, "", "/telemetry/problems/pb1?event=root");
	await renderPage();
	await act(async () => {
		fireEvent.click(panel().getByRole("button", { name: en.PROBLEM_INV_OPEN_TRACE("POST /scan") }));
	});
	expect(urls.some((u) => u.startsWith("/api/telemetry/request/span/s9"))).toBe(true);
	expect(panel().getByTestId("inv-trace")).toBeTruthy();
	expect(panel().getByRole("link", { name: en.DETAIL_PANEL_OPEN_FULL }).getAttribute("href")).toContain("selected=s9");
	await act(async () => {
		fireEvent.click(panel().getByRole("button", { name: en.PROBLEM_INV_BACK }));
	});
	await act(async () => {
		fireEvent.click(panel().getByRole("button", { name: en.PROBLEM_INV_OPEN_LOG("ERROR", "2026-11-18 10:04:00") }));
	});
	expect(panel().getByTestId("inv-log").textContent).toContain("scan queue full");
});
