import {
	ATTENTION_RULES,
	deviceHealth,
	EMPTY_RULES,
	guardLevelOf,
	mapAgents,
	mapCompliance,
	mapCost,
	mapFleet,
	mapVisibility,
	parseOverviewQuery,
	percentChange,
	setupChecklist,
	STALE_AFTER_MS,
	withMeta,
} from "@/lib/platform/home/overview-rules";
import type { AppsSection, BuildSection, CostSection } from "@/lib/platform/home/overview-types";

const NOW = Date.parse("2026-09-27T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms);

describe("section mappers", () => {
	it("maps the Costs report to the cost card, counting only shadow tools", () => {
		expect(
			mapCost({
				totals: { billed: 10.005, savings: -2.5, untrackedValue: 3.333, unpricedResponses: 4, unassignedSeatCost: 20 },
				shadow: { items: [{ status: "shadow" }, { status: "shadow" }, { status: "tracked" }] },
			})
		).toEqual({ billed: 10.01, savings: -2.5, untracked: 3.33, shadowTools: 2, unpricedResponses: 4, unassignedSeatCost: 20 });
	});

	it("tolerates a Costs report with no shadow section", () => {
		const cost = mapCost({ totals: { billed: 0, savings: 0, untrackedValue: 0, unpricedResponses: 0, unassignedSeatCost: 0 }, shadow: null });
		expect(cost.shadowTools).toBe(0);
	});

	it("splits enrolled computers by whether they checked in within a day", () => {
		expect(
			deviceHealth(
				[
					{ lastSeenAt: ago(60_000), revokedAt: null },
					{ lastSeenAt: ago(STALE_AFTER_MS + 1), revokedAt: null },
					{ lastSeenAt: null, revokedAt: null },
					{ lastSeenAt: ago(1000), revokedAt: ago(500) },
				],
				NOW
			)
		).toEqual({ enrolled: 3, reporting: 1, stale: 2 });
	});

	it("maps the Visibility summary, rounding hours and keeping the period before", () => {
		expect(
			mapVisibility(
				{ developers: "5", previous_developers: 4, machines: 3, previous_machines: 0, app_hours: 12.345, previous_app_hours: "bad" },
				[{ lastSeenAt: ago(2 * STALE_AFTER_MS), revokedAt: null }],
				NOW
			)
		).toEqual({ people: 5, previousPeople: 4, computers: 3, previousComputers: 0, aiHours: 12.3, previousAiHours: 0, staleComputers: 1, enrolledComputers: 1 });
	});

	it("leaves stale computers unknown without enrolment", () => {
		expect(mapVisibility({}, null).staleComputers).toBeNull();
		expect(mapVisibility({}, null).enrolledComputers).toBeNull();
	});

	// SHIELD: browser extensions and AI proxies are installs, not computers.
	it("counts only computers as enrolled and stale on the Computers figure", () => {
		const result = mapVisibility(
			{ machines: 1 },
			[
				{ lastSeenAt: ago(1000), revokedAt: null, kind: "machine" },
				{ lastSeenAt: ago(2 * STALE_AFTER_MS), revokedAt: null, kind: "machine" },
				{ lastSeenAt: ago(2 * STALE_AFTER_MS), revokedAt: null, kind: "browser" },
				{ lastSeenAt: ago(1000), revokedAt: null, kind: "proxy" },
				{ lastSeenAt: ago(1000), revokedAt: ago(10), kind: "machine" },
			],
			NOW
		);
		expect(result).toMatchObject({ computers: 1, enrolledComputers: 2, staleComputers: 1 });
	});

	it("maps the Compliance overview and keeps failed sign-ins out without the audit part", () => {
		const base = { guard: { level: "nonsense" }, dataProtection: { blocked: 1, redacted: 2, warned: 3 }, holds: { active: 0 } };
		expect(mapCompliance({ ...base, audit: null })).toEqual({
			guardLevel: "off",
			blocked: 1,
			redacted: 2,
			warned: 3,
			activeHolds: 0,
			failedSignIns: null,
			injectionAttempts: 0,
			policyViolations: 0,
		});
		expect(mapCompliance({ ...base, audit: { failedSignIns: 2 } }).failedSignIns).toBe(2);
		// SHIELD: prompt-injection detections are counted on the card.
		expect(mapCompliance({ ...base, audit: null, injection: { events: 7 } }).injectionAttempts).toBe(7);
		// SHIELD: and sequence-policy violations.
		expect(mapCompliance({ ...base, audit: null, policies: { violations: 4 } }).policyViolations).toBe(4);
	});

	it("maps gateway agents and their calls", () => {
		expect(mapAgents([{ revokedAt: null }, { revokedAt: ago(1) }], { total: "10", denied: 2 }, null)).toEqual({
			registered: 2,
			active: 1,
			gatewayCalls: 10,
			deniedCalls: 2,
			discovered: null,
		});
	});

	it("counts live, unexpired install keys only", () => {
		const fleet = mapFleet({
			devices: [],
			installKeys: [
				{ revokedAt: null, expiresAt: null },
				{ revokedAt: ago(1), expiresAt: null },
				{ revokedAt: null, expiresAt: ago(1) },
				{ revokedAt: null, expiresAt: new Date(NOW + 1000) },
			],
			connectors: 0,
			guardLevel: "warn",
			now: NOW,
		});
		expect(fleet.installKeys).toBe(2);
		expect(fleet.guardLevel).toBe("warn");
	});

	it("reads only the guard levels that exist", () => {
		expect(guardLevelOf("block")).toBe("block");
		expect(guardLevelOf("warn")).toBe("warn");
		expect(guardLevelOf(undefined)).toBe("off");
		expect(guardLevelOf("BLOCK")).toBe("off");
	});
});

describe("setup checklist", () => {
	it("lists what is missing, in order", () => {
		expect(setupChecklist({ enrolled: 0, connectors: 0, guardLevel: "off" })).toEqual([
			{ id: "collector", done: false, href: "/settings/collection" },
			{ id: "connector", done: false, href: "/connectors" },
			{ id: "guard", done: false, href: "/compliance/policies?tab=sensitive-data" },
		]);
	});

	it("does not ask a caller who cannot see connectors to set one up", () => {
		expect(setupChecklist({ enrolled: 1, connectors: null, guardLevel: "block" }).map((s) => s.id)).toEqual(["collector", "guard"]);
	});

	it("marks done steps", () => {
		expect(setupChecklist({ enrolled: 2, connectors: 1, guardLevel: "warn" }).every((s) => s.done)).toBe(true);
	});
});

describe("attention rules", () => {
	const keys = (items: { key: string }[]) => items.map((i) => i.key);

	it("flags cost problems", () => {
		const cost: CostSection = { billed: 1, savings: 0, untracked: 0, shadowTools: 2, unpricedResponses: 5, unassignedSeatCost: 30 };
		expect(keys(ATTENTION_RULES.cost(cost))).toEqual(["shadow_tools", "unassigned_seats", "unpriced_responses"]);
		expect(ATTENTION_RULES.cost({ ...cost, shadowTools: 0, unpricedResponses: 0, unassignedSeatCost: 0 })).toEqual([]);
	});

	it("flags compliance: blocked prompts, holds, failed sign-ins and a guard that is off", () => {
		const items = ATTENTION_RULES.compliance({ guardLevel: "off", blocked: 3, redacted: 0, warned: 0, activeHolds: 1, failedSignIns: 5, injectionAttempts: 0 });
		expect(items).toEqual([
			{ key: "prompts_blocked", count: 3, href: "/compliance/data-protection" },
			{ key: "legal_holds_active", count: 1, href: "/compliance/legal-holds" },
			{ key: "failed_sign_ins", count: 5, href: "/compliance/audit-log" },
			{ key: "guard_off", count: 0, href: "/compliance/policies?tab=sensitive-data" },
		]);
		expect(ATTENTION_RULES.compliance({ guardLevel: "block", blocked: 0, redacted: 9, warned: 9, activeHolds: 0, failedSignIns: null, injectionAttempts: 0 })).toEqual([]);
	});

	it("flags stale computers on Visibility only when they are known", () => {
		const base = { people: 1, previousPeople: 0, computers: 1, previousComputers: 0, aiHours: 1, previousAiHours: 0 };
		expect(keys(ATTENTION_RULES.visibility({ ...base, staleComputers: 2 }))).toEqual(["computers_stale"]);
		expect(ATTENTION_RULES.visibility({ ...base, staleComputers: null })).toEqual([]);
	});

	it("flags errors and failed evaluations on apps", () => {
		const apps: AppsSection = { traces: 10, errors: 2, applications: 1, evaluations: { executions: 5, failed: 4, previousFailed: 0 } };
		expect(ATTENTION_RULES.apps(apps)).toEqual([
			{ key: "telemetry_errors", count: 2, href: "/telemetry?tab=exceptions" },
			{ key: "evaluations_failed", count: 4, href: "/evaluations" },
		]);
		expect(ATTENTION_RULES.apps({ traces: null, errors: null, applications: null, evaluations: null })).toEqual([]);
	});

	it("flags denied gateway calls", () => {
		expect(keys(ATTENTION_RULES.agents({ registered: 1, active: 1, gatewayCalls: 3, deniedCalls: 1, discovered: 0 }))).toEqual(["gateway_denied"]);
	});

	it("flags a fleet with no collector, stale collectors, or no connectors", () => {
		const fleet = mapFleet({ devices: [], installKeys: [], connectors: 0, guardLevel: "block", now: NOW });
		expect(keys(ATTENTION_RULES.fleet(fleet))).toEqual(["no_collectors", "no_connectors"]);
		const stale = mapFleet({ devices: [{ lastSeenAt: ago(2 * STALE_AFTER_MS), revokedAt: null }], installKeys: [], connectors: null, guardLevel: "block", now: NOW });
		expect(ATTENTION_RULES.fleet(stale)).toEqual([{ key: "computers_stale", count: 1, href: "/visibility/computers" }]);
	});
});

describe("empty rules", () => {
	it("calls a card empty only when it has nothing at all", () => {
		const build: BuildSection = { prompts: 0, secrets: null, contexts: 0, documents: null, memoryConnectors: 0 };
		expect(EMPTY_RULES.build(build)).toBe(true);
		expect(EMPTY_RULES.build({ ...build, contexts: 1 })).toBe(false);
		expect(EMPTY_RULES.agents({ registered: 0, active: 0, gatewayCalls: 0, deniedCalls: 0, discovered: null })).toBe(true);
		expect(EMPTY_RULES.agents({ registered: 0, active: 0, gatewayCalls: 0, deniedCalls: 0, discovered: 2 })).toBe(false);
		expect(EMPTY_RULES.compliance({ guardLevel: "off", blocked: 0, redacted: 0, warned: 0, activeHolds: 0, failedSignIns: null, injectionAttempts: 0 })).toBe(false);
	});

	it("attaches attention and emptiness to a card", () => {
		const card = withMeta("cost", { billed: 0, savings: 0, untracked: 0, shadowTools: 0, unpricedResponses: 0, unassignedSeatCost: 0 });
		expect(card.empty).toBe(true);
		expect(card.attention).toEqual([]);
	});
});

describe("percentChange", () => {
	it("compares with the period before", () => {
		expect(percentChange(12, 10)).toBe(20);
		expect(percentChange(5, 10)).toBe(-50);
		expect(percentChange(5, 0)).toBeNull();
	});
});

describe("parseOverviewQuery", () => {
	const parse = (q: string) => parseOverviewQuery(new URLSearchParams(q));

	it("reads ISO dates and epoch milliseconds", () => {
		const [err, query] = parse("start=2026-09-01T00:00:00Z&end=1790000000000");
		expect(err).toBeNull();
		expect(query!.timeLimit.start).toBe("2026-09-01T00:00:00.000Z");
		expect(query!.timeLimit.end).toBe(new Date(1790000000000).toISOString());
	});

	it("leaves an absent window to the default", () => {
		expect(parse("")).toEqual([null, { timeLimit: {} }]);
	});

	it("refuses a date it cannot read, or one far too long to be a date", () => {
		expect(parse("start=nope")[0]).toMatch(/start/);
		expect(parse(`end=${"9".repeat(80)}`)[0]).toMatch(/end/);
	});

	it("reads and de-duplicates sections", () => {
		expect(parse("sections=cost, fleet,cost")[1]!.sections).toEqual(["cost", "fleet"]);
	});

	it("refuses an unknown section", () => {
		expect(parse("sections=cost,secrets")[0]).toMatch(/sections/);
	});

	it("passes the timezone on for the server to check", () => {
		expect(parse("timezone=Europe/London")[1]!.timezone).toBe("Europe/London");
	});
});
