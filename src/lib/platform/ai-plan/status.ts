import prisma from "@/lib/prisma";
import { billingMonthOf, deriveExtraUsage } from "./extra-usage";

// SHIELD: each Claude account's limits and extra usage as last reported, and
// each machine's plan-usage health, for Costs → Subscriptions.
//
// Figures are as of when Claude Code fetched them. Past STALE_AFTER_HOURS they
// are shown as stale rather than current: Claude Code refreshes the cache only
// while it runs.

export const STALE_AFTER_HOURS = 24;

export type PlanWindowStatus = { utilization: number; resetsAt: string | null; reached: boolean; lockedReason: string } | null;

export type PlanAccountStatus = {
	/** A short, stable reference: the first 12 characters of the account hash. */
	account: string;
	userName: string;
	plan: string;
	tier: string;
	hosts: string[];
	/** The latest fetch any machine reported. */
	asOf: string;
	stale: boolean;
	fiveHour: PlanWindowStatus;
	sevenDay: PlanWindowStatus;
	extra: {
		status: string;
		enabled: boolean | null;
		/** Highest month-to-date total reported for the current billing month. */
		usedThisMonth: number | null;
		currency: string;
		monthlyLimit: number | null;
		capReached: boolean;
		month: string;
		monthBasis: "anchor" | "calendar";
	};
	/** Any limit used up as of the reading. */
	limitReached: boolean;
};

export type PlanMachineHealth = {
	userName: string;
	hostName: string;
	plan: string;
	/** ok | no_cache | unrecognised | other_account | collector_outdated */
	status: string;
	lastSeenAt: string;
};

export type PlanStatus = { accounts: PlanAccountStatus[]; machines: PlanMachineHealth[]; staleAfterHours: number };

export type StatusReading = {
	accountHash: string;
	userName: string;
	hostName: string;
	plan: string;
	tier: string;
	fetchedAt: Date;
	anchorDay: number | null;
	fiveHourUtil: number | null;
	fiveHourResetsAt: Date | null;
	fiveHourLocked: string;
	sevenDayUtil: number | null;
	sevenDayResetsAt: Date | null;
	sevenDayLocked: string;
	extraStatus: string;
	extraEnabled: boolean | null;
	extraUsed: number | null;
	extraCurrency: string;
	extraMonthlyLimit: number | null;
	extraCapReached: boolean;
};

export type StatusIdentity = { userName: string; hostName: string; planTier: string; planUsageStatus: string; readerVersion: number; lastSeenAt: Date };

function windowOf(util: number | null, resetsAt: Date | null, locked: string, now: Date): PlanWindowStatus {
	if (util === null) return null;
	// A window whose reset has passed is no longer used up, whatever the cache last said.
	const over = resetsAt !== null && resetsAt.getTime() <= now.getTime();
	return { utilization: over ? 0 : util, resetsAt: resetsAt?.toISOString() ?? null, reached: !over && (util >= 100 || Boolean(locked)), lockedReason: over ? "" : locked };
}

/** Pure: the latest state per account, and every Claude Code machine's health. */
export function composePlanStatus(readings: StatusReading[], identities: StatusIdentity[], now = new Date()): PlanStatus {
	const byAccount = new Map<string, StatusReading[]>();
	for (const r of readings) {
		const list = byAccount.get(r.accountHash) ?? [];
		list.push(r);
		byAccount.set(r.accountHash, list);
	}
	const { months } = deriveExtraUsage(
		readings.map((r) => ({
			accountHash: r.accountHash,
			userName: r.userName,
			hostName: r.hostName,
			plan: r.plan,
			fetchedAt: r.fetchedAt,
			anchorDay: r.anchorDay,
			used: r.extraUsed,
			currency: r.extraCurrency,
		}))
	);
	const monthByKey = new Map(months.map((m) => [`${m.accountHash}|${m.month.key}`, m]));
	const accounts: PlanAccountStatus[] = [];
	for (const [hash, list] of Array.from(byAccount.entries())) {
		list.sort((a, b) => b.fetchedAt.getTime() - a.fetchedAt.getTime());
		const latest = list[0];
		const anchor = list.find((r) => r.anchorDay)?.anchorDay ?? null;
		const month = billingMonthOf(now, anchor);
		const monthTotal = monthByKey.get(`${hash}|${month.key}`);
		const fiveHour = windowOf(latest.fiveHourUtil, latest.fiveHourResetsAt, latest.fiveHourLocked, now);
		const sevenDay = windowOf(latest.sevenDayUtil, latest.sevenDayResetsAt, latest.sevenDayLocked, now);
		accounts.push({
			account: hash.slice(0, 12),
			userName: latest.userName,
			plan: latest.plan,
			tier: latest.tier,
			hosts: Array.from(new Set(list.map((r) => r.hostName))).sort(),
			asOf: latest.fetchedAt.toISOString(),
			stale: now.getTime() - latest.fetchedAt.getTime() > STALE_AFTER_HOURS * 3600_000,
			fiveHour,
			sevenDay,
			extra: {
				status: latest.extraStatus,
				enabled: latest.extraEnabled,
				usedThisMonth: monthTotal ? monthTotal.amount : latest.extraUsed === null ? null : 0,
				currency: monthTotal?.currency || latest.extraCurrency,
				monthlyLimit: latest.extraMonthlyLimit,
				capReached: latest.extraCapReached && month.start.getTime() <= latest.fetchedAt.getTime(),
				month: month.key,
				monthBasis: month.basis,
			},
			limitReached: Boolean(fiveHour?.reached || sevenDay?.reached),
		});
	}
	accounts.sort((a, b) => Number(b.limitReached) - Number(a.limitReached) || (b.extra.usedThisMonth ?? 0) - (a.extra.usedThisMonth ?? 0) || a.userName.localeCompare(b.userName));
	const machines = identities
		.map((i) => ({
			userName: i.userName,
			hostName: i.hostName,
			plan: i.planTier,
			status: i.planUsageStatus || "collector_outdated",
			lastSeenAt: i.lastSeenAt.toISOString(),
		}))
		.sort((a, b) => a.userName.localeCompare(b.userName) || a.hostName.localeCompare(b.hostName));
	return { accounts, machines, staleAfterHours: STALE_AFTER_HOURS };
}

export async function loadPlanStatus(tenantId: string, now = new Date()): Promise<PlanStatus> {
	const since = new Date(now.getTime() - 62 * 86_400_000);
	const [readings, identities] = await Promise.all([
		prisma.aiPlanUsageReading
			.findMany({
				where: { databaseConfigId: tenantId, fetchedAt: { gte: since } },
				orderBy: { fetchedAt: "desc" },
				take: 20_000,
			})
			.catch(() => []),
		prisma.aiAccountIdentity.findMany({
			where: { databaseConfigId: tenantId, tool: "claude-code", authMode: "account", lastSeenAt: { gte: new Date(now.getTime() - 30 * 86_400_000) } },
			select: { userName: true, hostName: true, planTier: true, planUsageStatus: true, readerVersion: true, lastSeenAt: true },
			take: 2_000,
		}),
	]);
	return composePlanStatus(readings, identities, now);
}
