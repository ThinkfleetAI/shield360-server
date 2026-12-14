import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { usesBase316 } from "@/lib/base316/config";
import { fairUseLimits, organisationIdOf, usagePeriod } from "@/lib/base316/fair-use";
import { planSnapshot } from "@/lib/base316/plan-record";
import { appsInTraces, dropRefusedAppSpans, type AppRef } from "@/lib/usage/app-spans";
import { isProductionEnvironment } from "@/lib/usage/apps";
import type { AppGateResult, AppLimitsView } from "@/lib/billing/app-limits";
import { consoleLog } from "@/utils/log";

// SHIELD: app limits (SaaS). The hosted plan's `productionApps` (base tier
// plus app add-ons, plans.ts limitsFor) is enforced at ingest: once an
// organisation's production applications this month (calendar month, UTC)
// fill the plan, the AI spans of a production application that is not
// already counted are refused. Applications already counted keep reporting
// all month. Reached only through lib/billing/app-limits, and only where
// Base316 sells the plans; a self-hosted licence's apps only warn.
//
// Counted: app_admissions, one row per (organisation, month, app). An app is
// admitted by its first production AI span while there is room, or counted
// by the usage job (its usage_snapshots row, copied in on first read so an
// app that reported before this check existed is never refused). There is no
// 10% buffer here: the buffer belongs to the licence true-up, which refuses
// nothing. The 90% and 100% warnings of the usage job still apply.
//
// Fast: per organisation and month, the counted apps and the limit are held
// in memory for a minute (STATE_TTL_MS) and a newly admitted app is added at
// once; the per-request work is a map lookup. Only an app not seen yet costs
// a database round trip.
//
// Race-safe: admitting takes a transaction-scoped advisory lock per
// organisation and month, then counts and inserts, so two pods admitting two
// new apps at once at limit − 1 admit exactly one. The unique (organisation,
// month, app) keeps a concurrent usage-job copy from counting an app twice.
//
// Fails open: no plan, no limit, Base316 unreachable or a database error
// admits — refusing a customer's telemetry because our bookkeeping blinked
// would be the worse error.

const STATE_TTL_MS = 60_000;
/** Refused-span counts for one app are written at most this often per pod; the first refusal at once. */
const REFUSAL_FLUSH_MS = 10_000;

type State = { limit: number | null; counted: Map<string, string>; refused: Set<string>; at: number };

const states = new Map<string, State>();
const pendingRefusals = new Map<string, { spans: number; flushedAt: number }>();

type Database = { id: string; projectId: string | null; environment?: string | null };

const isUniqueViolation = (err: unknown) => (err as { code?: string } | null)?.code === "P2002";

/** Apps the usage job counted this month, from its snapshot. */
async function meteredApps(organisationId: string, month: string): Promise<{ key: string; name: string }[]> {
	const row = await prisma.usageSnapshot.findUnique({ where: { id: `${organisationId}:${month}` }, select: { apps: true } });
	const apps = Array.isArray(row?.apps) ? (row?.apps as unknown[]) : [];
	const out: { key: string; name: string }[] = [];
	for (const app of apps) {
		const name = typeof (app as { name?: unknown } | null)?.name === "string" ? String((app as { name: string }).name).trim() : "";
		if (name) out.push({ key: name.toLowerCase(), name });
	}
	return out;
}

/**
 * The organisation's counted apps this month: admissions, with any app the
 * usage job counted that is not admitted yet copied in (source "meter").
 */
export async function countedApps(organisationId: string, month: string): Promise<{ key: string; name: string; source: string; admittedAt: Date }[]> {
	const rows = await prisma.appAdmission.findMany({
		where: { organisationId, month },
		select: { appKey: true, name: true, source: true, admittedAt: true },
		orderBy: { admittedAt: "asc" },
	});
	const known = new Set(rows.map((r) => r.appKey));
	const missing = (await meteredApps(organisationId, month)).filter((a) => !known.has(a.key));
	if (missing.length) {
		await prisma.appAdmission.createMany({
			data: missing.map((a) => ({ organisationId, month, appKey: a.key, name: a.name, source: "meter" })),
			skipDuplicates: true,
		});
		const now = new Date();
		for (const a of missing) rows.push({ appKey: a.key, name: a.name, source: "meter", admittedAt: now });
	}
	return rows.map((r) => ({ key: r.appKey, name: r.name, source: r.source, admittedAt: r.admittedAt }));
}

async function stateFor(organisationId: string, month: string): Promise<State> {
	const key = `${organisationId}:${month}`;
	const hit = states.get(key);
	if (hit && Date.now() - hit.at < STATE_TTL_MS) return hit;
	const limit = (await fairUseLimits(organisationId))?.productionApps ?? null;
	const counted = new Map<string, string>();
	if (limit !== null) for (const app of await countedApps(organisationId, month)) counted.set(app.key, app.name);
	const state: State = { limit, counted, refused: new Set(), at: Date.now() };
	states.set(key, state);
	return state;
}

/**
 * Admits one app if there is room, under the organisation's lock for the
 * month. True when the app is counted (now, or already); false when refused.
 */
export async function admitApp(organisationId: string, month: string, app: AppRef, limit: number): Promise<boolean> {
	return prisma.$transaction(async (tx) => {
		const lock = `shield360.app-limits.${organisationId}.${month}`;
		await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lock}))`;
		const where = { organisationId_month_appKey: { organisationId, month, appKey: app.key } };
		if (await tx.appAdmission.findUnique({ where, select: { id: true } })) return true;
		const used = await tx.appAdmission.count({ where: { organisationId, month } });
		if (used >= limit) return false;
		try {
			await tx.appAdmission.create({ data: { organisationId, month, appKey: app.key, name: app.name, source: "ingest" } });
		} catch (err) {
			// The usage job copied it in meanwhile: counted either way.
			if (!isUniqueViolation(err)) throw err;
		}
		return true;
	});
}

/** Records refused spans for one app; raises the alert the first time in the month. Never throws. */
export async function recordRefusal(
	organisationId: string,
	month: string,
	app: AppRef,
	spans: number,
	limit: number,
	now = new Date(),
	emit: typeof emitAlertEvent = emitAlertEvent
): Promise<void> {
	const pendingKey = `${organisationId}:${month}:${app.key}`;
	const pending = pendingRefusals.get(pendingKey);
	const total = (pending?.spans ?? 0) + spans;
	if (pending && now.getTime() - pending.flushedAt < REFUSAL_FLUSH_MS) {
		pending.spans = total;
		return;
	}
	pendingRefusals.set(pendingKey, { spans: 0, flushedAt: now.getTime() });
	try {
		const where = { organisationId_month_appKey: { organisationId, month, appKey: app.key } };
		const update = { refusedSpans: { increment: BigInt(total) }, lastRefusedAt: now };
		let row;
		try {
			row = await prisma.appRefusal.upsert({
				where,
				create: { organisationId, month, appKey: app.key, name: app.name, refusedSpans: BigInt(total), firstRefusedAt: now, lastRefusedAt: now },
				update,
			});
		} catch (err) {
			// Two pods' first refusals at once: the other created the row.
			if (!isUniqueViolation(err)) throw err;
			row = await prisma.appRefusal.update({ where, data: update });
		}
		if (row.alertedAt) return;
		const { count } = await prisma.appRefusal.updateMany({ where: { id: row.id, alertedAt: null }, data: { alertedAt: now } });
		if (count !== 1) return;
		const m = getMessage();
		await emit({
			organisationId,
			kind: "usage.app_refused",
			severity: "warning",
			title: m.APP_LIMIT_REFUSED_TITLE(app.name),
			body: m.APP_LIMIT_REFUSED_BODY(app.name, limit),
			link: "/settings/billing",
			dedupeKey: `usage:app_refused:${month}:${app.key}`,
			attributes: { app: app.name, month, limit },
		});
	} catch (err) {
		consoleLog(`App limits: a refusal for ${organisationId} was not recorded: ${err instanceof Error ? err.name : "error"}`);
	}
}

export type AppLimitGate = { organisationId: string; apply: (request: Record<string, unknown>) => Promise<AppGateResult> };

const NOTHING_REFUSED: AppGateResult = { refusedApps: [], dropped: 0, kept: 0, limit: null, used: 0 };

/**
 * The gate for one environment's trace exports, or null when nothing can be
 * refused there (not hosted, no project, the demo, no limit on the plan).
 */
export async function appLimitGate(database: Database, now = new Date()): Promise<AppLimitGate | null> {
	if (!usesBase316() || !database.projectId) return null;
	const organisationId = await organisationIdOf(database.projectId);
	if (!organisationId) return null;
	const month = usagePeriod(now);
	// SHIELD: four-pillar billing — Engineering has no per-app limit: only the
	// Free plan keeps its one-app fair use. Paid plans are never refused.
	const snapshot = await planSnapshot(organisationId).catch(() => null);
	if (snapshot?.effectivePlan !== "personal") return null;
	const first = await stateFor(organisationId, month);
	if (first.limit === null) return null;
	const configProduction = isProductionEnvironment(database.environment);

	return {
		organisationId,
		apply: async (request) => {
			const apps = appsInTraces(request, configProduction);
			if (!apps.size) return NOTHING_REFUSED;
			const state = await stateFor(organisationId, month);
			const limit = state.limit;
			if (limit === null) return NOTHING_REFUSED;
			const refused: (AppRef & { spans: number })[] = [];
			for (const app of Array.from(apps.values())) {
				if (state.counted.has(app.key)) continue;
				if (state.refused.has(app.key)) {
					refused.push(app);
					continue;
				}
				let admitted: boolean;
				try {
					admitted = await admitApp(organisationId, month, app, limit);
				} catch (err) {
					// Fail open, and do not remember it: the next export asks again.
					consoleLog(`App limits: admitting an app for ${organisationId} failed: ${err instanceof Error ? err.name : "error"}`);
					continue;
				}
				if (admitted) state.counted.set(app.key, app.name);
				else {
					state.refused.add(app.key);
					refused.push(app);
				}
			}
			if (!refused.length) return { ...NOTHING_REFUSED, limit, used: state.counted.size };
			const { dropped, kept } = dropRefusedAppSpans(request, new Set(refused.map((a) => a.key)), configProduction);
			for (const app of refused) await recordRefusal(organisationId, month, app, app.spans, limit);
			return { refusedApps: refused.map((a) => a.name), dropped, kept, limit, used: state.counted.size };
		},
	};
}

/** Settings → Billing: the plan's apps this month, what is counted, and what was refused. */
export async function appLimitsView(organisationId: string, now = new Date()): Promise<AppLimitsView | null> {
	if (!usesBase316()) return null;
	const { isDemoOrganisationId } = await import("@/lib/demo/config");
	if (isDemoOrganisationId(organisationId)) return null;
	const month = usagePeriod(now);
	const snapshot = await planSnapshot(organisationId);
	// SHIELD: four-pillar billing — only Free limits apps; a paid plan's protected apps are on the pillar usage panel.
	if (snapshot && snapshot.effectivePlan !== "personal") return null;
	const limit = snapshot?.limits.productionApps ?? null;
	const [apps, refused] = await Promise.all([
		countedApps(organisationId, month),
		prisma.appRefusal.findMany({ where: { organisationId, month }, orderBy: { lastRefusedAt: "desc" } }),
	]);
	const counted = new Set(apps.map((a) => a.key));
	return {
		month,
		limit,
		used: apps.length,
		tier: snapshot?.saasTier ?? null,
		addOnsAvailable: snapshot?.saasTier === "team" || snapshot?.saasTier === "business",
		apps: apps.map((a) => ({ name: a.name, source: a.source === "meter" ? "meter" : "ingest", admittedAt: a.admittedAt.toISOString() })),
		// An app counted after it was refused (the plan grew) is no longer refused.
		refused: refused
			.filter((r) => !counted.has(r.appKey))
			.map((r) => ({
				name: r.name,
				refusedSpans: Number(r.refusedSpans),
				firstRefusedAt: r.firstRefusedAt.toISOString(),
				lastRefusedAt: r.lastRefusedAt.toISOString(),
			})),
	};
}

/** Test hook; also forgets one organisation's state when its plan changes. */
export function resetAppLimitState(organisationId?: string) {
	if (!organisationId) {
		states.clear();
		pendingRefusals.clear();
		return;
	}
	for (const key of Array.from(states.keys())) if (key.startsWith(`${organisationId}:`)) states.delete(key);
}
