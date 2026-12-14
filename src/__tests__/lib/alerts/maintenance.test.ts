/**
 * @jest-environment node
 *
 * SHIELD: maintenance-window recurrence — one-off windows, weekly windows in a
 * time zone, windows that run past midnight, daylight-saving changes, what a
 * window covers, and how a window is validated.
 */
import {
	activeUntil,
	holdingWindow,
	isWindowActive,
	localParts,
	nextStart,
	parseWindowInput,
	windowCovers,
	zonedTime,
	type MaintenanceWindowLike,
} from "@/lib/alerts/maintenance";

const SUN = 0;
const MON = 1;
const FRI = 5;
const SAT = 6;

function weekly(over: Partial<MaintenanceWindowLike> = {}): MaintenanceWindowLike {
	return {
		id: "mw_1",
		enabled: true,
		schedule: "weekly",
		startsAt: null,
		endsAt: null,
		weekdays: [MON],
		startTime: "09:00",
		endTime: "17:00",
		timeZone: "Europe/London",
		scope: "project",
		ruleIds: [],
		kinds: [],
		notifyCritical: false,
		...over,
	};
}

function once(startsAt: string, endsAt: string, over: Partial<MaintenanceWindowLike> = {}): MaintenanceWindowLike {
	return weekly({ schedule: "once", startsAt: new Date(startsAt), endsAt: new Date(endsAt), weekdays: [], startTime: null, endTime: null, ...over });
}

const t = (iso: string) => new Date(iso);

describe("one-off windows", () => {
	const w = once("2026-10-16T22:00:00Z", "2026-10-17T02:00:00Z");

	it("is on from its start up to (not including) its end", () => {
		expect(isWindowActive(w, t("2026-10-16T21:59:59Z"))).toBe(false);
		expect(isWindowActive(w, t("2026-10-16T22:00:00Z"))).toBe(true);
		expect(activeUntil(w, t("2026-10-17T01:00:00Z"))).toEqual(t("2026-10-17T02:00:00Z"));
		expect(isWindowActive(w, t("2026-10-17T02:00:00Z"))).toBe(false);
	});

	it("is never on when turned off or malformed", () => {
		expect(isWindowActive({ ...w, enabled: false }, t("2026-10-16T23:00:00Z"))).toBe(false);
		expect(isWindowActive({ ...w, endsAt: null }, t("2026-10-16T23:00:00Z"))).toBe(false);
		expect(isWindowActive({ ...w, schedule: "daily" }, t("2026-10-16T23:00:00Z"))).toBe(false);
	});

	it("knows when it next starts, and that an ended one never will", () => {
		expect(nextStart(w, t("2026-10-16T12:00:00Z"))).toEqual(t("2026-10-16T22:00:00Z"));
		expect(nextStart(w, t("2026-10-16T23:00:00Z"))).toBeNull();
	});
});

describe("weekly windows", () => {
	it("is on during the hours on the chosen days, in its own time zone", () => {
		// Monday 12 October 2026; London is on BST (UTC+1).
		const w = weekly();
		expect(isWindowActive(w, t("2026-10-12T07:59:00Z"))).toBe(false); // 08:59 BST
		expect(isWindowActive(w, t("2026-10-12T08:00:00Z"))).toBe(true); // 09:00 BST
		expect(activeUntil(w, t("2026-10-12T12:00:00Z"))).toEqual(t("2026-10-12T16:00:00Z")); // 17:00 BST
		expect(isWindowActive(w, t("2026-10-12T16:00:00Z"))).toBe(false);
		// Tuesday, same hours: not a chosen day.
		expect(isWindowActive(w, t("2026-10-13T12:00:00Z"))).toBe(false);
	});

	it("reads the same instant in each window's own zone", () => {
		const instant = t("2026-10-12T14:00:00Z"); // 10:00 in New York, 23:00 in Tokyo
		expect(isWindowActive(weekly({ timeZone: "America/New_York" }), instant)).toBe(true);
		expect(isWindowActive(weekly({ timeZone: "Asia/Tokyo" }), instant)).toBe(false);
	});

	it("runs past midnight into the next day when the end is before the start", () => {
		const w = weekly({ weekdays: [FRI], startTime: "22:00", endTime: "06:00" });
		expect(isWindowActive(w, t("2026-10-16T20:59:00Z"))).toBe(false); // Fri 21:59 BST
		expect(isWindowActive(w, t("2026-10-16T21:00:00Z"))).toBe(true); // Fri 22:00 BST
		expect(activeUntil(w, t("2026-10-16T22:00:00Z"))).toEqual(t("2026-10-17T05:00:00Z")); // Sat 06:00 BST
		expect(isWindowActive(w, t("2026-10-17T04:59:00Z"))).toBe(true); // Sat 05:59 BST
		expect(isWindowActive(w, t("2026-10-17T05:00:00Z"))).toBe(false); // Sat 06:00 BST
		// Saturday night is not covered (Saturday is not a chosen day), nor Thursday's.
		expect(isWindowActive(w, t("2026-10-17T22:00:00Z"))).toBe(false);
		expect(isWindowActive(w, t("2026-10-15T22:00:00Z"))).toBe(false);
	});

	it("covers 22:00 to midnight when it ends at 00:00", () => {
		const w = weekly({ weekdays: [FRI], startTime: "22:00", endTime: "00:00" });
		expect(isWindowActive(w, t("2026-10-16T22:30:00Z"))).toBe(true); // Fri 23:30 BST
		expect(activeUntil(w, t("2026-10-16T22:30:00Z"))).toEqual(t("2026-10-16T23:00:00Z")); // Sat 00:00 BST
		expect(isWindowActive(w, t("2026-10-16T23:00:00Z"))).toBe(false);
	});

	it("finds its next start, skipping days it is not on", () => {
		const w = weekly({ weekdays: [SAT, SUN], startTime: "02:00", endTime: "04:00", timeZone: "UTC" });
		expect(nextStart(w, t("2026-10-12T00:00:00Z"))).toEqual(t("2026-10-17T02:00:00Z"));
		expect(nextStart(w, t("2026-10-17T02:00:00Z"))).toEqual(t("2026-10-18T02:00:00Z"));
		expect(nextStart({ ...w, weekdays: [] }, t("2026-10-12T00:00:00Z"))).toBeNull();
	});
});

describe("daylight saving", () => {
	it("covers no time on the night the clocks skip the window's hour", () => {
		// London, Sunday 29 March 2026: 01:00 GMT becomes 02:00 BST.
		const w = weekly({ weekdays: [SUN], startTime: "01:00", endTime: "02:00" });
		expect(isWindowActive(w, t("2026-03-29T00:59:00Z"))).toBe(false); // 00:59 GMT
		expect(isWindowActive(w, t("2026-03-29T01:00:00Z"))).toBe(false); // 02:00 BST
		expect(isWindowActive(w, t("2026-03-29T01:30:00Z"))).toBe(false);
	});

	it("covers the repeated hour twice on the night the clocks go back", () => {
		// London, Sunday 25 October 2026: 02:00 BST becomes 01:00 GMT.
		const w = weekly({ weekdays: [SUN], startTime: "01:00", endTime: "02:00" });
		expect(isWindowActive(w, t("2026-10-25T00:30:00Z"))).toBe(true); // 01:30 BST
		expect(isWindowActive(w, t("2026-10-25T01:30:00Z"))).toBe(true); // 01:30 GMT
		expect(isWindowActive(w, t("2026-10-25T02:00:00Z"))).toBe(false); // 02:00 GMT
	});

	it("ends an overnight window at the wall-clock end across the change", () => {
		// Saturday 22:00 BST to Sunday 06:00 GMT is nine hours, not eight.
		const w = weekly({ weekdays: [SAT], startTime: "22:00", endTime: "06:00" });
		expect(activeUntil(w, t("2026-10-24T21:00:00Z"))).toEqual(t("2026-10-25T06:00:00Z"));
		expect(isWindowActive(w, t("2026-10-25T05:59:00Z"))).toBe(true);
		expect(isWindowActive(w, t("2026-10-25T06:00:00Z"))).toBe(false);
	});

	it("turns wall-clock times into instants, landing after a skipped time and on the first of a repeated one", () => {
		expect(zonedTime(2026, 3, 29, 90, "Europe/London")).toEqual(t("2026-03-29T01:30:00Z")); // 01:30 does not exist: 02:30 BST
		expect(zonedTime(2026, 10, 25, 90, "Europe/London")).toEqual(t("2026-10-25T00:30:00Z")); // first 01:30 (BST)
		expect(zonedTime(2026, 3, 8, 150, "America/New_York")).toEqual(t("2026-03-08T07:30:00Z")); // 02:30 skipped: 03:30 EDT
		expect(zonedTime(2026, 7, 1, 0, "Asia/Kolkata")).toEqual(t("2026-06-30T18:30:00Z"));
		expect(localParts(t("2026-06-30T18:30:00Z"), "Asia/Kolkata")).toMatchObject({ year: 2026, month: 7, day: 1, minutes: 0, weekday: 3 });
	});
});

describe("what a window covers", () => {
	it("covers the project, named rules, or named kinds", () => {
		expect(windowCovers({ scope: "project", ruleIds: [], kinds: [] }, { ruleId: null, kind: "budget.exceeded" })).toBe(true);
		const rules = { scope: "rules", ruleIds: ["rule_1"], kinds: [] };
		expect(windowCovers(rules, { ruleId: "rule_1", kind: "spend.threshold" })).toBe(true);
		expect(windowCovers(rules, { ruleId: "rule_2", kind: "spend.threshold" })).toBe(false);
		expect(windowCovers(rules, { ruleId: null, kind: "spend.threshold" })).toBe(false);
		const kinds = { scope: "kinds", ruleIds: [], kinds: ["collector.silent"] };
		expect(windowCovers(kinds, { ruleId: "rule_1", kind: "collector.silent" })).toBe(true);
		expect(windowCovers(kinds, { ruleId: "rule_1", kind: "spend.threshold" })).toBe(false);
		expect(windowCovers({ scope: "everything", ruleIds: [], kinds: [] }, { ruleId: null, kind: "x" })).toBe(false);
	});

	it("lets critical alerts through only when the window says so", () => {
		const at = t("2026-10-16T23:00:00Z");
		const w = once("2026-10-16T22:00:00Z", "2026-10-17T02:00:00Z");
		expect(holdingWindow([w], { ruleId: null, kind: "x", severity: "critical" }, at)).toBe(w);
		const through = { ...w, notifyCritical: true };
		expect(holdingWindow([through], { ruleId: null, kind: "x", severity: "critical" }, at)).toBeNull();
		expect(holdingWindow([through], { ruleId: null, kind: "x", severity: "warning" }, at)).toBe(through);
		expect(holdingWindow([w], { ruleId: null, kind: "x", severity: "warning" }, t("2026-10-17T03:00:00Z"))).toBeNull();
	});
});

describe("validation", () => {
	const NOW = t("2026-10-16T12:00:00Z");
	const good = { name: "Upgrade", reason: "Database upgrade CHG-1", schedule: "once", startsAt: "2026-10-16T22:00:00Z", endsAt: "2026-10-17T02:00:00Z" };

	it("accepts a one-off window and a weekly one", () => {
		const [err, input] = parseWindowInput(good, undefined, NOW);
		expect(err).toBeNull();
		expect(input).toMatchObject({ name: "Upgrade", scope: "project", notifyCritical: false, enabled: true, startsAt: t("2026-10-16T22:00:00Z") });
		const [werr, w] = parseWindowInput(
			{ name: "Nightly", reason: "Batch", schedule: "weekly", weekdays: [5, 1, 1], startTime: "22:00", endTime: "06:00", timeZone: "Europe/London" },
			undefined,
			NOW
		);
		expect(werr).toBeNull();
		expect(w).toMatchObject({ weekdays: [1, 5], startsAt: null, endsAt: null });
	});

	it.each([
		["no reason", { ...good, reason: " " }],
		["an end before the start", { ...good, endsAt: "2026-10-16T21:00:00Z" }],
		["one that has ended", { ...good, startsAt: "2026-10-15T00:00:00Z", endsAt: "2026-10-16T00:00:00Z" }],
		["one over 90 days", { ...good, endsAt: "2027-02-01T00:00:00Z" }],
		["a bad date", { ...good, startsAt: "yesterday" }],
		["an unknown schedule", { ...good, schedule: "daily" }],
		["no weekdays", { name: "N", reason: "R", schedule: "weekly", weekdays: [], startTime: "22:00", endTime: "06:00" }],
		["a weekday out of range", { name: "N", reason: "R", schedule: "weekly", weekdays: [7], startTime: "22:00", endTime: "06:00" }],
		["equal times", { name: "N", reason: "R", schedule: "weekly", weekdays: [1], startTime: "22:00", endTime: "22:00" }],
		["a bad time zone", { name: "N", reason: "R", schedule: "weekly", weekdays: [1], startTime: "22:00", endTime: "06:00", timeZone: "Mars/Olympus" }],
		["rules scope without rules", { ...good, scope: "rules", ruleIds: [] }],
		["a malformed rule id", { ...good, scope: "rules", ruleIds: ["../x"] }],
		["kinds scope with a bad kind", { ...good, scope: "kinds", kinds: ["Not A Kind"] }],
		["a non-boolean critical switch", { ...good, notifyCritical: "yes" }],
		["an array", [good]],
	])("refuses %s", (_name, body) => {
		const [err, input] = parseWindowInput(body, undefined, NOW);
		expect(err).toBeTruthy();
		expect(input).toBeNull();
	});

	it("keeps what an update leaves out, and lets a window that has ended be renamed", () => {
		const [, existing] = parseWindowInput(good, undefined, NOW);
		const later = t("2026-10-18T00:00:00Z");
		const [err, updated] = parseWindowInput({ name: "Renamed" }, existing!, later);
		expect(err).toBeNull();
		expect(updated).toMatchObject({ name: "Renamed", reason: "Database upgrade CHG-1", endsAt: t("2026-10-17T02:00:00Z") });
		// Moving its end is a new commitment, so it must be in the future.
		expect(parseWindowInput({ endsAt: "2026-10-17T03:00:00Z" }, existing!, later)[0]).toBeTruthy();
	});
});
