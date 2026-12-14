import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { usesBase316 } from "@/lib/base316/config";
import { fairUseLimits, organisationIdOf, startOfNextUtcMonth, usagePeriod } from "@/lib/base316/fair-use";
import { APP_PROTECTION_LIMIT_CODE, type FreeProtectionView, type ProtectionEventGate, type ProtectionEventsMeter } from "@/lib/billing/app-protection";
import { narrowedModuleFor } from "@/lib/modules/enforcement";
import { holdsModule } from "@/lib/modules/entitlements";
import { consoleLog } from "@/utils/log";

// SHIELD: free app protection (SaaS) — WAF and runtime protection (RASP) for
// the plan's production apps, for an organisation holding Observability
// without Security (Free: one app). Reached only through
// lib/billing/app-protection, and only where Base316 sells the plans.
//
// Which app: an app is protected once its runtime protection is switched on
// (an enabled rasp_setting row, in any of the organization's environments).
// The first app is free; one more than the plan's productionApps is refused
// with an upgrade when its settings are saved or a queue decision would change
// them. Switching an app's protection off frees its place. Nothing at run time
// reads this: the SDKs' signed config and Edge's settings are unchanged.
//
// The cost: WAF events (Shield360 Edge's span events) and RASP events (SDK
// reports) stored per calendar month (UTC), counted in hosted_usage
// (protection_events) as they are stored, against the plan's
// protectionEventsPerMonth. Past it, events are dropped before they are
// written and the sender is answered as if they were, so nothing retries;
// protection keeps running. Administrators are alerted once a month, and the
// WAF & RASP page says so. RASP rows are stamped with the plan's retention.
//
// With Security, none of this applies. Fails open throughout.

const CACHE_MS = 60_000;
const DATABASE_CACHE_MS = 5 * 60_000;

const databaseOrganisation = new Map<string, { organisationId: string | null; at: number }>();
const eventState = new Map<string, { used: number; at: number; alerted: boolean }>();

const isUniqueViolation = (err: unknown) => (err as { code?: string } | null)?.code === "P2002";

async function organisationOfDatabase(databaseConfigId: string): Promise<string | null> {
	const hit = databaseOrganisation.get(databaseConfigId);
	if (hit && Date.now() - hit.at < DATABASE_CACHE_MS) return hit.organisationId;
	const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { projectId: true } });
	const organisationId = config?.projectId ? await organisationIdOf(config.projectId) : null;
	databaseOrganisation.set(databaseConfigId, { organisationId, at: Date.now() });
	return organisationId;
}

/** Whether the organisation is on the free tool: hosted, and without Security (an unreadable answer counts as holding it). */
async function onFreeTool(organisationId: string): Promise<boolean> {
	if (!usesBase316()) return false;
	const { isDemoOrganisationId } = await import("@/lib/demo/config");
	if (isDemoOrganisationId(organisationId)) return false;
	return !(await holdsModule(organisationId, "security", "allow"));
}

/** Apps with runtime protection switched on, across the organization's environments, in the order they were first saved. */
export async function protectedApps(organisationId: string): Promise<string[]> {
	const configs = await prisma.databaseConfig.findMany({ where: { project: { organisationId } }, select: { id: true } });
	if (!configs.length) return [];
	const rows = await prisma.raspSetting.findMany({
		where: { databaseConfigId: { in: configs.map((c) => c.id) }, enabled: true },
		select: { app: true },
		orderBy: { createdAt: "asc" },
	});
	const seen = new Map<string, string>();
	for (const row of rows) if (!seen.has(row.app.toLowerCase())) seen.set(row.app.toLowerCase(), row.app);
	return Array.from(seen.values());
}

async function usedThisMonth(organisationId: string, now: Date): Promise<number> {
	const row = await prisma.hostedUsage.findUnique({ where: { organisationId_period: { organisationId, period: usagePeriod(now) } }, select: { protectionEvents: true } });
	return Number(row?.protectionEvents ?? 0);
}

async function meter(organisationId: string, now: Date): Promise<ProtectionEventsMeter | null> {
	const allowed = (await fairUseLimits(organisationId))?.protectionEventsPerMonth ?? null;
	if (allowed === null) return null;
	const used = await usedThisMonth(organisationId, now);
	return { allowed, used, capped: used >= allowed, resetsAt: startOfNextUtcMonth(now).toISOString() };
}

export async function freeProtectionView(request: Request, organisationId: string, now = new Date()): Promise<FreeProtectionView | null> {
	if (!usesBase316()) return null;
	if ((await narrowedModuleFor(request, organisationId)) !== "security") return null;
	const limits = await fairUseLimits(organisationId);
	const [apps, events] = await Promise.all([protectedApps(organisationId), meter(organisationId, now)]);
	return { limit: limits?.productionApps ?? null, apps, events, retentionDays: limits?.retentionDays ?? null };
}

export async function refuseUnprotectedApp(request: Request, organisationId: string, app: string): Promise<Response | null> {
	if (!usesBase316()) return null;
	if ((await narrowedModuleFor(request, organisationId)) !== "security") return null;
	const limit = (await fairUseLimits(organisationId))?.productionApps ?? null;
	if (limit === null) return null;
	const apps = await protectedApps(organisationId);
	if (apps.some((name) => name.toLowerCase() === app.toLowerCase()) || apps.length < limit) return null;
	const message = getMessage().APP_PROTECTION_APP_LIMIT(limit, apps);
	return Response.json(
		{ err: message, error: message, code: APP_PROTECTION_LIMIT_CODE, limit: "production_apps", allowed: limit, apps, upgrade: true },
		{ status: 402, headers: { "Cache-Control": "private, no-store" } }
	);
}

/** Adds stored events to the month's count; returns the new total. */
async function addEvents(organisationId: string, period: string, count: number): Promise<{ id: string; total: number; cappedAt: Date | null }> {
	const where = { organisationId_period: { organisationId, period } };
	const update = { protectionEvents: { increment: BigInt(count) } };
	let row;
	try {
		row = await prisma.hostedUsage.upsert({ where, create: { organisationId, period, protectionEvents: BigInt(count) }, update });
	} catch (err) {
		// Two first batches of the month at once: the other created the row.
		if (!isUniqueViolation(err)) throw err;
		row = await prisma.hostedUsage.update({ where, data: update });
	}
	return { id: row.id, total: Number(row.protectionEvents), cappedAt: row.protectionCappedAt ?? null };
}

async function alertCapped(organisationId: string, rowId: string, allowed: number, now: Date, emit: typeof emitAlertEvent) {
	const { count } = await prisma.hostedUsage.updateMany({ where: { id: rowId, protectionCappedAt: null }, data: { protectionCappedAt: now } });
	if (count !== 1) return;
	const m = getMessage();
	const period = usagePeriod(now);
	await emit({
		organisationId,
		kind: "fair_use.protection_events_capped",
		severity: "warning",
		title: m.APP_PROTECTION_EVENTS_CAPPED_TITLE,
		body: m.APP_PROTECTION_EVENTS_CAPPED_BODY(allowed, startOfNextUtcMonth(now).toISOString()),
		link: "/waf-rasp",
		dedupeKey: `fair_use:protection_events:${period}:capped`,
		attributes: { period, allowed },
	});
}

export async function protectionEventGate(databaseConfigId: string, now = new Date(), emit: typeof emitAlertEvent = emitAlertEvent): Promise<ProtectionEventGate | null> {
	if (!usesBase316()) return null;
	const organisationId = await organisationOfDatabase(databaseConfigId);
	if (!organisationId || !(await onFreeTool(organisationId))) return null;
	const allowed = (await fairUseLimits(organisationId))?.protectionEventsPerMonth ?? null;
	if (allowed === null) return null;
	const period = usagePeriod(now);
	const key = `${organisationId}:${period}`;

	return async (count) => {
		const n = Math.max(0, Math.trunc(count));
		if (!n) return 0;
		let state = eventState.get(key);
		if (!state || Date.now() - state.at >= CACHE_MS) {
			state = { used: await usedThisMonth(organisationId, now), at: Date.now(), alerted: state?.alerted ?? false };
			eventState.set(key, state);
		}
		const keep = Math.max(0, Math.min(n, allowed - state.used));
		if (keep > 0) {
			try {
				const row = await addEvents(organisationId, period, keep);
				state.used = row.total;
				if (row.total >= allowed && !row.cappedAt) await alertCapped(organisationId, row.id, allowed, now, emit);
			} catch (err) {
				// Bookkeeping, not the answer: the events are stored, the count catches up.
				consoleLog(`Free app protection: events for ${organisationId} not counted: ${err instanceof Error ? err.name : "error"}`);
			}
			return keep;
		}
		// Already full: say so once (a pod that only ever sees the full count).
		if (state.alerted) return 0;
		state.alerted = true;
		try {
			const row = await prisma.hostedUsage.findUnique({ where: { organisationId_period: { organisationId, period } }, select: { id: true, protectionCappedAt: true } });
			if (row && !row.protectionCappedAt) await alertCapped(organisationId, row.id, allowed, now, emit);
		} catch {
			// The alert is a courtesy; dropping is the decision.
		}
		return 0;
	};
}

export async function protectionRetentionDays(databaseConfigId: string): Promise<number | null> {
	if (!usesBase316()) return null;
	const organisationId = await organisationOfDatabase(databaseConfigId);
	if (!organisationId || !(await onFreeTool(organisationId))) return null;
	return (await fairUseLimits(organisationId))?.retentionDays ?? null;
}

/** Test hook. */
export function resetAppProtectionState() {
	databaseOrganisation.clear();
	eventState.clear();
}
