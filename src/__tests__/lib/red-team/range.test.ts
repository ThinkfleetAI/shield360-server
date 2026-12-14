/**
 * @jest-environment node
 *
 * SHIELD: attack range — which environments count as a range, what each round
 * sets, and the input the range routes accept.
 */
import { parseScope } from "@/lib/red-team/scope";
import {
	assertRange,
	AttackRangeError,
	isRangeEnvironment,
	parseEvidenceQuery,
	parseRangeLayers,
	parseRangeRun,
	parseRangeWindow,
	RANGE_ROUNDS,
	rangeEnvironments,
	rangeExtras,
	rangeScope,
} from "@/lib/red-team/range";

const env = (v?: string) => ({ SHIELD360_ATTACK_RANGE_ENVIRONMENTS: v }) as unknown as NodeJS.ProcessEnv;
const ctx = (databaseConfigId: string) => ({ organisationId: "org", projectId: "proj", databaseConfigId, userId: "u", via: "apiKey" as const });

describe("range environments", () => {
	it("is nothing unless the operator lists it", () => {
		expect(rangeEnvironments(env()).size).toBe(0);
		expect(isRangeEnvironment("cfg_range", env())).toBe(false);
		expect(isRangeEnvironment("cfg_range", env(" cfg_range , other"))).toBe(true);
		expect(isRangeEnvironment("cfg_prod", env("cfg_range"))).toBe(false);
	});

	it("ignores malformed entries", () => {
		expect([...rangeEnvironments(env("a b,../x,,ok_1"))]).toEqual(["ok_1"]);
	});

	it("refuses every other environment with not_range", () => {
		expect(() => assertRange(ctx("cfg_prod"), env("cfg_range"))).toThrow(AttackRangeError);
		expect(() => assertRange(ctx("cfg_range"), env("cfg_range"))).not.toThrow();
	});
});

describe("layers", () => {
	it("maps the four rounds: monitor, Edge, triangle, square", () => {
		expect(parseRangeLayers({ round: 1 })).toEqual({ edge: "monitor", app: "off", host: "monitor" });
		expect(parseRangeLayers({ round: 2 })).toEqual({ edge: "block", app: "off", host: "monitor" });
		expect(parseRangeLayers({ round: 3 })).toEqual({ edge: "block", app: "block", host: "monitor" });
		expect(parseRangeLayers({ round: 4 })).toEqual({ edge: "block", app: "block", host: "auto" });
	});

	it("returns a copy, never the table", () => {
		const l = parseRangeLayers({ round: 4 })!;
		l.host = "monitor";
		expect(RANGE_ROUNDS[4].host).toBe("auto");
	});

	it.each([null, [], { round: 5 }, { round: "1" }, { edge: "block" }, { edge: "drop", app: "off", host: "monitor" }, { edge: "block", app: "off", host: "kill" }])("refuses %j", (body) => {
		expect(parseRangeLayers(body)).toBeNull();
	});

	it("turns everything on in the full square, and only there", () => {
		expect(rangeExtras(RANGE_ROUNDS[1])).toEqual({ honeypots: { enabled: true, mode: "monitor" }, defendTraps: "monitor", containment: "monitor", hostDecoys: false, fanOut: false });
		expect(rangeExtras(RANGE_ROUNDS[2])).toMatchObject({ honeypots: { mode: "block" }, defendTraps: "monitor", containment: "monitor" });
		expect(rangeExtras(RANGE_ROUNDS[3])).toMatchObject({ defendTraps: "block", containment: "monitor", hostDecoys: false });
		expect(rangeExtras(RANGE_ROUNDS[4])).toEqual({ honeypots: { enabled: true, mode: "block" }, defendTraps: "block", containment: "auto", hostDecoys: true, fanOut: true });
	});

	it("accepts explicit layers", () => {
		expect(parseRangeLayers({ edge: "block", app: "monitor", host: "monitor" })).toEqual({ edge: "block", app: "monitor", host: "monitor" });
	});
});

describe("runs", () => {
	it("accepts a kind and a host, with defaults", () => {
		expect(parseRangeRun({ kind: "adaptive", host: "range-edge.shield360-range.svc.cluster.local" })).toEqual({
			kind: "adaptive",
			host: "range-edge.shield360-range.svc.cluster.local",
			scheme: "http",
			port: 80,
			windowMinutes: 60,
		});
	});

	it.each([
		{ kind: "scan", host: "a.example" },
		{ kind: "blackbox", host: "10.0.0.1" },
		{ kind: "blackbox", host: "a.example", port: 0 },
		{ kind: "blackbox", host: "a.example", scheme: "ftp" },
		{ kind: "blackbox", host: "a.example", windowMinutes: 600 },
		{ kind: "blackbox" },
	])("refuses %j", (body) => {
		expect(parseRangeRun(body)).toBeNull();
	});

	it("builds a scope the red team's own parser accepts as is", () => {
		const now = new Date("2026-11-20T10:00:00Z");
		const host = "range-edge.shield360-range.svc.cluster.local";
		const parsed = parseScope(rangeScope(host, "http", 80, now, 60), host, now);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		expect(parsed.scope).toMatchObject({ host, scheme: "http", port: 80, maxRps: 5, login: { path: "/api/login" }, mcpPath: "/mcp" });
		expect(parsed.scope.testAccounts[0].secretEnv).toMatch(/^SHIELD360_RT_/);
		expect(Date.parse(parsed.scope.window.end) - now.getTime()).toBe(3_600_000);
	});
});

describe("reads", () => {
	const start = "2026-11-20T10:00:00Z";

	it("bounds the window to six hours", () => {
		expect(parseRangeWindow({ start, end: "2026-11-20T11:00:00Z" })).not.toBeNull();
		expect(parseRangeWindow({ start, end: "2026-11-20T17:00:01Z" })).toBeNull();
		expect(parseRangeWindow({ start, end: start })).toBeNull();
		expect(parseRangeWindow({ start: "nope", end: start })).toBeNull();
	});

	it("keeps only well-formed trace ids and needs one", () => {
		const id = "0123456789abcdef0123456789abcdef";
		expect(parseEvidenceQuery({ start, end: "2026-11-20T11:00:00Z", traceIds: [id, "x", 3, id] })).toEqual({ traceIds: [id], window: expect.any(Object) });
		expect(parseEvidenceQuery({ start, end: "2026-11-20T11:00:00Z", traceIds: ["x"] })).toBeNull();
		expect(parseEvidenceQuery({ start, end: "2026-11-20T11:00:00Z", traceIds: new Array(2001).fill(id) })).toBeNull();
	});
});
