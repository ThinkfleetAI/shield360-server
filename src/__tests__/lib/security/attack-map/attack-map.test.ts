/**
 * @jest-environment node
 *
 * SHIELD: attack map — the reads stay within the live views' budget (a
 * bounded window, a LIMIT, the Edge service bound, never a query string), a
 * failed read is said rather than shown as zero, networks stand in for
 * addresses, and the world outlines cover the countries Edge reports.
 */

jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/security/live/read", () => ({
	defaultLiveReader: { traces: jest.fn(), collector: jest.fn() },
	isoOf: (v: unknown) => (typeof v === "string" && v ? new Date(`${v.replace(" ", "T")}Z`).toISOString() : null),
}));

import { attackersQuery, cachedAttackMap, countriesQuery, dayQuery, feedQuery, readAttackMap, targetsQuery } from "@/lib/security/attack-map/read";
import { AM_LIMITS, abuseIpdbHref, composeAttackMap, countryCode, type AttackMapRaw } from "@/lib/security/attack-map/shared";
import { WORLD_COUNTRIES, WORLD_POINTS, WORLD_VIEWBOX } from "@/lib/security/attack-map/world";
import { EDGE_SERVICE } from "@/lib/security/edge-traffic/shared";

const END = new Date("2026-12-03T12:00:00Z");

describe("attack map reads", () => {
	const builders = [
		["countries", countriesQuery, 60 * 60, AM_LIMITS.countries],
		["attackers", attackersQuery, 60 * 60, AM_LIMITS.attackers],
		["targets", targetsQuery, 60 * 60, AM_LIMITS.targets],
		["feed", feedQuery, 60 * 60, AM_LIMITS.feed],
		["day", dayQuery, 24 * 60 * 60, null],
	] as const;

	it.each(builders)("%s is bounded by time, names the Edge service and binds its values", (_name, build, seconds, limit) => {
		const { sql, params } = build("otel_traces", END);
		expect(sql).toContain("Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9)");
		expect(sql).toContain("ServiceName = {service:String}");
		expect(params).toEqual({ start: END.getTime() / 1000 - seconds, end: END.getTime() / 1000, service: EDGE_SERVICE });
		if (limit !== null) expect(sql).toMatch(new RegExp(`LIMIT ${limit}\\s*$`));
		else expect(sql).not.toMatch(/GROUP BY/);
		expect(sql).not.toMatch(/url\.full|url\.query/);
	});

	it("reads only spans that carry an Edge event for every flagged breakdown", () => {
		for (const build of [attackersQuery, targetsQuery, feedQuery, dayQuery]) expect(build("t", END).sql).toContain("has(Events.Name, 'shield360.edge.event')");
	});

	const fakeReader = (rows: Record<string, Record<string, unknown>[] | Error>) => ({
		collector: jest.fn(),
		traces: jest.fn(async (_db: string, build: (t: string) => { sql: string }) => {
			const sql = build("otel_traces").sql;
			const key = sql.includes("uniqIf") ? "countries" : sql.includes("GROUP BY ip") ? "attackers" : sql.includes("arrayJoin") ? "targets" : sql.includes("ORDER BY Timestamp DESC") ? "feed" : "day";
			const out = rows[key] ?? [];
			if (out instanceof Error) throw out;
			return out;
		}),
	});

	it("parses each read and leaves a failed one null", async () => {
		const reader = fakeReader({
			countries: [{ country: "cn", requests: "10", flagged: "4", blocked: "3", attackers: "2" }],
			attackers: [{ ip: "1.2.3.4", network: "1.2.3.0/24", country: "CN", asn: "4134", org: "Chinanet", flagged: 4, blocked: 3, last: "2026-12-03 11:59:00.000" }],
			targets: new Error("boom"),
			day: [{ flagged: 40, blocked: 30 }],
			feed: [{ time: "2026-12-03 11:59:00.000", ip: "1.2.3.4", network: "1.2.3.0/24", country: "CN", org: "Chinanet", method: "GET", path: "/wp-login.php", rule: "waf.blocked", blocked: 1 }],
		});
		const raw = await readAttackMap("db1", END, reader);
		expect(reader.traces).toHaveBeenCalledTimes(5);
		expect(raw.targets).toBeNull();
		expect(raw.countries).toEqual([{ country: "cn", requests: 10, flagged: 4, blocked: 3, attackers: 2 }]);
		expect(raw.attackers?.[0]).toMatchObject({ asn: 4134, last: "2026-12-03T11:59:00.000Z" });
		expect(raw.feed?.[0]).toMatchObject({ blocked: true, path: "/wp-login.php" });
		expect(raw.day).toEqual({ flagged: 40, blocked: 30 });
	});

	it("shares one read per environment", async () => {
		const reader = fakeReader({});
		const now = () => new Date(END.getTime() + 1);
		await Promise.all([cachedAttackMap("db-shared", now, reader), cachedAttackMap("db-shared", now, reader)]);
		expect(reader.traces).toHaveBeenCalledTimes(5);
		await cachedAttackMap("db-other", now, reader);
		expect(reader.traces).toHaveBeenCalledTimes(10);
	});
});

describe("composeAttackMap", () => {
	const raw: AttackMapRaw = {
		at: END.toISOString(),
		countries: [
			{ country: "cn", requests: 10, flagged: 4, blocked: 3, attackers: 2 },
			{ country: "CN", requests: 5, flagged: 1, blocked: 1, attackers: 1 },
			{ country: "", requests: 100, flagged: 0, blocked: 0, attackers: 0 },
			{ country: "US", requests: 50, flagged: 10, blocked: 2, attackers: 3 },
		],
		attackers: [
			{ ip: "1.2.3.4", network: "1.2.3.0/24", country: "CN", asn: 4134, org: "Chinanet", flagged: 4, blocked: 3, last: "2026-12-03T11:58:00.000Z" },
			{ ip: "1.2.3.9", network: "1.2.3.0/24", country: "CN", asn: 4134, org: "Chinanet", flagged: 1, blocked: 1, last: "2026-12-03T11:59:00.000Z" },
		],
		targets: [
			{ rule: "waf.sqli", path: "/login", flagged: 3, blocked: 3 },
			{ rule: "waf.sqli", path: "/search", flagged: 2, blocked: 0 },
			{ rule: "rate.limit", path: "/login", flagged: 1, blocked: 1 },
		],
		day: null,
		feed: [{ at: null, ip: "1.2.3.4", network: "1.2.3.0/24", country: "cn", org: "", method: "GET", path: "/", rule: "waf.sqli", blocked: true }],
	};

	it("merges countries by code, totals the hour and says what failed", () => {
		const map = composeAttackMap(raw, { clientIps: false, cachedSeconds: 30 });
		expect(map.countries.map((c) => [c.country, c.flagged])).toEqual([
			["US", 10],
			["CN", 5],
			["", 0],
		]);
		expect(map.totals).toEqual({ requests: 165, flagged: 15, blocked: 6, attackers: 6, notBlocked: 9, dayBlocked: null, dayFlagged: null });
		expect(map.failed).toEqual(["day"]);
	});

	it("shows networks, never addresses, when the viewer may not see addresses", () => {
		const map = composeAttackMap(raw, { clientIps: false, cachedSeconds: 30 });
		expect(map.attackers).toEqual([{ client: "1.2.3.0/24", isNetwork: true, country: "CN", asn: 4134, org: "Chinanet", flagged: 5, blocked: 4, last: "2026-12-03T11:59:00.000Z" }]);
		expect(map.feed[0]).toMatchObject({ client: "1.2.3.0/24", isNetwork: true, country: "CN" });
		expect(JSON.stringify(map)).not.toContain("1.2.3.4");
		const withIps = composeAttackMap(raw, { clientIps: true, cachedSeconds: 30 });
		expect(withIps.attackers.map((a) => a.client)).toEqual(["1.2.3.4", "1.2.3.9"]);
	});

	it("ranks rules and paths", () => {
		const map = composeAttackMap(raw, { clientIps: false, cachedSeconds: 30 });
		expect(map.rules).toEqual([
			{ name: "waf.sqli", flagged: 5, blocked: 3 },
			{ name: "rate.limit", flagged: 1, blocked: 1 },
		]);
		expect(map.paths[0]).toEqual({ name: "/login", flagged: 4, blocked: 4 });
	});

	it("keeps only alpha-2 country codes", () => {
		expect(countryCode(" de ")).toBe("DE");
		expect(countryCode("DEU")).toBe("");
		expect(countryCode("<b>")).toBe("");
	});
});

describe("abuseIpdbHref", () => {
	it.each([
		["8.8.8.8", "https://www.abuseipdb.com/check/8.8.8.8"],
		["8.8.8.0/24", "https://www.abuseipdb.com/check-block/8.8.8.0/24"],
		["8.8.0.0/16", null],
		["10.1.2.0/24", null],
		["192.168.1.1", null],
		["172.20.0.0/24", null],
		["2001:db8::/48", null],
		["999.1.1.1", null],
		["8.8.8.8/33", null],
		["javascript:alert(1)", null],
	])("%s -> %s", (client, href) => {
		expect(abuseIpdbHref(client)).toBe(href);
	});
});

describe("world outlines", () => {
	it("cover the large countries once each, inside the drawing box", () => {
		const codes = WORLD_COUNTRIES.map((c) => c.code).filter(Boolean);
		expect(new Set(codes).size).toBe(codes.length);
		for (const code of ["US", "GB", "FR", "DE", "CN", "RU", "IN", "BR", "AU", "JP", "NG", "ZA", "IR", "KP", "RS"]) expect(codes).toContain(code);
		for (const c of WORLD_COUNTRIES) {
			expect(c.c[0]).toBeGreaterThanOrEqual(0);
			expect(c.c[0]).toBeLessThanOrEqual(WORLD_VIEWBOX.width);
			expect(c.c[1]).toBeGreaterThanOrEqual(0);
			expect(c.c[1]).toBeLessThanOrEqual(WORLD_VIEWBOX.height);
		}
	});

	it("places Russia and Fiji on the east of the map, not across it", () => {
		const at = (code: string) => WORLD_COUNTRIES.find((c) => c.code === code)!.c;
		expect(at("RU")[0]).toBeGreaterThan(600);
		expect(at("FJ")[0]).toBeGreaterThan(950);
		expect(at("US")[0]).toBeLessThan(400);
	});

	it("gives small places a point", () => {
		expect(WORLD_POINTS.SG).toBeDefined();
		expect(WORLD_POINTS.HK).toBeDefined();
	});
});
