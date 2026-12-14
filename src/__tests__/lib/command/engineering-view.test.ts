/**
 * @jest-environment node
 *
 * SHIELD: Engineering command center — the answer to each question, the
 * setup checklist for a new environment, the pages a row opens (all inside
 * Engineering) and the bounds of its ClickHouse reads.
 */
import { deploysQuery, recentLogsQuery, slowestEndpointsQuery, trendQuery } from "@/lib/command/engineering/sql";
import { saturationStatus, serviceStatus, type EngCodeSummary, type EngLogs, type EngNowSummary } from "@/lib/command/engineering/shared";
import { answers, formatUsd, isNewEnvironment, logRecordHref, repoSecurityUrl, serviceLogsHref, serviceTracesHref, setupSteps, traceRecordHref, ENG_PAGES } from "@/lib/command/engineering/view";
import { workspaceOfRoute } from "@/lib/workspaces/routes";
import { ShortCache } from "@/lib/command/engineering/cache";

const now = (over: Partial<EngNowSummary> = {}): EngNowSummary => ({
	part: "now",
	window: "1h",
	generatedAt: "2026-11-17T10:00:00.000Z",
	denied: [],
	partial: [],
	setup: { traces: true, logs: null, infrastructure: true, uptime: true, repositories: null },
	health: {
		services: [
			{ service: "checkout", environment: "production", requests: 100, perSecond: 1, errorRate: 0.08, p95: 400, apdex: 0.9, lastSeen: 1, status: "critical", uptime: { up: 0, down: 1, unknown: 0 }, deploy: null },
			{ service: "catalog", environment: "production", requests: 100, perSecond: 1, errorRate: 0, p95: 90, apdex: 1, lastSeen: 1, status: "ok", uptime: null, deploy: null },
		],
		totals: { services: 2, requests: 200, perSecond: 2, errorRate: 0.04, p95: 420, degraded: 1 },
		deploys: [],
		monitors: [{ id: "m1", name: "Checkout", service: "checkout", status: "down", downSince: null, lastResponseMs: null, uptime24h: 0.5 }],
	},
	performance: { series: [{ at: 1, requests: 1, errors: 0, p95: 420 }], endpoints: [{ service: "checkout", operation: "POST /pay", requests: 5, errorRate: 0, p95: 900, p99: 1000 }], hosts: [{ name: "a", cpu: 0.95, memory: 0.1, services: [], status: "critical" }], externalApis: [] },
	risks: {
		signals: [
			{ id: "p1", kind: "problem", severity: "critical", title: "x", service: "checkout", at: null, detail: "2", acknowledged: false, href: "/telemetry/problems/p1", actions: ["acknowledge"] },
			{ id: "i1", kind: "incident", severity: "warning", title: "y", service: "checkout", at: null, detail: "1", acknowledged: true, href: "/alerts/incidents?incident=i1", actions: [] },
		],
		counts: { problems: 1, incidents: 1, alerts: 0, slos: 0, issues: 0, uptime: 1, saturation: 1 },
		canManage: true,
	},
	...over,
});

const code = (over: Partial<EngCodeSummary> = {}): EngCodeSummary => ({
	part: "code",
	window: "1h",
	generatedAt: "2026-11-17T10:00:00.000Z",
	denied: [],
	partial: [],
	code: { repos: [{ repoKey: "acme/shop", criticalHigh: 2, secretScanning: "on", codeScanning: null, branchProtected: true, codeowners: null, readAt: null, readError: null, status: "critical" }], totals: { repos: 1, criticalHigh: 2, withoutSecretScanning: 0, unread: 0 } },
	cost: { aiByApp: [{ app: "assistant", amount: 3 }], externalApis: [{ host: "api.stripe.com", amount: 1.5, basis: "rate" }], codeFindings: [], currency: "USD" },
	...over,
});

const logs = (items: EngLogs["items"] = []): EngLogs => ({ window: "1h", level: "error", service: null, generatedAt: "", items, truncated: false });
const LOG = { id: "1", at: "2026-11-17T10:00:00.000Z", service: "checkout", level: "error" as const, levelText: "ERROR", message: "boom", traceId: "", spanId: "" };

describe("answers", () => {
	it("answers each question with its status and figures", () => {
		const a = answers({ now: now(), nowState: "ready", code: code(), codeState: "ready", logs: logs([LOG]), logsState: "ready" });
		expect(a.health).toMatchObject({ status: "critical", state: "ready", figures: { services: 2, degraded: 1, down: 1, p95: 420 } });
		expect(a.logs).toMatchObject({ status: "warning", figures: { records: 1, errors: 1 } });
		expect(a.performance).toMatchObject({ status: "critical", figures: { p95: 420, slowest: 900, saturated: 1 } });
		expect(a.risks).toMatchObject({ status: "critical", figures: { open: 1, critical: 1 } });
		expect(a.code).toMatchObject({ status: "critical", figures: { repos: 1, criticalHigh: 2 } });
		expect(a.cost).toMatchObject({ status: "ok", figures: { ai: 3, external: 1.5, findings: 0 } });
	});

	it("says loading, denied, error and empty rather than inventing figures", () => {
		const loading = answers({ now: null, nowState: "loading", code: null, codeState: "loading", logs: null, logsState: "loading" });
		for (const a of Object.values(loading)) expect([a.state, a.figures]).toEqual(["loading", null]);
		const denied = answers({ now: now({ health: null, performance: null }), nowState: "ready", code: code({ code: null, cost: null }), codeState: "ready", logs: null, logsState: "denied" });
		expect([denied.health.state, denied.performance.state, denied.code.state, denied.cost.state, denied.logs.state]).toEqual(["denied", "denied", "denied", "denied", "denied"]);
		const failed = answers({ now: null, nowState: "error", code: null, codeState: "error", logs: null, logsState: "error" });
		expect(failed.health.state).toBe("error");
		const empty = answers({ now: now({ health: { services: [], totals: { services: 0, requests: 0, perSecond: 0, errorRate: 0, p95: null, degraded: 0 }, deploys: [], monitors: [] } }), nowState: "ready", code: code({ code: { repos: [], totals: { repos: 0, criticalHigh: 0, withoutSecretScanning: 0, unread: 0 } } }), codeState: "ready", logs: logs(), logsState: "ready" });
		expect(empty.health.state).toBe("empty");
		expect(empty.code.state).toBe("empty");
	});
});

describe("a new environment", () => {
	const blank = now({
		setup: { traces: false, logs: null, infrastructure: false, uptime: false, repositories: null },
		health: { services: [], totals: { services: 0, requests: 0, perSecond: 0, errorRate: 0, p95: null, degraded: 0 }, deploys: [], monitors: [] },
		risks: { signals: [], counts: { problems: 0, incidents: 0, alerts: 0, slos: 0, issues: 0, uptime: 0, saturation: 0 }, canManage: false },
	});

	it("opens on the Add data checklist, not empty sections", () => {
		expect(isNewEnvironment(blank, code({ code: null }), logs())).toBe(true);
		expect(setupSteps(blank, null, logs()).map((s) => [s.id, s.done])).toEqual([
			["traces", false],
			["logs", false],
			["infrastructure", false],
			["uptime", false],
			["repositories", false],
		]);
	});

	it("shows the sections once anything has arrived, or while a part did not answer", () => {
		expect(isNewEnvironment(blank, code(), logs())).toBe(false);
		expect(isNewEnvironment(blank, null, logs([LOG]))).toBe(false);
		expect(isNewEnvironment({ ...blank, partial: ["services"] }, null, null)).toBe(false);
		expect(isNewEnvironment(now(), null, null)).toBe(false);
	});
});

describe("links", () => {
	it("open only Engineering's pages", () => {
		const hrefs = [
			...Object.values(ENG_PAGES),
			serviceTracesHref("checkout"),
			serviceLogsHref("checkout"),
			logRecordHref("123"),
			traceRecordHref("span1", "trace1")!,
			...setupSteps(null, null, null).map((s) => s.href),
		];
		for (const href of hrefs) expect([href, workspaceOfRoute(href)]).toEqual([href, "engineering"]);
	});

	it("encode what they carry", () => {
		expect(serviceTracesHref("a b&c")).toBe("/logs/traces?services=a+b%26c");
		expect(logRecordHref("42")).toBe("/logs?selected=42");
		expect(traceRecordHref("s1", "t1")).toBe("/logs/traces?selected=s1&traceId=t1");
		expect(traceRecordHref("", "t1")).toBeNull();
	});

	it("link a repository to GitHub only for an owner/name key", () => {
		expect(repoSecurityUrl("acme/shop")).toBe("https://github.com/acme/shop/security");
		expect(repoSecurityUrl("acme/shop/../x")).toBeNull();
		expect(repoSecurityUrl("javascript:alert(1)")).toBeNull();
	});
});

describe("statuses", () => {
	it("color services by errors and checks, hosts by saturation", () => {
		expect(serviceStatus(0, null)).toBe("ok");
		expect(serviceStatus(0.02, null)).toBe("warning");
		expect(serviceStatus(0.06, null)).toBe("critical");
		expect(serviceStatus(0, { up: 1, down: 1, unknown: 0 })).toBe("critical");
		expect(saturationStatus(0.5, null)).toBe("ok");
		expect(saturationStatus(0.8, 0.1)).toBe("warning");
		expect(saturationStatus(null, 0.92)).toBe("critical");
	});

	it("formats money in dollars", () => {
		expect(formatUsd(4.25)).toBe("$4.25");
		expect(formatUsd(1234)).toBe("$1,234");
	});
});

describe("ClickHouse reads", () => {
	const w = { since: new Date("2026-11-10T00:00:00Z"), until: new Date("2026-11-17T00:00:00Z") };

	it("are bounded to a day, LIMITed and bind every value", () => {
		for (const q of [trendQuery(w, 60), slowestEndpointsQuery(w), deploysQuery(w), recentLogsQuery(w, "error", "check'out")]) {
			expect(q.sql).toMatch(/LIMIT \d+/);
			expect(q.sql).not.toContain("check'out");
			const times = Object.values(q.params).filter((v): v is number => typeof v === "number" && v > 1e9);
			expect(Math.max(...times) - Math.min(...times)).toBeLessThanOrEqual(86_400_000 + 60_000);
		}
		expect(Object.values(recentLogsQuery(w, "warning", "check'out").params)).toContain("check'out");
		expect(recentLogsQuery(w, "error", null).sql).not.toContain("ServiceName =");
	});

	it("read from the trace table placeholder and the logs table only", () => {
		for (const q of [trendQuery(w, 60), slowestEndpointsQuery(w), deploysQuery(w)]) expect(q.sql).toContain("FROM __TRACES__");
		expect(recentLogsQuery(w, "error", null).sql).toContain("FROM otel_logs");
	});
});

describe("the short cache", () => {
	it("shares a read in flight and for its lifetime, and forgets a failure", async () => {
		const cache = new ShortCache(1_000, 2);
		let reads = 0;
		const read = async () => ++reads;
		const [a, b] = await Promise.all([cache.get("k", read, 0), cache.get("k", read, 0)]);
		expect([a, b, reads]).toEqual([1, 1, 1]);
		await expect(cache.get("bad", async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
		expect(await cache.get("bad", read)).toBe(2);
		await cache.get("k2", read);
		await cache.get("k3", read);
		expect(cache.size).toBe(2);
	});
});
