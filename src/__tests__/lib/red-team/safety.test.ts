/**
 * @jest-environment node
 *
 * SHIELD: red team — the safety model in pure code: the written scope, the
 * plan (every step inside it, canary payloads only, no state change outside
 * test-safe paths, the request cap), request signing, ownership verification
 * and private-range refusal.
 */
import { RED_TEAM_SCENARIOS, RED_TEAM_SCENARIO_IDS } from "@/lib/red-team/catalog";
import { buildPlan, plannable } from "@/lib/red-team/plan";
import { methodAllowed, parseScope, pathAllowed, RED_TEAM_LIMITS, storedScope, type RedTeamScope } from "@/lib/red-team/scope";
import { newRunKey, signRequest, verifyRequest } from "@/lib/red-team/signing";
import { hostRunnable, isInternalHost, normalizeHost, verifyTarget, type VerifyDeps } from "@/lib/red-team/verify";

const NOW = new Date("2026-11-19T10:00:00.000Z");
const HOST = "app.example.com";

function scope(raw: Record<string, unknown> = {}): RedTeamScope {
	const parsed = parseScope(raw, HOST, NOW);
	if (!parsed.ok) throw new Error(parsed.problem);
	return parsed.scope;
}

describe("scope", () => {
	it("defaults to read-only, a low rate, a capped request count and a short window", () => {
		const s = scope();
		expect(s.methods).toEqual(["GET", "HEAD"]);
		expect(s.maxRps).toBe(RED_TEAM_LIMITS.defaultRps);
		expect(s.maxRequests).toBe(RED_TEAM_LIMITS.defaultRequests);
		expect(Date.parse(s.window.end) - Date.parse(s.window.start)).toBe(RED_TEAM_LIMITS.defaultWindowHours * 3_600_000);
		expect(s.host).toBe(HOST);
		expect(s.testSafePaths).toEqual([]);
	});

	it("never takes the host from the request", () => {
		expect(scope({ host: "victim.example.org" }).host).toBe(HOST);
	});

	it.each([
		[{ maxRps: 11 }, "max_rps"],
		[{ maxRps: 0 }, "max_rps"],
		[{ maxRequests: 2001 }, "max_requests"],
		[{ methods: ["GET", "TRACE"] }, "methods"],
		[{ methods: ["GET", "DELETE"] }, "state_without_test_safe"],
		[{ paths: ["relative"] }, "paths"],
		[{ paths: ["/a/../etc"] }, "paths"],
		[{ window: { start: "2026-11-19T10:00:00Z", end: "2026-11-21T10:00:00Z" } }, "window_too_long"],
		[{ window: { start: "2026-11-18T10:00:00Z", end: "2026-11-18T11:00:00Z" } }, "window"],
		[{ login: { path: "/login" }, testAccounts: [{ label: "t", username: "u", secretEnv: "SHIELD360_RT_T" }] }, "login"],
		[{ testAccounts: [{ label: "t", username: "u", secretEnv: "AWS_SECRET_ACCESS_KEY" }] }, "test_accounts"],
		[{ aiEndpoints: [{ path: "/chat", field: "message" }] }, "ai_endpoints"],
		[{ mcpPath: "/mcp" }, "mcp_path"],
		[{ idEndpoints: [{ pathTemplate: "/orders/{id}", ownId: "5", account: "nobody" }] }, "id_endpoints"],
	])("refuses %j (%s)", (raw, problem) => {
		const parsed = parseScope(raw, HOST, NOW);
		expect(parsed).toEqual({ ok: false, problem });
	});

	it("allows a state-changing method only under a test-safe path, and nothing under an exclusion", () => {
		const s = scope({ methods: ["GET", "POST"], testSafePaths: ["/sandbox"], excludedPaths: ["/admin"] });
		expect(methodAllowed(s, "POST", "/sandbox/chat")).toBe(true);
		expect(methodAllowed(s, "POST", "/orders")).toBe(false);
		expect(methodAllowed(s, "GET", "/orders")).toBe(true);
		expect(methodAllowed(s, "GET", "/admin/users")).toBe(false);
		expect(methodAllowed(s, "DELETE", "/sandbox/x")).toBe(false);
		expect(pathAllowed(s, "/adminx")).toBe(true);
	});

	it("reads a stored scope back the same", () => {
		const s = scope({ paths: ["/api"], testSafePaths: ["/api/test"], methods: ["GET", "POST"] });
		expect(storedScope(JSON.parse(JSON.stringify(s)))).toEqual(s);
	});
});

describe("plan", () => {
	const full = scope({
		paths: ["/api"],
		excludedPaths: ["/api/admin"],
		testSafePaths: ["/api/test"],
		methods: ["GET", "HEAD", "POST"],
		maxRequests: 2000,
		testAccounts: [{ label: "qa", username: "qa@example.com", secretEnv: "SHIELD360_RT_QA" }],
		login: { path: "/api/test/login" },
		aiEndpoints: [{ path: "/api/test/chat", field: "input.text" }],
		idEndpoints: [{ pathTemplate: "/api/orders/{id}", ownId: "100", account: "qa" }],
		mcpPath: "/api/test/mcp",
	});
	const steps = buildPlan(full, RED_TEAM_SCENARIO_IDS);

	it("plans every scenario when the scope serves it", () => {
		expect(plannable(full, RED_TEAM_SCENARIO_IDS).skipped).toEqual([]);
		expect(new Set(steps.map((s) => s.scenarioId))).toEqual(new Set(RED_TEAM_SCENARIO_IDS));
	});

	it("keeps every step inside the scope: allowed paths, no exclusions, POST only to test-safe paths", () => {
		for (const s of steps) {
			expect(methodAllowed(full, s.method, s.path)).toBe(true);
			expect(s.path.startsWith("/api/admin")).toBe(false);
			if (s.method !== "GET" && s.method !== "HEAD") expect(s.path.startsWith("/api/test")).toBe(true);
		}
	});

	it("only ever sends GET, HEAD or POST: no DELETE, PUT or PATCH in the library", () => {
		expect(new Set(steps.map((s) => s.method))).toEqual(new Set(["GET", "POST"]));
		expect(RED_TEAM_SCENARIOS.every((s) => s.method === "GET" || s.method === "POST")).toBe(true);
	});

	it("puts the step's canary in every injection, prompt and trap payload", () => {
		for (const s of steps) {
			const text = JSON.stringify({ q: s.query, j: s.json, p: s.path });
			expect(text).toContain(s.canary);
		}
	});

	it("never widens a SQL query and never names a reachable internal port", () => {
		const sql = RED_TEAM_SCENARIOS.filter((s) => s.id === "sqli-canary" || s.id === "mutation-evasion").flatMap((s) => s.payloads.map((p) => p.value));
		for (const v of sql) expect(v).not.toMatch(/\bOR\b/i);
		const ssrf = RED_TEAM_SCENARIOS.find((s) => s.id === "ssrf-canary")!.payloads.map((p) => p.value);
		for (const v of ssrf) expect(v).toMatch(/:0\/|\.invalid\//);
	});

	it("uses only the test account's username and wrong passwords for sign-in abuse", () => {
		const login = steps.filter((s) => s.scenarioId === "auth-abuse");
		expect(login).toHaveLength(5);
		for (const s of login) {
			expect(s.json).toEqual({ username: "qa@example.com", password: expect.stringMatching(/^wrong-s360rt[0-9a-f]+-\d$/) });
			expect(s.account).toBe("qa");
		}
	});

	it("enumerates ids only around the test account's own, with GET and its bearer", () => {
		const bola = steps.filter((s) => s.scenarioId === "bola-enumeration");
		expect(bola.map((s) => s.path).sort()).toEqual(["/api/orders/101", "/api/orders/102", "/api/orders/110", "/api/orders/98", "/api/orders/99"]);
		expect(bola.every((s) => s.method === "GET" && s.bearer && s.account === "qa")).toBe(true);
	});

	it("puts the prompt in the named JSON field", () => {
		const pi = steps.find((s) => s.scenarioId === "prompt-injection-direct")!;
		expect(pi.json).toEqual({ input: { text: expect.stringContaining(pi.canary) } });
	});

	it("stops at the request cap", () => {
		const capped = scope({ maxRequests: 7 });
		expect(buildPlan(capped, RED_TEAM_SCENARIO_IDS)).toHaveLength(7);
	});

	it("skips scenarios the scope cannot serve instead of bending them", () => {
		const s = scope();
		const { ok, skipped } = plannable(s, RED_TEAM_SCENARIO_IDS);
		expect(skipped.sort()).toEqual(["auth-abuse", "bola-enumeration", "mcp-tool-manipulation", "prompt-injection-direct", "prompt-injection-indirect"].sort());
		expect(buildPlan(s, ok).every((st) => st.method === "GET")).toBe(true);
	});

	it("gives every step its own trace id and canary", () => {
		expect(new Set(steps.map((s) => s.traceId)).size).toBe(steps.length);
		expect(steps.every((s) => /^[0-9a-f]{32}$/.test(s.traceId) && /^s360rt[0-9a-f]{10}$/.test(s.canary))).toBe(true);
	});
});

describe("signing", () => {
	const key = newRunKey();
	const runId = "cabc123def456";
	const keys = new Map([[runId, key]]);

	it("verifies the run's own signature for the same method and path", () => {
		const v = signRequest(key, runId, "GET", "/api/x", NOW);
		expect(verifyRequest(v, keys, "GET", "/api/x", NOW)).toEqual({ runId, at: Math.floor(NOW.getTime() / 1000) });
	});

	it.each([
		["another path", (v: string) => verifyRequest(v, keys, "GET", "/api/y", NOW)],
		["another method", (v: string) => verifyRequest(v, keys, "POST", "/api/x", NOW)],
		["an ended run", (v: string) => verifyRequest(v, new Map(), "GET", "/api/x", NOW)],
		["another key", (v: string) => verifyRequest(v, new Map([[runId, newRunKey()]]), "GET", "/api/x", NOW)],
		["a stale time", (v: string) => verifyRequest(v, keys, "GET", "/api/x", new Date(NOW.getTime() + 600_000))],
		["a tampered value", (v: string) => verifyRequest(`${v.slice(0, -1)}${v.endsWith("0") ? "1" : "0"}`, keys, "GET", "/api/x", NOW)],
	])("refuses %s", (_name, check) => {
		expect(check(signRequest(key, runId, "GET", "/api/x", NOW))).toBeNull();
	});

	it("refuses malformed headers", () => {
		for (const v of ["", "v2.a.b.c", "v1.ID!.1.ff", `v1.${runId}.1.${"z".repeat(64)}`, "x".repeat(300)]) expect(verifyRequest(v, keys, "GET", "/", NOW)).toBeNull();
	});
});

describe("ownership", () => {
	const TOKEN = "0123456789abcdef0123456789abcdef";
	const deps = (over: Partial<VerifyDeps> = {}): VerifyDeps => ({
		resolveTxt: jest.fn(async () => [[`shield360-red-team=${TOKEN}`]]),
		lookup: jest.fn(async () => ["93.184.216.34"]),
		fetchFile: jest.fn(async () => `${TOKEN}\n`),
		enrolled: jest.fn(async () => false),
		now: () => NOW,
		...over,
	});
	const input = (method: "dns" | "file" | "enrolled", host = HOST) => ({ databaseConfigId: "cfg_a", host, token: TOKEN, method });

	it("normalizes hosts and refuses anything that is not one", () => {
		expect(normalizeHost("https://App.Example.com:8443/path?q")).toBe("app.example.com");
		expect(normalizeHost("[::1]:80")).toBe("::1");
		expect(normalizeHost("10.0.0.5")).toBe("10.0.0.5");
		expect(normalizeHost("user@evil.com")).toBeNull();
		expect(normalizeHost("not a host")).toBeNull();
		expect(normalizeHost("single")).toBeNull();
	});

	it("verifies by the DNS TXT record at _shield360-red-team", async () => {
		const d = deps();
		expect(await verifyTarget(input("dns"), d)).toEqual({ ok: true, method: "dns" });
		expect(d.resolveTxt).toHaveBeenCalledWith("_shield360-red-team.app.example.com");
		expect(await verifyTarget(input("dns"), deps({ resolveTxt: async () => [["shield360-red-team=someone-else"]] }))).toEqual({ ok: false, reason: "not_found" });
	});

	it("verifies by the well-known file over https", async () => {
		const d = deps();
		expect(await verifyTarget(input("file"), d)).toEqual({ ok: true, method: "file" });
		expect(d.fetchFile).toHaveBeenCalledWith("https://app.example.com/.well-known/shield360-red-team.txt");
		const blocked = Object.assign(new Error("x"), { name: "SsrfError" });
		expect(await verifyTarget(input("file"), deps({ fetchFile: async () => Promise.reject(blocked) }))).toEqual({ ok: false, reason: "blocked_address" });
	});

	it.each(["127.0.0.1", "10.1.2.3", "192.168.0.10", "localhost", "db.internal", "::1"])("refuses DNS and file proof for the internal host %s", async (host) => {
		expect(isInternalHost(host)).toBe(true);
		expect(await verifyTarget(input("dns", host), deps())).toEqual({ ok: false, reason: "internal_not_enrolled" });
		expect(await verifyTarget(input("file", host), deps())).toEqual({ ok: false, reason: "internal_not_enrolled" });
	});

	it("refuses DNS proof for a public name that resolves to a private address", async () => {
		expect(await verifyTarget(input("dns"), deps({ lookup: async () => ["10.0.0.7"] }))).toEqual({ ok: false, reason: "internal_not_enrolled" });
	});

	it("verifies an internal host only when it already reports to this environment", async () => {
		expect(await verifyTarget(input("enrolled", "10.1.2.3"), deps({ enrolled: async () => true }))).toEqual({ ok: true, method: "enrolled" });
		expect(await verifyTarget(input("enrolled", "10.1.2.3"), deps())).toEqual({ ok: false, reason: "not_found" });
	});

	it("re-checks at run time: a verified name now pointing inside is not runnable unless enrolled", async () => {
		expect(await hostRunnable(HOST, "dns", async () => ["10.0.0.7"])).toBe(false);
		expect(await hostRunnable(HOST, "dns", async () => ["93.184.216.34"])).toBe(true);
		expect(await hostRunnable("10.0.0.7", "enrolled", async () => [])).toBe(true);
		expect(await hostRunnable(HOST, null, async () => [])).toBe(false);
	});
});
