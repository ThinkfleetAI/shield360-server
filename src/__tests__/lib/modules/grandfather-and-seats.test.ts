/**
 * @jest-environment node
 */

// SHIELD: product modules — the pure halves of two decisions: when a free
// organisation's grandfathered grants end (its next renewal after the rule
// took effect; never for a paying one), and per-module seat warnings (warn,
// never refuse).

const mockDevices: { username: string; hostname: string; kind: string }[] = [];
const mockFindMany = jest.fn(async () => mockDevices);
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { collectorDevice: { findMany: (...a: unknown[]) => mockFindMany(...(a as [])) } } }));

import { GRANDFATHER_RULE_FROM, addMonths, grandfatherRuleFrom, grandfatheredEnd, nextAnniversary } from "@/lib/modules/grandfather";
import { countSeatUsage, resetSeatUsageCache, seatWarnings, seatWarningsFor } from "@/lib/modules/seats";
import type { ModuleGrantView } from "@/lib/modules/entitlements";

const at = (iso: string) => new Date(iso);

describe("grandfathered grants end at the next renewal, for free organizations only", () => {
	const rule = at("2026-10-14T00:00:00.000Z");

	it("never ends for a paying organization", () => {
		expect(grandfatheredEnd({ effectivePlan: "team", currentPeriodEnd: at("2026-10-20T00:00:00Z"), createdAt: null }, rule)).toBeNull();
		expect(grandfatheredEnd({ effectivePlan: "enterprise", currentPeriodEnd: null, createdAt: null }, rule)).toBeNull();
	});

	it("ends on a free organization's first monthly anniversary after the rule", () => {
		// Signed up on the 3rd: renews 3 November.
		expect(grandfatheredEnd({ effectivePlan: "personal", currentPeriodEnd: null, createdAt: at("2025-06-03T09:30:00Z") }, rule)?.toISOString()).toBe(
			"2026-11-03T09:30:00.000Z"
		);
		// Signed up on the 20th: renews 20 October, within the month.
		expect(grandfatheredEnd({ effectivePlan: "personal", currentPeriodEnd: null, createdAt: at("2026-01-20T00:00:00Z") }, rule)?.toISOString()).toBe(
			"2026-10-20T00:00:00.000Z"
		);
	});

	it("prefers the billing period's end, which is the renewal date", () => {
		expect(grandfatheredEnd({ effectivePlan: "personal", currentPeriodEnd: at("2026-12-07T00:00:00Z"), createdAt: at("2025-01-01T00:00:00Z") }, rule)?.toISOString()).toBe(
			"2026-11-07T00:00:00.000Z"
		);
	});

	it("is a full month after the rule when nothing anchors it", () => {
		expect(grandfatheredEnd({ effectivePlan: "personal", currentPeriodEnd: null, createdAt: null }, rule)?.toISOString()).toBe("2026-11-14T00:00:00.000Z");
	});

	it("is always after the rule took effect: nothing changes on deploy", () => {
		for (let d = 1; d <= 31; d += 1) {
			const createdAt = at(`2025-01-${String(d).padStart(2, "0")}T00:00:00Z`);
			const end = grandfatheredEnd({ effectivePlan: "personal", currentPeriodEnd: null, createdAt }, rule)!;
			expect(end.getTime()).toBeGreaterThan(rule.getTime());
			expect(end.getTime() - rule.getTime()).toBeLessThanOrEqual(31 * 86_400_000);
		}
	});

	it("handles short months and configuration", () => {
		expect(addMonths(at("2026-01-31T00:00:00Z"), 1).toISOString()).toBe("2026-02-28T00:00:00.000Z");
		expect(nextAnniversary(at("2026-01-31T00:00:00Z"), at("2026-02-28T00:00:00Z")).toISOString()).toBe("2026-03-31T00:00:00.000Z");
		expect(grandfatherRuleFrom({}).toISOString()).toBe(GRANDFATHER_RULE_FROM);
		expect(grandfatherRuleFrom({ SHIELD360_GRANDFATHER_RULE_FROM: "2026-12-01" }).toISOString()).toBe("2026-12-01T00:00:00.000Z");
		expect(grandfatherRuleFrom({ SHIELD360_GRANDFATHER_RULE_FROM: "later" }).toISOString()).toBe(GRANDFATHER_RULE_FROM);
	});
});

describe("per-module seats warn, never refuse", () => {
	const grant = (module: string, source: string, seats: number | null): ModuleGrantView =>
		({ module, source, seats, startsAt: null, endsAt: null }) as ModuleGrantView;

	beforeEach(() => {
		mockDevices.length = 0;
		mockFindMany.mockClear();
		resetSeatUsageCache();
	});

	it("counts developers on collectors and monitored employees on collectors and browsers, once each", () => {
		const rows = [
			{ username: "Ana", hostname: "mac-1", kind: "machine" },
			{ username: "ana", hostname: "mac-2", kind: "machine" },
			{ username: "bo", hostname: "", kind: "browser" },
			{ username: "", hostname: "build-box", kind: "machine" },
			{ username: "proxy", hostname: "edge", kind: "proxy" },
		];
		expect(countSeatUsage(rows, ["developer", "finance", "security", "compliance"] as const)).toEqual({ developer: 2, finance: 3, security: 3 });
	});

	it("warns for a module over its seats, only", () => {
		const grants = [grant("finance", "subscription", 250), grant("security", "subscription", 100), grant("developer", "subscription", null)];
		expect(seatWarnings(grants, { finance: 251, security: 100, developer: 9 })).toEqual([{ module: "finance", seats: 250, used: 251 }]);
	});

	it("never warns where a grant is unlimited: grandfathered, manual or license without seats", () => {
		expect(seatWarnings([grant("finance", "subscription", 10), grant("finance", "grandfathered", null)], { finance: 50 })).toEqual([]);
		expect(seatWarnings([grant("security", "licence", null)], { security: 5000 })).toEqual([]);
	});

	it("takes the largest seat count any grant names", () => {
		expect(seatWarnings([grant("security", "subscription", 10), grant("security", "manual", 40)], { security: 30 })).toEqual([]);
	});

	it("reads the organization's live devices once, and an unreadable count warns about nothing", async () => {
		mockDevices.push({ username: "a", hostname: "h1", kind: "machine" }, { username: "b", hostname: "h2", kind: "browser" });
		const grants = [grant("security", "subscription", 1)];
		expect(await seatWarningsFor("org-1", grants)).toEqual([{ module: "security", seats: 1, used: 2 }]);
		expect(await seatWarningsFor("org-1", grants)).toHaveLength(1);
		expect(mockFindMany).toHaveBeenCalledTimes(1);
		expect(mockFindMany.mock.calls[0]).toEqual([
			expect.objectContaining({ where: expect.objectContaining({ revokedAt: null, databaseConfig: { project: { organisationId: "org-1" } } }) }),
		]);
		resetSeatUsageCache();
		mockFindMany.mockRejectedValueOnce(new Error("postgres down"));
		expect(await seatWarningsFor("org-1", grants)).toEqual([]);
		expect(await seatWarningsFor("org-2", [grant("finance", "grandfathered", null)])).toEqual([]);
	});
});
