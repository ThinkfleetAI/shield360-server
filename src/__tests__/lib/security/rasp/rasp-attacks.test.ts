/**
 * @jest-environment node
 *
 * SHIELD: RASP attacks — every app's attacks for Security → RASP → Attacks:
 * the tenant's rows only, filters bound as parameters, open work first, and
 * "Block this" only where runtime protection can block.
 */
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { intelligenceDataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { getRaspAttacks, raspAttackQueries } from "@/lib/security/rasp/attacks";
import { canBlockAttack, isOpenAttack, raspAttackFilters, RASP_ATTACKS_LIMIT } from "@/lib/security/rasp/attacks-shared";
import { isValidAppName } from "@/lib/security/app-identity";
import { ruleDraftAction } from "@/lib/security/rasp/rule-builder";
import { raspRuleDraftLink } from "@/lib/security/waf-rasp-links";

const WINDOW = { start: new Date("2026-11-09T00:00:00Z"), end: new Date("2026-11-16T00:00:00Z") };
const collector = intelligenceDataCollector as jest.Mock;

describe("the queries", () => {
	it("read only the tenant's events, and never a snippet or an input", () => {
		const q = raspAttackQueries("cfg_a", WINDOW, {});
		for (const sql of [q.totals, q.groups]) {
			expect(sql).toContain(tenantPredicate("cfg_a"));
			expect(sql).not.toContain("snippet");
			expect(sql).not.toContain("input_key");
		}
		expect(q.params).toEqual({});
	});

	it("bind every filter as a parameter, never in the query text", () => {
		const q = raspAttackQueries("cfg_a", WINDOW, { app: "shop'; DROP", attack: "sql_injection", decision: "monitored" });
		expect(q.groups).toContain("app = {app:String}");
		expect(q.groups).toContain("attack = {attack:String}");
		expect(q.groups).toContain("decision = {decision:String}");
		expect(q.groups).not.toContain("DROP");
		expect(q.params).toEqual({ app: "shop'; DROP", attack: "sql_injection", decision: "monitored" });
	});

	it("put what was let through first, and read one row past the limit to say there is more", () => {
		const q = raspAttackQueries("cfg_a", WINDOW, {});
		expect(q.groups).toMatch(/ORDER BY monitored > 0 DESC, events DESC/);
		expect(q.groups).toContain(`LIMIT ${RASP_ATTACKS_LIMIT + 1}`);
	});
});

describe("the filters a request may carry", () => {
	it("keeps valid ones and drops the rest", () => {
		expect(raspAttackFilters({ app: "orders-api", attack: "sql_injection", decision: "blocked" }, isValidAppName)).toEqual({ app: "orders-api", attack: "sql_injection", decision: "blocked" });
		expect(raspAttackFilters({ app: "bad'app", attack: "nope", decision: "maybe" }, isValidAppName)).toEqual({});
		expect(raspAttackFilters({}, isValidAppName)).toEqual({});
	});
});

describe("reading attacks", () => {
	beforeEach(() => collector.mockReset());

	it("shapes the rows and the totals, and says when there are more", async () => {
		const row = (i: number) => ({ app: "shop", route: `/r${i}`, method: "GET", attack: "sql_injection", events: "3", blocked: "1", monitored: "2", last_seen: "2026-11-15 10:00:00", latest_event_id: "a".repeat(32), rules: ["sqli.1"], cve: "" });
		collector.mockImplementation(async ({ query }: { query: string }) =>
			query.includes("GROUP BY app, route, attack")
				? { data: Array.from({ length: RASP_ATTACKS_LIMIT + 1 }, (_, i) => row(i)) }
				: { data: [{ events: "9", blocked: "3", monitored: "6", apps: "1" }] }
		);
		const result = await getRaspAttacks("cfg_a", WINDOW);
		expect(result.totals).toEqual({ events: 9, blocked: 3, monitored: 6, apps: 1 });
		expect(result.groups).toHaveLength(RASP_ATTACKS_LIMIT);
		expect(result.groups[0]).toMatchObject({ app: "shop", route: "/r0", events: 3, blocked: 1, monitored: 2, rules: ["sqli.1"] });
		expect(result.truncated).toBe(true);
	});

	it("says the events are unavailable, not that there were none, when they cannot be read", async () => {
		collector.mockResolvedValue({ err: "Code: 60. UNKNOWN_TABLE" });
		const result = await getRaspAttacks("cfg_a", WINDOW);
		expect(result.unavailable).toBe(true);
		expect(result.groups).toEqual([]);
	});
});

describe("what a row offers", () => {
	it("is open while anything was only monitored", () => {
		expect(isOpenAttack({ monitored: 1 })).toBe(true);
		expect(isOpenAttack({ monitored: 0 })).toBe(false);
	});

	it("never offers to block an attack runtime protection only reports", () => {
		expect(canBlockAttack("sql_injection")).toBe(true);
		expect(canBlockAttack("xss")).toBe(false);
		expect(canBlockAttack("baseline")).toBe(false);
		expect(canBlockAttack("made_up")).toBe(false);
	});
});

describe("Block this", () => {
	it("starts a block rule only when the link asks for one; anything else is monitor", () => {
		expect(ruleDraftAction("block")).toBe("block");
		for (const v of ["monitor", "alert", "", null, undefined, "BLOCK"]) expect(ruleDraftAction(v)).toBe("monitor");
		// SHIELD: security rules engine — the draft opens on the Rules page, where custom rules are made.
		const href = raspRuleDraftLink("shop", { route: "/cart", attack: "sql_injection", action: "block" });
		const url = new URL(href, "https://example.com");
		expect(url.pathname).toBe("/security/rules");
		expect(url.searchParams.get("app")).toBe("shop");
		expect(url.searchParams.get("draftExpr")).toBe('request.route == "/cart" && attack.type == "sql_injection"');
		expect(url.searchParams.get("draftAction")).toBe("block");
		expect(new URL(raspRuleDraftLink("shop", { route: "/cart", attack: "sql_injection" }), "https://example.com").searchParams.get("draftAction")).toBe("monitor");
		// Nothing valid to draft from: the app's rules, no draft.
		expect(raspRuleDraftLink("shop", { attack: "made_up" })).toBe("/security/rules?app=shop");
	});
});

describe("one rule's attacks (SHIELD: security drill-down)", () => {
	it("filters by the rule an event reports, as a bound parameter, and drops a malformed one", () => {
		const q = raspAttackQueries("cfg_a", WINDOW, { rule: "custom.s360-r1" });
		expect(q.groups).toContain("rule = {rule:String}");
		expect(q.params).toMatchObject({ rule: "custom.s360-r1" });
		expect(raspAttackFilters({ rule: "custom.s360-r1" }, () => true)).toEqual({ rule: "custom.s360-r1" });
		expect(raspAttackFilters({ rule: "x' OR 1" }, () => true)).toEqual({});
	});
});
