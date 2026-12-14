/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import RuntimeEvents, { bucketRange, edgeEventHref, parseRange, pivotSeries } from "@/components/(playground)/detections/runtime-events";
import { edgeEventsCsv, ruleName } from "@/components/(playground)/detections/edge-report";
import { toWafRow } from "@/lib/security/runtime-events/shared";

// SHIELD: runtime events — the Detections tab for the Edge web application
// firewall and Tetragon: reads its one route per source, filters through it,
// opens an event's details with the way to its trace or logs, and says when
// the role hides it or nothing was caught.

const mockReplace = jest.fn();
let mockSearch = new URLSearchParams();
jest.mock("next/navigation", () => ({ useRouter: () => ({ replace: mockReplace, push: jest.fn() }), usePathname: () => "/detections/runtime", useSearchParams: () => mockSearch }));
jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
jest.mock("recharts", () => {
	const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return { ResponsiveContainer: Pass, BarChart: Pass, Bar: () => null, CartesianGrid: () => null, XAxis: () => null, YAxis: () => null, Tooltip: () => null };
});
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
const mockState = { project: { current: { id: "p1" } as { id: string } | null } };
jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector(mockState) }));

const WAF = {
	source: "waf",
	rows: [
		{
			...toWafRow({}),
			time: "2026-11-03T11:58:01.000Z",
			traceId: "t1",
			spanId: "s1",
			service: "shield360-edge",
			decision: "blocked",
			route: "checkout",
			app: "orders",
			requestId: "r1",
			method: "POST",
			serverAddress: "shop.example.com",
			statusCode: 403,
			ruleIds: ["942100"],
			attacks: ["sqli"],
			mode: "block",
			blockingRule: "949110",
			namespace: "shop",
			pod: "edge-1",
			rule: "waf.blocked",
			path: "/checkout",
			score: 10,
			threshold: 5,
			paranoia: 1,
			targets: ["ARGS:coupon"],
			clientNetwork: "203.0.113.0/24",
			clientKind: "tool",
		},
	],
	series: [{ at: "2026-11-03 11:30:00", key: "blocked", count: 1 }],
	summary: { total: 1, byKey: [{ key: "blocked", count: 1 }], top: [{ value: "sqli", count: 1 }] },
	stepSeconds: 1800,
	insights: {
		byCategory: [{ value: "waf", count: 1 }],
		rules: [{ value: "942100", count: 1 }],
		routes: [{ route: "checkout", app: "orders", count: 1, blocked: 1, monitored: 0 }],
		clients: [{ network: "203.0.113.0/24", kind: "tool", count: 1, blocked: 1, rules: 1, last: "2026-11-03T11:58:01.000Z" }],
		hosts: [{ value: "shop.example.com", count: 1 }],
		paths: [{ value: "/checkout", count: 1 }],
		clientKinds: [{ value: "tool", count: 1 }],
		wouldBlock: 0,
		distinctClients: 1,
		distinctApps: 1,
	},
};
const TETRAGON = {
	source: "tetragon",
	rows: [
		{ time: "2026-11-03T11:57:00.000Z", event: "process_kprobe", policy: "shield360-sensitive-files", hook: "security_file_permission", action: "Sigkill", binary: "/usr/bin/cat", parentBinary: "/bin/sh", pid: "42", uid: "0", filePath: "/etc/shadow", namespace: "shop", pod: "orders-1", container: "orders", image: "", workload: "orders", node: "node-1" },
	],
	series: [],
	summary: { total: 1, byKey: [{ key: "Sigkill", count: 1 }], top: [{ value: "shield360-sensitive-files", count: 1 }] },
	stepSeconds: 1800,
};

let reply: (url: string) => { status: number; body: unknown };
const urls: string[] = [];
beforeEach(() => {
	urls.length = 0;
	mockReplace.mockReset();
	mockSearch = new URLSearchParams();
	mockState.project.current = { id: "p1" };
	reply = (url) => ({ status: 200, body: { data: url.includes("source=tetragon") ? TETRAGON : WAF } });
	global.fetch = jest.fn(async (url: string) => {
		urls.push(url);
		const r = reply(url);
		return { ok: r.status < 400, status: r.status, json: async () => r.body } as Response;
	}) as unknown as typeof fetch;
});

describe("Runtime events", () => {
	it("lists WAF events, opens one with its rule and trace, and filters through the route", async () => {
		render(<RuntimeEvents />);
		expect(await screen.findAllByTestId("runtime-event-row")).toHaveLength(1);
		expect(urls[0]).toMatch(/^\/api\/app-security\/runtime-events\?source=waf&start=.+&end=.+&limit=200&insights=1$/);
		expect(screen.getByText("1 event")).toBeTruthy();
		fireEvent.change(screen.getByRole("combobox", { name: "Decision" }), { target: { value: "blocked" } });
		await waitFor(() => expect(urls.some((u) => u.includes("decision=blocked"))).toBe(true));
		expect(mockReplace).toHaveBeenLastCalledWith("/detections/runtime?source=waf&decision=blocked");
		await screen.findAllByTestId("runtime-event-row");
		fireEvent.click(screen.getByRole("button", { name: "Show the event's details" }));
		const panel = await screen.findByTestId("runtime-event-panel");
		expect(await within(panel).findByText("949110 Inbound Anomaly Score Exceeded")).toBeTruthy();
		expect(within(panel).getByText("SQL injection")).toBeTruthy();
		expect(within(panel).getByText("shop/edge-1")).toBeTruthy();
		expect(within(panel).getByRole("link", { name: "Open the request's trace" }).getAttribute("href")).toBe("/security/traces?selected=s1&traceId=t1");
		expect(within(panel).getByRole("link", { name: "Open the app's traces" }).getAttribute("href")).toBe("/security/traces?services=orders");
		// SHIELD: the decision explained: score against threshold, inputs by name, the client.
		expect(within(panel).getByText("10 (threshold 5)")).toBeTruthy();
		expect(within(panel).getByText("ARGS:coupon")).toBeTruthy();
		expect(within(panel).getByText("203.0.113.0/24")).toBeTruthy();
		expect(within(panel).getByText("/checkout")).toBeTruthy();
	});

	it("reports totals, top rules by name, routes and clients, and narrows on a click", async () => {
		render(<RuntimeEvents />);
		await screen.findAllByTestId("runtime-event-row");
		const summary = screen.getByRole("region", { name: "Summary" });
		expect(within(summary).getByText("Blocked")).toBeTruthy();
		const rules = screen.getByRole("region", { name: "Top rules" });
		expect(await within(rules).findByText(/SQL Injection Attack Detected via libinjection/)).toBeTruthy();
		const clients = screen.getByRole("region", { name: "Client networks" });
		fireEvent.click(within(clients).getByRole("button", { name: "203.0.113.0/24" }));
		await waitFor(() => expect(urls.some((u) => u.includes("client=203.0.113.0%2F24"))).toBe(true));
		fireEvent.click(within(screen.getByRole("region", { name: "Top rules" })).getByRole("button", { name: /942100/ }));
		await waitFor(() => expect(urls.some((u) => u.includes("rule=942100"))).toBe(true));
	});

	// SHIELD: faceted list sidebar — counts from the same answer's aggregates; a click sets the page's filter.
	it("counts decision, category, app and the last 24 hours beside the list and filters on a click", async () => {
		render(<RuntimeEvents />);
		await screen.findAllByTestId("runtime-event-row");
		const reads = urls.length;
		const sidebar = screen.getByTestId("facet-sidebar");
		// The window is 24 hours: every event of it is in the last 24 hours.
		expect(within(sidebar).getByRole("button", { name: "Seen: Last 24 hours, 1" }).getAttribute("aria-pressed")).toBe("true");
		expect(urls.length).toBe(reads);
		fireEvent.click(within(sidebar).getByRole("button", { name: "App or tool: orders, 1" }));
		await waitFor(() => expect(urls.some((u) => u.includes("app=orders"))).toBe(true));
		expect(mockReplace).toHaveBeenLastCalledWith("/detections/runtime?source=waf&app=orders");
	});

	it("exports the events as CSV without letting a cell start a formula", () => {
		const row = { ...(WAF.rows[0] as ReturnType<typeof toWafRow>), app: "=HYPERLINK(1)", targets: ["ARGS:a,b"] };
		const csv = edgeEventsCsv([row], { "942100": { msg: "SQL Injection Attack Detected via libinjection", file: "x" } });
		const [head, line] = csv.split("\n");
		expect(head.split(",")).toContain("rule_names");
		expect(line).toContain("'=HYPERLINK(1)");
		expect(line).toContain("SQL Injection Attack Detected via libinjection");
		expect(ruleName({ "949110": { msg: "Inbound Anomaly Score Exceeded (Total Score: %{TX.X})", file: "x" } }, "949110")).toBe("Inbound Anomaly Score Exceeded");
	});

	it("switches to Tetragon and shows the policy, action, process and pod", async () => {
		render(<RuntimeEvents />);
		await screen.findAllByTestId("runtime-event-row");
		fireEvent.click(screen.getByRole("button", { name: "Tetragon" }));
		expect(await screen.findByText("/usr/bin/cat")).toBeTruthy();
		expect(mockReplace).toHaveBeenCalledWith("/detections/runtime?source=tetragon");
		fireEvent.click(screen.getByRole("button", { name: "Show the event's details" }));
		const panel = await screen.findByTestId("runtime-event-panel");
		expect(within(panel).getByText("/etc/shadow")).toBeTruthy();
		expect(within(panel).getAllByText("Killed").length).toBeGreaterThan(0);
		expect(within(panel).getByRole("link", { name: "Open in Logs" }).getAttribute("href")).toContain("sources=tetragon");
	});

	it("opens on the source and filters in the address", async () => {
		mockSearch = new URLSearchParams({ source: "tetragon", policy: "shield360-sensitive-files" });
		render(<RuntimeEvents />);
		await screen.findAllByTestId("runtime-event-row");
		expect(urls[0]).toContain("source=tetragon");
		expect(urls[0]).toContain("policy=shield360-sensitive-files");
	});

	it("says when the role hides it, and when nothing was caught", async () => {
		reply = () => ({ status: 403, body: { err: "Your role cannot do that." } });
		const { unmount } = render(<RuntimeEvents />);
		expect(await screen.findByText("Your role cannot do that.")).toBeTruthy();
		unmount();
		reply = () => ({ status: 200, body: { data: { ...WAF, rows: [], series: [], summary: { total: 0, byKey: [], top: [] } } } });
		render(<RuntimeEvents />);
		expect(await screen.findByText("Shield360 Edge reported nothing in this time range.")).toBeTruthy();
	});

	it("offers a retry when the read fails", async () => {
		reply = () => ({ status: 500, body: { err: "Runtime events could not be loaded." } });
		render(<RuntimeEvents />);
		const alerts = await screen.findAllByRole("alert");
		expect(alerts.length).toBeGreaterThan(0);
		reply = (url) => ({ status: 200, body: { data: url.includes("source=tetragon") ? TETRAGON : WAF } });
		fireEvent.click(screen.getAllByRole("button", { name: "Retry" })[0]);
		expect(await screen.findAllByTestId("runtime-event-row")).toHaveLength(1);
	});
});

describe("pivotSeries", () => {
	it("stacks each time's keys and orders by time", () => {
		expect(pivotSeries([{ at: "b", key: "blocked", count: 2 }, { at: "a", key: "monitored", count: 1 }, { at: "b", key: "monitored", count: 3 }])).toEqual({
			keys: ["blocked", "monitored"],
			rows: [{ at: "a", monitored: 1 }, { at: "b", blocked: 2, monitored: 3 }],
		});
	});
});

describe("Edge traffic", () => {
	const TRAFFIC = {
		totals: { requests: 1200, answered: 30, byStatus: { "2xx": 1000, "3xx": 100, "4xx": 90, "5xx": 10 }, p50Ms: 4, p95Ms: 180, p99Ms: 600, upstreamP95Ms: 170, edgeP95Ms: 3.5, clients: 42 },
		series: [{ at: "2026-11-04 10:00:00", key: "2xx", count: 1000 }],
		routes: [{ route: "checkout", app: "orders", requests: 1200, answered: 30, errors4xx: 90, errors5xx: 10, p50Ms: 4, p95Ms: 180, upstreamP95Ms: 170, edgeP95Ms: 3.5, last: "2026-11-04T11:00:00.000Z" }],
		hosts: [{ host: "shop.example.com", requests: 1200, errors5xx: 10, p95Ms: 180 }],
		paths: [{ value: "/api", count: 900 }],
		clientKinds: [{ value: "browser", count: 1100 }],
		stepSeconds: 1800,
	};

	it("switches to traffic without loading events, shows totals and routes, and opens a route's events", async () => {
		reply = (url) => ({ status: 200, body: { data: url.includes("edge-traffic") ? TRAFFIC : WAF } });
		render(<RuntimeEvents />);
		await screen.findAllByTestId("runtime-event-row");
		const before = urls.length;
		fireEvent.click(screen.getByRole("button", { name: "Traffic" }));
		expect(await screen.findByTestId("edge-traffic")).toBeTruthy();
		expect(mockReplace).toHaveBeenLastCalledWith("/detections/runtime?source=waf&view=traffic");
		expect(urls.slice(before).every((u) => u.startsWith("/api/app-security/edge-traffic?"))).toBe(true);
		expect(within(screen.getByRole("region", { name: "Summary" })).getByText("1,200")).toBeTruthy();
		expect(within(screen.getByRole("region", { name: "Summary" })).getByText("3.5 ms")).toBeTruthy();
		expect(screen.getAllByTestId("edge-traffic-route")).toHaveLength(1);
		expect(screen.getByRole("link", { name: "Open Edge's request traces" }).getAttribute("href")).toBe("/security/traces?services=shield360-edge");
		fireEvent.click(screen.getByRole("button", { name: "checkout" }));
		await waitFor(() => expect(urls.some((u) => u.includes("runtime-events") && u.includes("route=checkout"))).toBe(true));
	});

	it("says when nothing went through Edge", async () => {
		mockSearch = new URLSearchParams({ source: "waf", view: "traffic" });
		reply = () => ({ status: 200, body: { data: { ...TRAFFIC, totals: { ...TRAFFIC.totals, requests: 0 } } } });
		render(<RuntimeEvents />);
		expect(await screen.findByText("No requests went through Shield360 Edge in this time range.")).toBeTruthy();
		expect(urls.every((u) => u.includes("edge-traffic"))).toBe(true);
	});
});

describe("exact time range (SHIELD: security drill-down)", () => {
	it("reads ?from=&to= only when well formed and at most 30 days", () => {
		expect(parseRange(new URLSearchParams("from=2026-11-20T10:00:00Z&to=2026-11-20T10:05:00Z"))).toEqual({ from: "2026-11-20T10:00:00.000Z", to: "2026-11-20T10:05:00.000Z" });
		expect(parseRange(new URLSearchParams("from=2026-11-20T10:05:00Z&to=2026-11-20T10:00:00Z"))).toBeNull();
		expect(parseRange(new URLSearchParams("from=2026-01-01T00:00:00Z&to=2026-03-01T00:00:00Z"))).toBeNull();
		expect(parseRange(new URLSearchParams("from=x&to=y"))).toBeNull();
	});

	it("turns a clicked bar into its bucket's exact range", () => {
		const rows = [{ at: "2026-11-20 10:00:00" }, { at: "2026-11-20 10:05:00" }];
		expect(bucketRange(rows, "2026-11-20 10:00:00")).toEqual({ from: "2026-11-20T10:00:00.000Z", to: "2026-11-20T10:05:00.000Z" });
		expect(bucketRange(rows, "2026-11-20 10:05:00")).toEqual({ from: "2026-11-20T10:05:00.000Z", to: "2026-11-20T10:10:00.000Z" });
		expect(bucketRange(rows, "nope")).toBeNull();
	});
});

// SHIELD: security event page — an Edge event opens its own page; without a full trace id, the side panel stays.
describe("edgeEventHref", () => {
	it("opens the request's event page with its app and time", () => {
		const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
		expect(edgeEventHref({ traceId, app: "billing", time: "2026-11-25 09:12:00.100" })).toBe(`/detections/event/${traceId}?source=waf&app=billing&at=2026-11-25T09%3A12%3A00.100Z`);
		expect(edgeEventHref({ traceId: "t1", app: "billing", time: "2026-11-25 09:12:00.100" })).toBeNull();
		expect(edgeEventHref(undefined)).toBeNull();
	});
});
