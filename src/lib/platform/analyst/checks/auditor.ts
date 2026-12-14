import getMessage from "@/constants/messages";
import { normalizeVendor } from "@/lib/platform/collector/ai-catalog";
import { priceMatters } from "@/lib/platform/collector/cost";
import { SUBSCRIPTION_CATALOG } from "@/lib/platform/collector/subscription-catalog";
import type { Pseudonymiser } from "../privacy";
import {
	activeDevices,
	activeTimeByDay,
	clockSkewByCollector,
	collectorFeeds,
	enrolmentsByMachine,
	heldSubscriptions,
	vendorApiBills,
	vendorOfBillSource,
	vendorOfSeatProduct,
	vendorSeats,
	type ClockSkew,
	type CollectorFeed,
	type DailyTime,
	type DailyTotal,
	type EnrolledDevice,
	type EnrolmentGroup,
	type HeldSubscription,
	type VendorSeat,
} from "./data";
import { hours, money, moneyBucket, type CheckDefinition, type CheckHit } from "./types";
import { memoAiAppTime, memoPricedUsage, memoSiteTime, tokenTotal, vendorOfActivity, type PricedUsage } from "./usage";

// The plausibility auditor: checks over the platform's own numbers that flag
// figures that cannot be right. Each one says what it saw, why it cannot be
// right, and what to do. None needs a model: the AI analyst, when it is on,
// only adds an explanation.

const m = () => getMessage();

const lower = (s: string) => s.trim().toLowerCase();

/** People and machines as the text names them. */
const person = (p: Pseudonymiser, name: string) => (name ? p.alias("person", name) : m().ANALYST_CHECK_UNKNOWN_PERSON);
const machine = (p: Pseudonymiser, name: string) => (name ? p.alias("machine", name) : m().ANALYST_CHECK_UNKNOWN_MACHINE);

const list = (items: string[], max = 8) =>
	items.length > max ? `${items.slice(0, max).join(", ")} ${m().ANALYST_CHECK_AND_MORE(items.length - max)}` : items.join(", ");

const bullet = (lines: string[]) => lines.map((l) => `- ${l}`).join("\n");

// ---------------------------------------------------------- identical time

/** Below this, two services matching to the minute is coincidence, not a finding. */
export const IDENTICAL_MIN_MINUTES = 15;
/**
 * How far apart two services' daily times may be and still count as the same:
 * the collector's buckets and rounding can split one connection's time by a
 * few seconds (Gemini 1,050s and AI Studio 1,025s on one day in QA).
 */
export const IDENTICAL_TOLERANCE_SECONDS = 60;

type TimeData = { site: DailyTime[]; apps: DailyTime[] };

/**
 * Services whose times are within the tolerance of each other, as groups:
 * sorted by time, each group starts at the shortest time not yet grouped and
 * takes every later one within the tolerance of it. One pass after the sort,
 * so a day with many services is never compared pair by pair, and a service
 * is never grouped with itself (each name appears once).
 */
export function closeTimes(items: [string, number][], tolerance = IDENTICAL_TOLERANCE_SECONDS): { names: string[]; seconds: number }[] {
	const sorted = items.filter(([, seconds]) => seconds >= IDENTICAL_MIN_MINUTES * 60).sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
	const groups: { names: string[]; seconds: number }[] = [];
	let i = 0;
	while (i < sorted.length) {
		let j = i + 1;
		while (j < sorted.length && sorted[j][1] - sorted[i][1] <= tolerance) j += 1;
		if (j - i >= 2) groups.push({ names: sorted.slice(i, j).map(([name]) => name), seconds: sorted[i][1] });
		i = j;
	}
	return groups;
}

export const identicalDurations: CheckDefinition<TimeData> = {
	id: "identical_durations",
	kind: "auditor",
	severity: "warning",
	windowDays: 7,
	links: () => [{ label: m().ANALYST_CHECK_LINK_WEBSITES, href: "/visibility?tab=websites" }],
	load: async (ctx, window) => ({ site: await memoSiteTime(ctx, window, 7), apps: await memoAiAppTime(ctx, window, 7) }),
	evaluate: ({ site, apps }) => {
		// Per person, machine and day: the AI services and apps, and their time.
		const days = new Map<string, { userName: string; hostName: string; day: string; items: Map<string, number> }>();
		for (const row of [...site, ...apps]) {
			const key = `${lower(row.userName)}\u0000${lower(row.hostName)}\u0000${row.day}`;
			const entry = days.get(key) ?? { userName: row.userName, hostName: row.hostName, day: row.day, items: new Map<string, number>() };
			entry.items.set(row.name, (entry.items.get(row.name) ?? 0) + row.seconds);
			days.set(key, entry);
		}
		// Services within a minute of each other on a day, gathered per person, machine and set of services.
		const hits = new Map<string, { userName: string; hostName: string; names: string[]; days: { day: string; minutes: number }[] }>();
		for (const entry of Array.from(days.values())) {
			for (const group of closeTimes(Array.from(entry.items.entries()))) {
				const sorted = Array.from(new Set(group.names)).sort();
				if (sorted.length < 2) continue;
				const minutes = Math.round(group.seconds / 60);
				const key = `${lower(entry.userName)}|${lower(entry.hostName)}|${sorted.join(",")}`;
				const hit = hits.get(key) ?? { userName: entry.userName, hostName: entry.hostName, names: sorted, days: [] };
				hit.days.push({ day: entry.day, minutes });
				hits.set(key, hit);
			}
		}
		return Array.from(hits.entries()).map(([key, hit]): CheckHit => {
			const sortedDays = hit.days.sort((a, b) => b.day.localeCompare(a.day));
			return {
				subjectKey: key,
				confidence: sortedDays.length >= 2 ? "high" : "medium",
				render: (p) => {
					const who = person(p, hit.userName);
					const where = machine(p, hit.hostName);
					return {
						title: m().ANALYST_AUDIT_IDENTICAL_TITLE(hit.names.join(" + "), who, where),
						summary: m().ANALYST_AUDIT_IDENTICAL_SUMMARY({
							names: hit.names.join(", "),
							person: who,
							machine: where,
							days: bullet(sortedDays.map((d) => m().ANALYST_AUDIT_IDENTICAL_DAY(d.day, d.minutes))),
						}),
					};
				},
				counts: [
					{ label: m().ANALYST_CHECK_COUNT_DAYS, value: sortedDays.length },
					{ label: m().ANALYST_CHECK_COUNT_MINUTES, value: sortedDays[0].minutes },
				],
				fingerprint: `${hit.names.join(",")}|${Math.min(sortedDays.length, 3)}`,
			};
		});
	},
};

// ------------------------------------------------- time without a seat or key

/** Less than this in the window is too little to be worth a finding. */
export const SEATLESS_MIN_HOURS = 1;
/** Vendors whose addresses are shared with their other services: a match says "talked to Google", not "used Gemini". */
export const SHARED_ADDRESS_VENDORS = new Set(["google"]);

const SEAT_PRICED_VENDORS = new Set(SUBSCRIPTION_CATALOG.filter((v) => v.plans.some((p) => p.seatCostMonthly !== null)).map((v) => v.key));
const vendorName = (vendor: string) => SUBSCRIPTION_CATALOG.find((v) => v.key === vendor)?.name ?? vendor;

type SeatlessData = { site: DailyTime[]; apps: DailyTime[]; usage: PricedUsage[]; subscriptions: HeldSubscription[]; seats: VendorSeat[] };

export const usageWithoutSeat: CheckDefinition<SeatlessData> = {
	id: "usage_without_seat",
	kind: "auditor",
	severity: "warning",
	windowDays: 30,
	links: () => [
		{ label: m().ANALYST_CHECK_LINK_WEBSITES, href: "/visibility?tab=websites" },
		{ label: m().ANALYST_CHECK_LINK_SUBSCRIPTIONS, href: "/costs?tab=subscriptions" },
	],
	load: async (ctx, window) => {
		const [site, apps, usage, subscriptions, seats] = await Promise.all([
			memoSiteTime(ctx, window, 30),
			memoAiAppTime(ctx, window, 30),
			memoPricedUsage(ctx),
			ctx.memo("held-subscriptions", () => heldSubscriptions(ctx.databaseConfigId)),
			ctx.memo("vendor-seats", () => vendorSeats(ctx.databaseConfigId)),
		]);
		return { site, apps, usage, subscriptions, seats };
	},
	evaluate: ({ site, apps, usage, subscriptions, seats }) => {
		const seatHolders = new Set<string>();
		const vendorsHeld = new Map<string, number>();
		for (const sub of subscriptions) {
			const vendor = normalizeVendor(sub.vendor);
			vendorsHeld.set(vendor, (vendorsHeld.get(vendor) ?? 0) + sub.seats.length);
			for (const seat of sub.seats) seatHolders.add(`${vendor}|${lower(seat.userName)}`);
		}
		for (const seat of seats) seatHolders.add(`${vendorOfSeatProduct(seat.product)}|${lower(seat.user)}`);
		const usedTools = new Set(usage.filter((u) => u.responses > 0).map((u) => `${u.vendor}|${lower(u.userName)}`));

		// Time per vendor and person, from websites and apps.
		const time = new Map<string, Map<string, { userName: string; seconds: number }>>();
		const add = (row: DailyTime, source: "site" | "app") => {
			if (!row.userName) return;
			const vendor = vendorOfActivity(source, row.name);
			if (!SEAT_PRICED_VENDORS.has(vendor)) return;
			const people = time.get(vendor) ?? new Map<string, { userName: string; seconds: number }>();
			const entry = people.get(lower(row.userName)) ?? { userName: row.userName, seconds: 0 };
			entry.seconds += row.seconds;
			people.set(lower(row.userName), entry);
			time.set(vendor, people);
		};
		for (const row of site) add(row, "site");
		for (const row of apps) add(row, "app");

		const hits: CheckHit[] = [];
		for (const [vendor, people] of Array.from(time.entries())) {
			const seatless = Array.from(people.entries())
				.filter(([key, entry]) => entry.seconds >= SEATLESS_MIN_HOURS * 3600 && !seatHolders.has(`${vendor}|${key}`) && !usedTools.has(`${vendor}|${key}`))
				.map(([, entry]) => entry)
				.sort((a, b) => b.seconds - a.seconds);
			if (!seatless.length) continue;
			const misattribution = SHARED_ADDRESS_VENDORS.has(vendor);
			const totalSeconds = seatless.reduce((sum, e) => sum + e.seconds, 0);
			const held = vendorsHeld.get(vendor) ?? 0;
			hits.push({
				subjectKey: vendor,
				severity: misattribution ? "info" : "warning",
				confidence: misattribution ? "low" : "medium",
				render: (p) => ({
					title: misattribution ? m().ANALYST_AUDIT_SEATLESS_TITLE_MISATTRIBUTED(vendorName(vendor)) : m().ANALYST_AUDIT_SEATLESS_TITLE_SHADOW(vendorName(vendor)),
					summary: [
						m().ANALYST_AUDIT_SEATLESS_SUMMARY(vendorName(vendor), seatless.length, hours(totalSeconds), held),
						bullet(seatless.slice(0, 10).map((e) => m().ANALYST_AUDIT_SEATLESS_PERSON(person(p, e.userName), hours(e.seconds)))),
						misattribution ? m().ANALYST_AUDIT_SEATLESS_VERDICT_MISATTRIBUTED : m().ANALYST_AUDIT_SEATLESS_VERDICT_SHADOW,
					].join("\n\n"),
				}),
				counts: [
					{ label: m().ANALYST_CHECK_COUNT_PEOPLE, value: seatless.length },
					{ label: m().ANALYST_CHECK_COUNT_HOURS, value: hours(totalSeconds) },
				],
				assumptions: [m().ANALYST_AUDIT_SEATLESS_ASSUMPTION],
				fingerprint: `${misattribution ? "mis" : "shadow"}|${seatless.map((e) => lower(e.userName)).sort().join(",")}`,
			});
		}
		return hits;
	},
};

// ------------------------------------------- plan usage priced as metered

/** Fewer responses than this are not worth a finding. */
export const PRICING_MIN_RESPONSES = 20;

export const planUsagePricedAsMetered: CheckDefinition<PricedUsage[]> = {
	id: "plan_usage_priced",
	kind: "auditor",
	severity: "warning",
	windowDays: 30,
	links: () => [
		{ label: m().ANALYST_CHECK_LINK_COSTS, href: "/costs" },
		{ label: m().ANALYST_CHECK_LINK_SUBSCRIPTIONS, href: "/costs?tab=subscriptions" },
	],
	load: (ctx) => memoPricedUsage(ctx),
	evaluate: (usage) => {
		type Group = { reason: "plan_reported" | "zero_cost"; tool: string; model: string; plan: string; responses: number; tokens: number; people: Set<string> };
		const groups = new Map<string, Group>();
		const add = (reason: Group["reason"], row: PricedUsage) => {
			const key = `${reason}|${row.tool}|${row.model}`;
			const g = groups.get(key) ?? { reason, tool: row.tool, model: row.model, plan: row.plan, responses: 0, tokens: 0, people: new Set<string>() };
			g.responses += row.responses;
			g.tokens += tokenTotal(row);
			if (row.userName) g.people.add(lower(row.userName));
			groups.set(key, g);
		};
		for (const row of usage) {
			if (row.coverage !== "metered") continue;
			// The tool said which plan it is on, yet its auth type was not read as a plan: billed by the token, or "unpriced".
			if (row.plan.trim()) add("plan_reported", row);
			else if (row.priceBasis !== "unpriced" && tokenTotal(row) > 0 && row.cost === 0) add("zero_cost", row);
		}
		return Array.from(groups.entries())
			.filter(([, g]) => g.responses >= PRICING_MIN_RESPONSES)
			.map(([key, g]): CheckHit => ({
				subjectKey: key,
				confidence: g.reason === "plan_reported" ? "high" : "medium",
				render: () =>
					g.reason === "plan_reported"
						? {
								title: m().ANALYST_AUDIT_PLAN_METERED_TITLE(g.tool, g.model || m().ANALYST_CHECK_UNKNOWN_MODEL),
								summary: m().ANALYST_AUDIT_PLAN_METERED_SUMMARY(g.tool, g.plan, g.responses, g.people.size),
							}
						: {
								title: m().ANALYST_AUDIT_ZERO_COST_TITLE(g.model || m().ANALYST_CHECK_UNKNOWN_MODEL),
								summary: m().ANALYST_AUDIT_ZERO_COST_SUMMARY(g.tool, g.responses, g.tokens),
							},
				counts: [
					{ label: m().ANALYST_CHECK_COUNT_RESPONSES, value: g.responses },
					{ label: m().ANALYST_CHECK_COUNT_TOKENS, value: g.tokens },
					{ label: m().ANALYST_CHECK_COUNT_PEOPLE, value: g.people.size },
				],
				fingerprint: g.reason,
			}));
	},
};

// ------------------------------------------------- one machine, many enrolments

/** Distinct collector ids for one machine and person that count as duplication, whatever the overlap. */
export const ENROLMENT_MAX_IDS = 3;
/** Days on which two ids reported at once: one is a reinstall, two is duplication. */
export const ENROLMENT_OVERLAP_DAYS = 2;

type EnrolmentData = { groups: EnrolmentGroup[]; devices: EnrolledDevice[] };

export const duplicateEnrolment: CheckDefinition<EnrolmentData> = {
	id: "duplicate_enrolment",
	kind: "auditor",
	severity: "warning",
	windowDays: 7,
	links: () => [{ label: m().ANALYST_CHECK_LINK_FLEET, href: "/visibility?tab=fleet" }],
	load: async (ctx, window) => {
		const [groups, devices] = await Promise.all([enrolmentsByMachine(ctx.databaseConfigId, window), activeDevices(ctx.databaseConfigId, window)]);
		return { groups, devices };
	},
	evaluate: ({ groups, devices }) => {
		const hits = new Map<string, { hostName: string; userName: string; ids: number; overlapDays: number; devices: number }>();
		const entry = (hostName: string, userName: string) => {
			const key = `${lower(hostName)}|${lower(userName)}`;
			const e = hits.get(key) ?? { hostName, userName, ids: 0, overlapDays: 0, devices: 0 };
			hits.set(key, e);
			return e;
		};
		for (const g of groups) {
			if (g.collectorIds.length >= ENROLMENT_MAX_IDS || g.overlapDays >= ENROLMENT_OVERLAP_DAYS) {
				const e = entry(g.hostName, g.userName);
				e.ids = Math.max(e.ids, g.collectorIds.length);
				e.overlapDays = Math.max(e.overlapDays, g.overlapDays);
			}
		}
		const byMachine = new Map<string, EnrolledDevice[]>();
		for (const d of devices) {
			const key = `${lower(d.hostname)}|${lower(d.username)}|${d.kind}`;
			byMachine.set(key, [...(byMachine.get(key) ?? []), d]);
		}
		for (const list of Array.from(byMachine.values())) {
			if (list.length >= ENROLMENT_MAX_IDS) entry(list[0].hostname, list[0].username).devices = Math.max(list.length, 0);
		}
		return Array.from(hits.entries()).map(([key, e]): CheckHit => {
			const times = Math.max(e.ids, e.devices);
			return {
				subjectKey: key,
				confidence: e.overlapDays >= ENROLMENT_OVERLAP_DAYS || e.devices >= ENROLMENT_MAX_IDS ? "high" : "medium",
				render: (p) => ({
					title: m().ANALYST_AUDIT_ENROLMENT_TITLE(machine(p, e.hostName), times),
					summary: m().ANALYST_AUDIT_ENROLMENT_SUMMARY({ machine: machine(p, e.hostName), person: person(p, e.userName), ids: e.ids, overlapDays: e.overlapDays, devices: e.devices }),
				}),
				counts: [
					{ label: m().ANALYST_CHECK_COUNT_COLLECTOR_IDS, value: e.ids },
					{ label: m().ANALYST_CHECK_COUNT_OVERLAP_DAYS, value: e.overlapDays },
					{ label: m().ANALYST_CHECK_COUNT_DEVICES, value: e.devices },
				],
				fingerprint: `${Math.min(times, 6)}`,
			};
		});
	},
};

// ------------------------------------------------------- more than a day

export const DAY_SECONDS = 86_400;
/** Slack for a report that straddles midnight and for sampling. */
export const WALL_CLOCK_TOLERANCE_SECONDS = 600;

type WallClockData = { site: DailyTime[]; active: DailyTotal[] };

export const timeExceedsWallClock: CheckDefinition<WallClockData> = {
	id: "time_exceeds_wall_clock",
	kind: "auditor",
	severity: "warning",
	windowDays: 7,
	links: () => [
		{ label: m().ANALYST_CHECK_LINK_WEBSITES, href: "/visibility?tab=websites" },
		{ label: m().ANALYST_CHECK_LINK_COMPUTERS, href: "/visibility/computers" },
	],
	load: async (ctx, window) => {
		const [site, active] = await Promise.all([memoSiteTime(ctx, window, 7), activeTimeByDay(ctx.databaseConfigId, window)]);
		return { site, active };
	},
	evaluate: ({ site, active }) => {
		const days = new Map<string, { userName: string; hostName: string; day: string; site: number; active: number }>();
		const entry = (userName: string, hostName: string, day: string) => {
			const key = `${lower(userName)}|${lower(hostName)}|${day}`;
			const e = days.get(key) ?? { userName, hostName, day, site: 0, active: 0 };
			days.set(key, e);
			return e;
		};
		for (const row of site) entry(row.userName, row.hostName, row.day).site += row.seconds;
		for (const row of active) entry(row.userName, row.hostName, row.day).active += row.seconds;

		const hits = new Map<string, { userName: string; hostName: string; days: { day: string; site: number; active: number; reason: "site_day" | "active_day" | "site_active" }[] }>();
		for (const d of Array.from(days.values())) {
			const limit = DAY_SECONDS + WALL_CLOCK_TOLERANCE_SECONDS;
			const reason =
				d.site > limit
					? "site_day"
					: d.active > limit
						? "active_day"
						: d.active > 0 && d.site > d.active * 1.05 + WALL_CLOCK_TOLERANCE_SECONDS
							? "site_active"
							: null;
			if (!reason) continue;
			const key = `${lower(d.userName)}|${lower(d.hostName)}`;
			const hit = hits.get(key) ?? { userName: d.userName, hostName: d.hostName, days: [] };
			hit.days.push({ day: d.day, site: d.site, active: d.active, reason });
			hits.set(key, hit);
		}
		return Array.from(hits.entries()).map(([key, hit]): CheckHit => {
			const sorted = hit.days.sort((a, b) => b.day.localeCompare(a.day));
			const overDay = sorted.some((d) => d.reason !== "site_active");
			return {
				subjectKey: key,
				severity: overDay ? "critical" : "warning",
				confidence: "high",
				render: (p) => ({
					title: m().ANALYST_AUDIT_WALL_CLOCK_TITLE(person(p, hit.userName), machine(p, hit.hostName)),
					summary: [
						m().ANALYST_AUDIT_WALL_CLOCK_SUMMARY(sorted.length),
						bullet(sorted.slice(0, 7).map((d) => m().ANALYST_AUDIT_WALL_CLOCK_DAY(d.day, hours(d.site), hours(d.active), d.reason))),
					].join("\n\n"),
				}),
				counts: [
					{ label: m().ANALYST_CHECK_COUNT_DAYS, value: sorted.length },
					{ label: m().ANALYST_CHECK_COUNT_HOURS, value: hours(Math.max(sorted[0].site, sorted[0].active)) },
				],
				fingerprint: `${overDay ? "day" : "active"}|${Math.min(sorted.length, 3)}`,
			};
		});
	},
};

// --------------------------------------------------------- the collector's clock

/** A heartbeat stamped this far after it arrived came from a clock running fast. */
export const CLOCK_AHEAD_SECONDS = 15 * 60;
/** A live heartbeat stamped this far before it arrived came from a clock running slow (or was held back). */
export const CLOCK_BEHIND_SECONDS = 24 * 3600;

export const collectorClockSkew: CheckDefinition<ClockSkew[]> = {
	id: "collector_clock_skew",
	kind: "auditor",
	severity: "warning",
	windowDays: 2,
	links: () => [{ label: m().ANALYST_CHECK_LINK_FLEET, href: "/visibility?tab=fleet" }],
	load: (ctx, window) => clockSkewByCollector(ctx.databaseConfigId, window),
	evaluate: (rows) =>
		rows.flatMap((row): CheckHit[] => {
			const direction = row.aheadSeconds > CLOCK_AHEAD_SECONDS ? "ahead" : row.behindSeconds > CLOCK_BEHIND_SECONDS ? "behind" : null;
			if (!direction) return [];
			const skewHours = Math.round(((direction === "ahead" ? row.aheadSeconds : row.behindSeconds) / 3600) * 10) / 10;
			return [
				{
					subjectKey: `${row.collectorId}|${direction}`,
					confidence: "high",
					render: (p) => ({
						title: direction === "ahead" ? m().ANALYST_AUDIT_CLOCK_AHEAD_TITLE(machine(p, row.hostName)) : m().ANALYST_AUDIT_CLOCK_BEHIND_TITLE(machine(p, row.hostName)),
						summary: m().ANALYST_AUDIT_CLOCK_SUMMARY({ machine: machine(p, row.hostName), person: person(p, row.userName), collectorId: row.collectorId, hours: skewHours, direction }),
					}),
					counts: [
						{ label: m().ANALYST_CHECK_COUNT_SKEW_HOURS, value: skewHours },
						{ label: m().ANALYST_CHECK_COUNT_HEARTBEATS, value: row.heartbeats },
					],
					fingerprint: direction,
				},
			];
		}),
};

// ------------------------------------------------- heartbeats and nothing else

/** Days checking in with no data before a collector is worth a finding. */
export const SILENT_MIN_DAYS = 3;

export const heartbeatsWithoutData: CheckDefinition<CollectorFeed[]> = {
	id: "heartbeats_without_data",
	kind: "auditor",
	severity: "warning",
	windowDays: 7,
	links: () => [{ label: m().ANALYST_CHECK_LINK_FLEET, href: "/visibility?tab=fleet" }],
	load: (ctx, window) => collectorFeeds(ctx.databaseConfigId, window),
	evaluate: (rows) =>
		rows
			.filter((row) => row.heartbeatDays >= SILENT_MIN_DAYS && row.dataRows === 0)
			.map(
				(row): CheckHit => ({
					subjectKey: row.collectorId,
					confidence: "medium",
					render: (p) => ({
						title: m().ANALYST_AUDIT_SILENT_TITLE(machine(p, row.hostName)),
						summary: m().ANALYST_AUDIT_SILENT_SUMMARY({ machine: machine(p, row.hostName), person: person(p, row.userName), days: row.heartbeatDays, collectorId: row.collectorId }),
					}),
					counts: [{ label: m().ANALYST_CHECK_COUNT_HEARTBEAT_DAYS, value: row.heartbeatDays }],
					fingerprint: "silent",
				})
			),
};

// ---------------------------------------- the bill against the collector

/** The collector's estimate may exceed the vendor's bill by this share before it cannot be right… */
export const BILL_TOLERANCE_SHARE = 0.25;
/** …and by at least this much money. */
export const BILL_TOLERANCE_USD = 25;
const COMPARED_VENDORS = ["openai", "anthropic", "google"];

type BillData = { bills: { source: string; amount: number; currency: string }[]; usage: PricedUsage[] };

export const connectorVsCollector: CheckDefinition<BillData> = {
	id: "connector_vs_collector",
	kind: "auditor",
	severity: "warning",
	windowDays: 30,
	links: () => [{ label: m().ANALYST_CHECK_LINK_RECONCILE, href: "/costs?tab=reconcile" }],
	load: async (ctx, window) => {
		const [bills, usage] = await Promise.all([vendorApiBills(ctx.databaseConfigId, window), memoPricedUsage(ctx)]);
		return { bills, usage };
	},
	evaluate: ({ bills, usage }) => {
		const billed = new Map<string, { amount: number; currency: string }>();
		for (const b of bills) {
			const vendor = vendorOfBillSource(b.source);
			const e = billed.get(vendor) ?? { amount: 0, currency: b.currency };
			e.amount += b.amount;
			billed.set(vendor, e);
		}
		const estimated = new Map<string, number>();
		for (const row of usage) if (row.coverage === "metered") estimated.set(row.vendor, (estimated.get(row.vendor) ?? 0) + row.cost);
		return COMPARED_VENDORS.flatMap((vendor): CheckHit[] => {
			const bill = billed.get(vendor);
			const estimate = estimated.get(vendor) ?? 0;
			if (!bill || estimate <= bill.amount * (1 + BILL_TOLERANCE_SHARE) || estimate - bill.amount < BILL_TOLERANCE_USD) return [];
			return [
				{
					subjectKey: vendor,
					confidence: "medium",
					render: () => ({
						title: m().ANALYST_AUDIT_BILL_TITLE(vendorName(vendor)),
						summary: m().ANALYST_AUDIT_BILL_SUMMARY(vendorName(vendor), money(estimate, bill.currency), money(bill.amount, bill.currency)),
					}),
					counts: [
						{ label: m().ANALYST_CHECK_COUNT_ESTIMATE, value: Math.round(estimate) },
						{ label: m().ANALYST_CHECK_COUNT_BILLED, value: Math.round(bill.amount) },
					],
					fingerprint: `${moneyBucket(estimate - bill.amount)}`,
				},
			];
		});
	},
};

// ------------------------------------------------- spend on unpriced models

/** Unpriced usage at or above either bound is significant. */
export const UNPRICED_MIN_TOKENS = 1_000_000;
export const UNPRICED_MIN_RESPONSES = 200;

export const missingPrices: CheckDefinition<PricedUsage[]> = {
	id: "missing_prices",
	kind: "auditor",
	severity: "warning",
	windowDays: 30,
	links: () => [{ label: m().ANALYST_CHECK_LINK_ADD_PRICE, href: "/costs?tab=models" }],
	load: (ctx) => memoPricedUsage(ctx),
	evaluate: (usage) => {
		const models = new Map<string, { model: string; tools: Set<string>; responses: number; tokens: number; people: Set<string> }>();
		for (const row of usage) {
			if (row.priceBasis !== "unpriced" || !row.model.trim() || !priceMatters(row.coverage, row.overageEnabled)) continue;
			const key = row.model.trim().toLowerCase();
			const e = models.get(key) ?? { model: row.model, tools: new Set<string>(), responses: 0, tokens: 0, people: new Set<string>() };
			e.tools.add(row.tool);
			e.responses += row.responses;
			e.tokens += tokenTotal(row);
			if (row.userName) e.people.add(lower(row.userName));
			models.set(key, e);
		}
		return Array.from(models.entries())
			.filter(([, e]) => e.tokens >= UNPRICED_MIN_TOKENS || e.responses >= UNPRICED_MIN_RESPONSES)
			.map(([key, e]): CheckHit => ({
				subjectKey: key,
				confidence: "high",
				render: () => ({
					title: m().ANALYST_AUDIT_UNPRICED_TITLE(e.model),
					summary: m().ANALYST_AUDIT_UNPRICED_SUMMARY(e.model, Array.from(e.tools).sort().join(", "), e.responses, e.tokens, e.people.size),
				}),
				counts: [
					{ label: m().ANALYST_CHECK_COUNT_RESPONSES, value: e.responses },
					{ label: m().ANALYST_CHECK_COUNT_TOKENS, value: e.tokens },
					{ label: m().ANALYST_CHECK_COUNT_PEOPLE, value: e.people.size },
				],
				fingerprint: "unpriced",
			}));
	},
};

export const AUDITOR_CHECKS: CheckDefinition<any>[] = [
	identicalDurations,
	usageWithoutSeat,
	planUsagePricedAsMetered,
	duplicateEnrolment,
	timeExceedsWallClock,
	collectorClockSkew,
	heartbeatsWithoutData,
	connectorVsCollector,
	missingPrices,
];

