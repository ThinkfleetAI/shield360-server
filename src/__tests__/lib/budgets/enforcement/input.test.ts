/**
 * @jest-environment node
 *
 * SHIELD: budget enforcement input — strict for requests, lenient for what is
 * stored (a bad stored rule is dropped, never enforced), and fail-closed only
 * with a block rule.
 */
import { parseEnforcement, storedEnforcement } from "@/lib/budgets/enforcement/input";
import { DEFAULT_ENFORCEMENT } from "@/lib/budgets/enforcement/shared";

describe("parseEnforcement", () => {
	it("sorts rules, keeps fields left out, and resets with null", () => {
		const parsed = parseEnforcement({ rules: [{ atPercent: 100, action: "block" }, { atPercent: 80, action: "warn" }], failClosed: true });
		expect(parsed).toEqual({ rules: [{ atPercent: 80, action: "warn" }, { atPercent: 100, action: "block" }], gracePercent: 0, overridable: true, failClosed: true });
		expect(parseEnforcement({ gracePercent: 10 }, parsed!)).toEqual({ ...parsed, gracePercent: 10 });
		expect(parseEnforcement(null, parsed!)).toEqual(DEFAULT_ENFORCEMENT);
	});

	it("refuses duplicates, bad rates, too many rules and wrong types", () => {
		expect(parseEnforcement({ rules: [{ atPercent: 80, action: "warn" }, { atPercent: 80, action: "warn" }] })).toBeNull();
		expect(parseEnforcement({ rules: [{ atPercent: 80, action: "throttle", requestsPerMinute: 0 }] })).toBeNull();
		expect(parseEnforcement({ rules: Array.from({ length: 7 }, (_, i) => ({ atPercent: i + 1, action: "warn" })) })).toBeNull();
		expect(parseEnforcement({ overridable: "yes" })).toBeNull();
		expect(parseEnforcement([])).toBeNull();
	});

	it("fails closed only where a rule blocks", () => {
		expect(parseEnforcement({ rules: [{ atPercent: 80, action: "warn" }], failClosed: true })!.failClosed).toBe(false);
	});
});

describe("storedEnforcement", () => {
	it("drops what is malformed rather than enforcing it", () => {
		expect(storedEnforcement(null)).toEqual(DEFAULT_ENFORCEMENT);
		expect(storedEnforcement({ rules: [{ atPercent: 90, action: "block" }, { atPercent: "x", action: "block" }, { atPercent: 50, action: "nuke" }], gracePercent: 500 })).toEqual({
			rules: [{ atPercent: 90, action: "block" }],
			gracePercent: 0,
			overridable: true,
			failClosed: false,
		});
	});
});
