/**
 * @jest-environment node
 *
 * SHIELD: Security command center drill-downs — the pure parts: the query a
 * panel takes, which Edge events a tactic stands for (as tacticCounts files
 * them), the bounded queries, and masking clients into their networks.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(), queryScopedTracesSql: jest.fn() }));
jest.mock("@/lib/platform/analyst/scope", () => ({ AnalystError: class extends Error {} }));

import { attackGroupsFor, edgeMatchOf, evidenceWindow, raspAttackQuery, raspGroupsFor, tacticOfAlert } from "@/lib/platform/security-command/detail";
import { parseSccDetail, sccDetailUrl } from "@/lib/platform/security-command/detail-shared";
import { buildEdgeAttackQueries } from "@/lib/security/runtime-events/shared";

const params = (q: string) => new URLSearchParams(q);
const W = { start: new Date("2026-11-18T10:00:00Z"), end: new Date("2026-11-18T11:00:00Z") };

describe("parseSccDetail", () => {
	it("takes each kind, with defaults", () => {
		expect(parseSccDetail(params("kind=tactic&tactic=TA0001"))).toEqual({ kind: "tactic", tactic: "TA0001", window: "1h", page: 0 });
		expect(parseSccDetail(params("kind=attack&attack=sql_injection&window=24h&page=3"))).toEqual({ kind: "attack", attack: "sql_injection", window: "24h", page: 3 });
		expect(parseSccDetail(params("kind=severity&severity=info"))).toEqual({ kind: "severity", severity: "info", cursor: null });
		expect(parseSccDetail(params("kind=finding&id=abc_1"))).toEqual({ kind: "finding", id: "abc_1" });
		expect(parseSccDetail(params("kind=tactic&tactic=toString"))).toEqual({ field: "tactic" });
		expect(parseSccDetail(params("kind=tactic&tactic=TA0001&page=1.5"))).toEqual({ field: "page" });
	});

	it("round-trips the URL a panel asks", () => {
		const url = sccDetailUrl({ kind: "attack", attack: "xss" }, "24h", { page: 2 });
		expect(parseSccDetail(new URL(url, "https://x").searchParams)).toEqual({ kind: "attack", attack: "xss", window: "24h", page: 2 });
	});
});

describe("which events a tactic stands for", () => {
	it("Reconnaissance: its Edge categories, scan-like WAF attacks, no fallback", () => {
		const match = edgeMatchOf({ kind: "tactic", tactic: "TA0043", window: "1h", page: 0 });
		expect(match).toMatchObject({ kind: "tactic", waf: { scan: true, inject: false, fallback: false } });
		if (match?.kind !== "tactic") throw new Error();
		expect(match.categoryRules).toEqual(expect.arrayContaining(["deception.hit", "reputation.flagged", "openapi.violation", "bot.fake"]));
		expect(match.waf?.known).toEqual(expect.arrayContaining(["scanner", "deception"]));
	});

	it("Initial Access takes unknown WAF attack names, as the bar counts them", () => {
		const match = edgeMatchOf({ kind: "tactic", tactic: "TA0001", window: "1h", page: 0 });
		expect(match).toMatchObject({ waf: { inject: true, fallback: true } });
	});

	it("builds bounded, parameterised queries", () => {
		const match = edgeMatchOf({ kind: "attack", attack: "sqli", window: "1h", page: 0 })!;
		const q = buildEdgeAttackQueries("otel_traces", W, match, { byAddress: false, limit: 20, offset: 40, rows: 300 })!;
		expect(q.groups.sql).toContain("LIMIT 21 OFFSET 40");
		expect(q.groups.sql).not.toContain("sqli");
		expect(q.groups.params).toMatchObject({ attack: "sqli", start: W.start.getTime() / 1000, end: W.end.getTime() / 1000 });
		// Masked: the network is the key.
		expect(q.groups.sql).toContain("if(ev_attrs['shield360.edge.client.network'] != ''");
		const rows = q.rows(["a", "b"]);
		expect(rows.sql).toContain("has({clients:Array(String)}, client)");
		expect(rows.sql).toContain("LIMIT 300");
		expect(rows.params.clients).toEqual(["a", "b"]);
		// No request value is read: labels, rules and counts only.
		for (const sql of [q.groups.sql, rows.sql]) expect(sql).not.toMatch(/http\.request\.body|snippet|header/i);
	});

	it("RASP: the tenant's events in the window, the attack as a parameter", () => {
		const q = raspAttackQuery("db_a", W, "deception");
		expect(q.query).toContain("'db_a'");
		expect(q.query).toContain("attack = {attack:String}");
		expect(q.query).toContain("LIMIT 200");
		expect(q.params).toEqual({ attack: "deception" });
	});
});

describe("shaping", () => {
	it("masks clients into their networks and attaches each breakdown", () => {
		const groups = attackGroupsFor(
			[
				{ client: "198.51.100.7", network: "198.51.100.0/24", kind: "scanner", events: 2, blocked: 1, challenged: 0, allowed: 1, apps: ["a"], routes: [], rules: [], first: "2026-11-18 10:00:00.000", last: "2026-11-18 10:30:00.000" },
				{ client: "2001:db8:1:2::5", network: "", kind: "bot", events: 1, blocked: 1, challenged: 0, allowed: 0, apps: [], routes: [], rules: [], first: "2026-11-18 10:10:00.000", last: "2026-11-18 10:20:00.000" },
			],
			[{ client: "198.51.100.7", app: "a", route: "/x", rule: "waf.matched", decision: "allowed", events: 1, last: "2026-11-18 10:30:00.000", rule_ids: ["942100"] }],
			false,
			[{ id: "act1", target: "198.51.100.0/24", outcome: "blocked", expiresAt: null }]
		);
		expect(groups.map((g) => g.client)).toEqual(["198.51.100.0/24", "2001:db8:1::/48"]);
		expect(groups[0]).toMatchObject({ masked: true, active: { id: "act1", outcome: "blocked" }, rows: [{ route: "/x", ruleIds: ["942100"], decision: "allowed" }] });
	});

	it("RASP by app, only the tactic's attacks", () => {
		const rows = [
			{ app: "shop", attack: "sql_injection", route: "/q", rule: "r", decision: "monitored", events: 2, first: "", last: "2026-11-18 10:00:00" },
			{ app: "shop", attack: "deception", route: "/.env", rule: "d", decision: "blocked", events: 1, first: "", last: "2026-11-18 10:05:00" },
		];
		expect(raspGroupsFor(rows, "TA0001")[0]).toMatchObject({ app: "shop", events: 2, allowed: 2, blocked: 0 });
		expect(raspGroupsFor(rows, null)[0].events).toBe(3);
	});

	it("a detection's window: an hour before it fired, at most a day, never past now", () => {
		const now = new Date("2026-11-18T12:00:00Z");
		const w = evidenceWindow(new Date("2026-11-10T00:00:00Z"), new Date("2026-11-18T11:00:00Z"), now);
		expect(w.end.toISOString()).toBe("2026-11-18T11:05:00.000Z");
		expect(w.end.getTime() - w.start.getTime()).toBe(86_400_000);
		expect(tacticOfAlert("guard.sensitive_data", "")).toBe("TA0010");
		expect(tacticOfAlert("rasp.attack", "command_injection")).toBe("TA0002");
	});
});
