/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as m from "@/constants/messages/en";
import AllDetections from "@/components/(playground)/detections/all-detections";

// SHIELD: All detections — every source read from its own route, in one list;
// a source the role or plan hides says so; the side panel resolves through
// the source's route and opens a case.

const mockPush = jest.fn();
jest.mock("react-markdown", () => ({ __esModule: true, default: ({ children }: { children: string }) => <div data-testid="markdown">{children}</div> }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: mockPush }), usePathname: () => "/detections" }));
jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
const mockState = { project: { current: { id: "p1" } as { id: string } | null } };
jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector(mockState) }));

type Reply = { status: number; body: unknown };
const ok = (data: unknown): Reply => ({ status: 200, body: { data } });
let routes: Record<string, () => Reply>;
const calls: { url: string; method: string; body?: unknown }[] = [];

const fetchMock = jest.fn(async (url: string, init?: { method?: string; body?: string }) => {
	calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(init.body) : undefined });
	const key = Object.keys(routes).find((prefix) => url.startsWith(prefix));
	const reply = key ? routes[key]() : { status: 404, body: {} };
	return { ok: reply.status < 400, status: reply.status, json: async () => reply.body } as Response;
});

beforeEach(() => {
	calls.length = 0;
	mockPush.mockReset();
	mockState.project.current = { id: "p1" };
	global.fetch = fetchMock as unknown as typeof fetch;
	routes = {
		"/api/analyst/findings/": () => ok({ ok: true }),
		"/api/analyst/findings": () =>
			ok({ items: [{ id: "f1", kind: "investigation", title: "Odd export", summary: "Now I have the picture.\n\n---\n\n## What happened\nMany rows left\n\n## Recommended action\n- Block the export", severity: "warning", confidence: "high", status: "new", createdAt: new Date().toISOString() }], canManage: true }),
		"/api/telemetry/behavior/findings": () => ({ status: 403, body: { err: "Your role cannot view telemetry." } }),
		"/api/compliance/violations": () => ok({ rows: [{ id: "guard:e9", occurredAt: new Date().toISOString(), category: "sensitive_data", outcome: "blocked", severity: "warning", channel: "sdk", tool: "orders", agent: "", kinds: ["email"], policyName: "", summary: "j***@x.com" }, { id: "guard:e10", occurredAt: new Date().toISOString(), category: "sensitive_data", outcome: "allowed", severity: "info", channel: "sdk", tool: "orders", agent: "", kinds: [], policyName: "", summary: "" }] }),
		"/api/app-security/rasp/queue": () => ({ status: 402, body: { err: "Needs Security." } }),
		"/api/app-security/rasp/vulnerabilities": () => ok({ vulnerabilities: [], unavailable: false, canManage: true }),
		"/api/openshell/decisions": () => ok({ rows: [] }),
		"/api/app-security/runtime-events?source=waf": () => ok({ rows: [] }),
		"/api/app-security/runtime-events?source=tetragon": () => ok({ rows: [] }),
		"/api/cases": () => ({ status: 201, body: { data: { cases: [{ id: "case-7" }] } } }),
		// SHIELD: security consolidation — the hub's other tabs, as sources of the one list.
		"/api/security/missed-threats": () => ok({ scannedAt: null, findings: [], unavailable: [], headline: "" }),
		"/api/security/email-threats": () => ({ status: 200, body: { threats: [], campaigns: [], summary: {}, matched: 0, partial: false, filter: { days: 7 } } }),
	};
});

describe("All detections", () => {
	it("lists WAF and Tetragon events as logged detections, with the way to the trace and the logs", async () => {
		const at = new Date().toISOString();
		routes["/api/app-security/runtime-events?source=waf"] = () =>
			ok({ rows: [{ time: at, traceId: "t1", spanId: "s1", service: "shield360-edge", decision: "monitored", route: "checkout", app: "orders", requestId: "r1", method: "POST", serverAddress: "", statusCode: 200, ruleIds: ["942100"], attacks: ["sqli"], mode: "monitor", blockingRule: "", host: "", namespace: "shop", pod: "edge-1" }] });
		routes["/api/app-security/runtime-events?source=tetragon"] = () =>
			ok({ rows: [{ time: at, event: "process_kprobe", policy: "shield360-sensitive-files", hook: "security_file_permission", action: "Post", binary: "/usr/bin/cat", parentBinary: "/bin/sh", pid: "42", uid: "0", filePath: "/etc/shadow", namespace: "shop", pod: "orders-1", container: "orders", image: "", workload: "orders", node: "node-1" }] });
		render(<AllDetections />);
		fireEvent.click(await screen.findByRole("button", { name: /^Logged events/ }));
		expect(await screen.findByText("Let through: SQL injection on checkout")).toBeTruthy();
		expect(screen.getByText("shield360-sensitive-files: /usr/bin/cat")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Show details for Let through: SQL injection on checkout" }));
		const panel = await screen.findByTestId("detection-panel");
		expect(within(panel).getByRole("link", { name: "Open the request's trace" }).getAttribute("href")).toBe("/security/traces?selected=s1&traceId=t1");
		expect(within(panel).getByRole("link", { name: "Open in Shield360 Edge" }).getAttribute("href")).toMatch(/^\/detections\/runtime\?source=waf&route=checkout&decision=monitored&window=(24h|7d|30d)$/);
	});

	it("reads every source from its own route, lists open work, and says which sources the role or plan hides", async () => {
		render(<AllDetections />);
		expect(await screen.findByText("Odd export")).toBeTruthy();
		const urls = calls.map((c) => c.url.split("?")[0]);
		for (const route of ["/api/analyst/findings", "/api/telemetry/behavior/findings", "/api/compliance/violations", "/api/app-security/rasp/queue", "/api/app-security/rasp/vulnerabilities", "/api/openshell/decisions", "/api/app-security/runtime-events"]) {
			expect(urls).toContain(route);
		}
		const sources = screen.getByRole("group", { name: "Sources" });
		expect(within(sources).getByRole("button", { name: /Behavior hidden by your role/ })).toBeTruthy();
		expect(within(sources).getByRole("button", { name: /Runtime attacks not in your plan/ })).toBeTruthy();
		// Open by default: the finding; the logged violation waits under Logged events; allowed is no detection.
		expect(screen.getAllByTestId("detection-row")).toHaveLength(1);
		fireEvent.click(screen.getByRole("button", { name: /^Logged events/ }));
		expect(screen.getAllByTestId("detection-row")).toHaveLength(1);
		expect(screen.getByText("Sensitive data: blocked")).toBeTruthy();
		// SHIELD: security consolidation — a sensitive-data decision is listed under Data protection.
		expect(within(screen.getAllByTestId("detection-row")[0]).getByText("Data protection")).toBeTruthy();
	});

	it("resolves a finding through its own route from the side panel, then reloads", async () => {
		render(<AllDetections />);
		fireEvent.click(await screen.findByRole("button", { name: "Show details for Odd export" }));
		const panel = await screen.findByTestId("detection-panel");
		expect(within(panel).getByRole("link", { name: "Open in AI analyst" })).toHaveAttribute("href", "/detections/analyst?finding=f1");
		// SHIELD: AI analyst summaries, readable — sections as headings, no preamble.
		expect((await within(panel).findByTestId("markdown")).textContent).toMatch(/^## What happened\nMany rows left/);
		expect(within(panel).queryByText(/Now I have the picture/)).toBeNull();
		const before = calls.length;
		fireEvent.click(within(panel).getByRole("button", { name: "Resolve" }));
		await waitFor(() => expect(within(panel).getByText("Done. The list is up to date.")).toBeTruthy());
		expect(calls.slice(before)[0]).toEqual({ url: "/api/analyst/findings/f1", method: "PATCH", body: { status: "resolved" } });
		// The list is read again after the change.
		expect(calls.slice(before + 1).some((c) => c.url.startsWith("/api/analyst/findings?"))).toBe(true);
	});

	it("opens a case with the violation as evidence, and goes to it", async () => {
		render(<AllDetections />);
		await screen.findByText("Odd export");
		fireEvent.click(screen.getByRole("button", { name: /^Logged events/ }));
		fireEvent.click(screen.getByRole("button", { name: "Show details for Sensitive data: blocked" }));
		const panel = await screen.findByTestId("detection-panel");
		fireEvent.click(within(panel).getByRole("button", { name: "Open a case" }));
		await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/cases?case=case-7"));
		const created = calls.find((c) => c.url === "/api/cases");
		expect(created?.body).toMatchObject({ title: "Sensitive data: blocked", severity: "medium", evidence: [{ kind: "violation", ref: "guard:e9" }] });
	});

	it("says when a source did not load, with a retry", async () => {
		routes["/api/openshell/decisions"] = () => ({ status: 500, body: { err: "boom" } });
		render(<AllDetections />);
		expect(await screen.findByText(/Some sources did not load, so their detections are missing: Sandbox decisions\./)).toBeTruthy();
	});

	// SHIELD: security consolidation — the hub's tabs are sources of the one list.
	it("starts on the sources the address names, and reports each change", async () => {
		const onSources = jest.fn();
		render(<AllDetections initialSources={["analyst"]} onSources={onSources} />);
		expect(await screen.findByText("Odd export")).toBeTruthy();
		const sources = screen.getByRole("group", { name: "Sources" });
		expect(within(sources).getByRole("button", { name: /^AI analyst/ })).toHaveAttribute("aria-pressed", "true");
		expect(within(sources).getByRole("button", { name: /^Data protection/ })).toHaveAttribute("aria-pressed", "false");
		fireEvent.click(within(sources).getByRole("button", { name: /^Missed threats/ }));
		expect(onSources).toHaveBeenLastCalledWith(["analyst", "missed_threat"]);
	});

	it("lists missed threats and email threats, each opening its own view with the evidence or case", async () => {
		const at = new Date().toISOString();
		routes["/api/security/missed-threats"] = () =>
			ok({ scannedAt: at, unavailable: [], headline: "", findings: [{ fingerprint: "mt1", detector: "credential_stuffing", severity: "critical", headline: "Sign-ins tried from 400 networks", why: "Spread thin, no rate limit trips.", nextStep: "Require MFA on sign-in.", app: "orders", subject: "sign-in", evidence: [{ label: "Networks", value: 400 }], evidenceHref: "/security/traces?route=sign-in", window: { start: at, end: at } }] });
		routes["/api/security/email-threats"] = () => ({ status: 200, body: { threats: [{ id: "e1", source: "addin_report", verdict: "likely_social_engineering", score: 90, headline: "Invoice from a look-alike domain", reasons: [{ code: "lookalike", severity: "high", text: "The sender's domain imitates yours.", action: "warn" }], indicators: {}, tactic: null, aiConfidence: null, status: "reported", campaignKey: null, campaign: null, recipient: "3f9a1c", sender: "a1b2c3", caseId: "case-3", connectorAction: null, createdAt: at }], campaigns: [], summary: {}, matched: 1, partial: false, filter: { days: 7 } } });
		render(<AllDetections />);
		expect(await screen.findByText("Sign-ins tried from 400 networks")).toBeTruthy();
		expect(screen.getByText("Invoice from a look-alike domain")).toBeTruthy();
		expect(calls.find((c) => c.url.startsWith("/api/security/email-threats"))?.url).toBe("/api/security/email-threats?days=7");
		fireEvent.click(screen.getByRole("button", { name: "Show details for Invoice from a look-alike domain" }));
		let panel = await screen.findByTestId("detection-panel");
		expect(within(panel).getByRole("link", { name: "Open in Email threats" })).toHaveAttribute("href", "/detections/email-threats?id=e1&days=30");
		expect(within(panel).getByRole("link", { name: "Open its case" })).toHaveAttribute("href", "/cases?case=case-3");
		expect(within(panel).getByText("a1b2c3")).toBeTruthy();
		fireEvent.keyDown(panel, { key: "Escape" });
		await waitFor(() => expect(screen.queryByTestId("detection-panel")).toBeNull());
		fireEvent.click(screen.getByRole("button", { name: "Show details for Sign-ins tried from 400 networks" }));
		panel = await screen.findByTestId("detection-panel");
		expect(within(panel).getByRole("link", { name: "Open in Missed threats" })).toHaveAttribute("href", "/detections/missed-threats");
		expect(within(panel).getByRole("link", { name: "Open the evidence" })).toHaveAttribute("href", "/security/traces?route=sign-in");
	});

	it("asks for a project before reading anything", () => {
		mockState.project.current = null;
		render(<AllDetections />);
		expect(screen.getByText("Choose a project to see its detections.")).toBeTruthy();
		expect(calls).toHaveLength(0);
	});

	// SHIELD: the app hub — embedded in an app's page.
	it("with an app, lists only that app's detections, without the page header", async () => {
		render(<AllDetections app="Orders" />);
		await waitFor(() => expect(calls.some((c) => c.url.startsWith("/api/compliance/violations"))).toBe(true));
		expect(screen.queryByText(m.DETECTIONS_TITLE)).toBeNull();
		// The analyst finding names no app, so it is not this app's.
		await waitFor(() => expect(screen.queryByText("Odd export")).toBeNull());
		fireEvent.click(await screen.findByRole("button", { name: /^Logged events/ }));
		expect(await screen.findByText("Sensitive data: blocked")).toBeTruthy();
	});

	// SHIELD: found 2026-11-09 on iSpector's page — sources were read for the whole
	// environment (capped at 100) and narrowed in the browser, and the chips counted
	// the environment's items ("AI analyst 100") on one app's page.
	it("with an app, asks the sources that can narrow for that app, and counts only its detections", async () => {
		render(<AllDetections app="Orders" />);
		await waitFor(() => expect(calls.some((c) => c.url.startsWith("/api/app-security/runtime-events?source=waf"))).toBe(true));
		expect(calls.find((c) => c.url.startsWith("/api/app-security/runtime-events?source=waf"))!.url).toContain("&app=Orders");
		expect(calls.find((c) => c.url.startsWith("/api/app-security/rasp/vulnerabilities"))!.url).toContain("&app=Orders");
		expect(calls.find((c) => c.url.startsWith("/api/app-security/rasp/queue"))!.body).toMatchObject({ app: "Orders" });
		// The environment's analyst finding is not this app's: its chip says 0, not 1.
		const chip = await screen.findByRole("button", { name: new RegExp(`^${m.DETECTIONS_SOURCE_LABELS.analyst}`) });
		await waitFor(() => expect(chip.textContent).toContain("0"));
	});

	// SHIELD: found 2026-12-02 on Base316's page — the address carried tr=CUSTOM&ts&te
	// and the tab still said "Last 7 days" and read 7 days.
	it("reads the custom range the page address carries", async () => {
		window.history.pushState({}, "", "/application-security/orders?tab=detections&tr=CUSTOM&ts=2026-11-20T00:00:00.000Z&te=2026-11-21T00:00:00.000Z");
		try {
			render(<AllDetections app="Orders" />);
			await waitFor(() => expect(calls.some((c) => c.url.startsWith("/api/app-security/runtime-events?source=waf"))).toBe(true));
			const waf = new URL(calls.find((c) => c.url.startsWith("/api/app-security/runtime-events?source=waf"))!.url, "http://x");
			expect(waf.searchParams.get("start")).toBe("2026-11-20T00:00:00.000Z");
			expect(waf.searchParams.get("end")).toBe("2026-11-21T00:00:00.000Z");
			expect(calls.find((c) => c.url.startsWith("/api/compliance/violations"))!.body).toEqual({ timeLimit: { start: "2026-11-20T00:00:00.000Z", end: "2026-11-21T00:00:00.000Z" } });
			expect((screen.getByLabelText(m.DETECTIONS_WINDOW) as HTMLSelectElement).value).toBe("custom");
			// Only the asked range was read, never a 7-day default first.
			expect(calls.filter((c) => c.url.startsWith("/api/app-security/runtime-events?source=waf"))).toHaveLength(1);
		} finally {
			window.history.pushState({}, "", "/");
		}
	});

	// SHIELD: app identity — an Edge event through the app's route is the app's, whatever Edge app it names; the umbrella's own records are shared.
	it("with an app's aliases, shows Edge events by route and labels shared records", async () => {
		const at = new Date().toISOString();
		const row = (route: string) => ({ time: at, traceId: "t1", spanId: route, service: "shield360-edge", decision: "monitored", route, app: "shop", requestId: "r1", method: "POST", serverAddress: "", statusCode: 200, ruleIds: ["942100"], attacks: ["sqli"], mode: "monitor", blockingRule: "", host: "", namespace: "", pod: "" });
		routes["/api/app-security/runtime-events?source=waf"] = () => ok({ rows: [row("orders-web"), row("shop-docs")] });
		routes["/api/compliance/violations"] = () => ok({ rows: [{ id: "guard:e1", occurredAt: at, category: "sensitive_data", outcome: "blocked", severity: "warning", channel: "sdk", tool: "shop", agent: "", kinds: ["email"], policyName: "", summary: "" }] });
		render(<AllDetections app="orders" aliases={{ app: "orders", names: ["orders"], routes: ["orders-web"], sharedNames: ["shop"], sharedRoutes: [] }} />);
		fireEvent.click(await screen.findByRole("button", { name: /^Logged events/ }));
		expect(await screen.findByText("Let through: SQL injection on orders-web")).toBeTruthy();
		expect(screen.queryByText("Let through: SQL injection on shop-docs")).toBeNull();
		expect(await screen.findByText("Sensitive data: blocked")).toBeTruthy();
		expect(screen.getAllByText(m.APPSEC_SHARED_BADGE)).toHaveLength(1);
	});

	it("without an app, reads the whole environment", async () => {
		render(<AllDetections />);
		await waitFor(() => expect(calls.some((c) => c.url.startsWith("/api/app-security/runtime-events?source=waf"))).toBe(true));
		expect(calls.find((c) => c.url.startsWith("/api/app-security/runtime-events?source=waf"))!.url).not.toContain("app=");
	});
});

// SHIELD: faceted list sidebar — counts from the detections already read, no read per facet.
describe("All detections facets", () => {
	it("counts severity, status, layer, app and seen and filters on a click", async () => {
		render(<AllDetections />);
		expect(await screen.findByText("Odd export")).toBeTruthy();
		const before = calls.length;
		const layer = screen.getByRole("group", { name: m.DETECTIONS_FACET_LABEL.layer });
		const analyst = within(layer).getByRole("button", { name: new RegExp(`^${m.DETECTIONS_FACET_LABEL.layer}: ${m.DETECTIONS_SOURCE_LABELS.analyst}, 1$`) });
		fireEvent.click(analyst);
		expect(analyst.getAttribute("aria-pressed")).toBe("true");
		// The source chips follow: only the analyst is picked.
		const sources = screen.getByRole("group", { name: "Sources" });
		expect(within(sources).getByRole("button", { name: new RegExp(`^${m.DETECTIONS_SOURCE_LABELS.analyst}`) }).getAttribute("aria-pressed")).toBe("true");
		expect(screen.getByText("Odd export")).toBeTruthy();
		expect(screen.getAllByTestId("detection-row")).toHaveLength(1);
		const seen = screen.getByRole("group", { name: m.DETECTIONS_FACET_LABEL.seen });
		expect(within(seen).getByRole("button", { name: `${m.DETECTIONS_FACET_LABEL.seen}: ${m.FACETS_LAST_24H}, 1` })).toBeTruthy();
		// Counting and filtering read nothing more.
		expect(calls.length).toBe(before);
	});
});
