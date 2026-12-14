import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { compileControls, emptyUsage, hasControls, type CompiledControls, type ControlOutcome, type UsageCount } from "@/lib/ingest-controls/engine";
import { INGEST_LIMITS, OTHER_SERVICES, storedCap, storedLabelRule, type Cap, type CapInput, type IngestSignal, type LabelRule, type LabelRuleInput } from "@/lib/ingest-controls/model";

// SHIELD: ingest caps — caps and label rules in Postgres, read at ingest from
// a short cache, and the usage meter's counts.
//
// Counts are kept per pod and added to ingest_usage_days every few seconds
// in one statement per row (INSERT … ON CONFLICT DO UPDATE x = x + EXCLUDED.x),
// so pods never lose each other's counts. A cap's use today is read back from
// those rows (cached briefly) plus this pod's counts not yet written, so a cap
// is enforced across pods within about CAP_REFRESH_MS + FLUSH_MS of traffic:
// enough for a daily budget, not a hard real-time limit. Alerts at 80% and
// 100% of a cap go out once per cap and day (the alert's own dedupe key).

const CACHE_MS = 30_000;
const FLUSH_MS = 10_000;
const CAP_REFRESH_MS = 15_000;
export const USAGE_DAYS_KEPT = 120;

export type IngestScope = { organisationId: string; projectId: string; databaseConfigId: string; userId: string };

export class IngestControlError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

const dayOf = (t: number) => new Date(Math.floor(t / 86_400_000) * 86_400_000);
const dayKey = (t: number) => dayOf(t).toISOString().slice(0, 10);

// ---------------------------------------------------------------- settings

const CAP_SELECT = { id: true, signal: true, service: true, dailyLimit: true, keepPercent: true, overflowKeepPercent: true, keepErrors: true, enabled: true, createdAt: true, updatedAt: true, updatedByUserId: true } as const;
const LABEL_SELECT = { id: true, signal: true, metric: true, label: true, enabled: true, createdAt: true, updatedAt: true, updatedByUserId: true } as const;

export async function listCaps(databaseConfigId: string): Promise<(Cap & { updatedAt: string })[]> {
	const rows = await prisma.ingestCap.findMany({ where: { databaseConfigId }, orderBy: [{ signal: "asc" }, { service: "asc" }], select: CAP_SELECT, take: INGEST_LIMITS.caps });
	return rows.flatMap((r) => {
		const cap = storedCap(r);
		return cap ? [{ ...cap, updatedAt: r.updatedAt.toISOString() }] : [];
	});
}

export async function listLabelRules(databaseConfigId: string): Promise<(LabelRule & { updatedAt: string })[]> {
	const rows = await prisma.ingestLabelRule.findMany({ where: { databaseConfigId }, orderBy: [{ signal: "asc" }, { metric: "asc" }, { label: "asc" }], select: LABEL_SELECT, take: INGEST_LIMITS.labelRules });
	return rows.flatMap((r) => {
		const rule = storedLabelRule(r);
		return rule ? [{ ...rule, updatedAt: r.updatedAt.toISOString() }] : [];
	});
}

const isUnique = (err: unknown) => (err as { code?: string })?.code === "P2002";

export async function createCap(scope: IngestScope, input: CapInput): Promise<{ id: string }> {
	const m = getMessage();
	const count = await prisma.ingestCap.count({ where: { databaseConfigId: scope.databaseConfigId } });
	if (count >= INGEST_LIMITS.caps) throw new IngestControlError(m.INGEST_CAP_TOO_MANY(INGEST_LIMITS.caps), 409);
	try {
		const row = await prisma.ingestCap.create({
			data: {
				organisationId: scope.organisationId,
				projectId: scope.projectId,
				databaseConfigId: scope.databaseConfigId,
				...input,
				dailyLimit: input.dailyLimit === null ? null : BigInt(input.dailyLimit),
				createdByUserId: scope.userId,
				updatedByUserId: scope.userId,
			},
			select: { id: true },
		});
		forget(scope.databaseConfigId);
		return row;
	} catch (err) {
		if (isUnique(err)) throw new IngestControlError(m.INGEST_CAP_DUPLICATE, 409);
		throw err;
	}
}

/** Only a cap of the caller's own environment; false when there is none. */
export async function updateCap(scope: IngestScope, id: string, input: CapInput): Promise<boolean> {
	try {
		const { count } = await prisma.ingestCap.updateMany({
			where: { id, databaseConfigId: scope.databaseConfigId },
			data: { ...input, dailyLimit: input.dailyLimit === null ? null : BigInt(input.dailyLimit), updatedByUserId: scope.userId },
		});
		forget(scope.databaseConfigId);
		return count > 0;
	} catch (err) {
		if (isUnique(err)) throw new IngestControlError(getMessage().INGEST_CAP_DUPLICATE, 409);
		throw err;
	}
}

export async function deleteCap(scope: IngestScope, id: string): Promise<boolean> {
	const { count } = await prisma.ingestCap.deleteMany({ where: { id, databaseConfigId: scope.databaseConfigId } });
	forget(scope.databaseConfigId);
	return count > 0;
}

export async function createLabelRule(scope: IngestScope, input: LabelRuleInput): Promise<{ id: string }> {
	const m = getMessage();
	const count = await prisma.ingestLabelRule.count({ where: { databaseConfigId: scope.databaseConfigId } });
	if (count >= INGEST_LIMITS.labelRules) throw new IngestControlError(m.INGEST_LABEL_TOO_MANY(INGEST_LIMITS.labelRules), 409);
	try {
		const row = await prisma.ingestLabelRule.create({
			data: { organisationId: scope.organisationId, projectId: scope.projectId, databaseConfigId: scope.databaseConfigId, ...input, createdByUserId: scope.userId, updatedByUserId: scope.userId },
			select: { id: true },
		});
		forget(scope.databaseConfigId);
		return row;
	} catch (err) {
		if (isUnique(err)) throw new IngestControlError(m.INGEST_LABEL_DUPLICATE, 409);
		throw err;
	}
}

export async function deleteLabelRule(scope: IngestScope, id: string): Promise<boolean> {
	const { count } = await prisma.ingestLabelRule.deleteMany({ where: { id, databaseConfigId: scope.databaseConfigId } });
	forget(scope.databaseConfigId);
	return count > 0;
}

// ---------------------------------------------------------------- at ingest

type Compiled = { compiled: CompiledControls; caps: Cap[]; organisationId: string | null; projectId: string | null };
const CACHE = new Map<string, { at: number; value: Compiled | null }>();

function forget(databaseConfigId: string) {
	CACHE.delete(databaseConfigId);
	CAP_USE.delete(databaseConfigId);
}

/** The environment's compiled controls, or null when it has none. Never throws. */
export async function controlsFor(databaseConfigId: string, now = Date.now()): Promise<Compiled | null> {
	const hit = CACHE.get(databaseConfigId);
	if (hit && now - hit.at < CACHE_MS) return hit.value;
	try {
		const [capRows, labelRows] = await Promise.all([
			prisma.ingestCap.findMany({ where: { databaseConfigId, enabled: true }, select: { ...CAP_SELECT, organisationId: true, projectId: true }, take: INGEST_LIMITS.caps }),
			prisma.ingestLabelRule.findMany({ where: { databaseConfigId, enabled: true }, select: LABEL_SELECT, take: INGEST_LIMITS.labelRules }),
		]);
		const caps = capRows.map(storedCap).filter((c): c is Cap => !!c);
		const labels = labelRows.map(storedLabelRule).filter((r): r is LabelRule => !!r);
		const compiled = compileControls(caps, labels);
		const value = hasControls(compiled) ? { compiled, caps, organisationId: capRows[0]?.organisationId ?? null, projectId: capRows[0]?.projectId ?? null } : null;
		CACHE.set(databaseConfigId, { at: now, value });
		return value;
	} catch (err) {
		consoleLog(`Ingest caps could not be read: ${err instanceof Error ? err.name : "error"}`);
		const kept = hit?.value ?? null;
		CACHE.set(databaseConfigId, { at: now, value: kept });
		return kept;
	}
}

// Each cap's count today: flushed rows (refreshed) + this pod's pending.
const CAP_USE = new Map<string, { at: number; day: string; used: Map<string, number> }>();

/** A cap's records kept today in the flushed rows: its service's, or (every-service cap) those of services without their own cap. */
export function capUseFromRows(caps: readonly Cap[], rows: readonly { signal: string; service: string; kept: bigint | number }[]): Map<string, number> {
	const used = new Map<string, number>();
	for (const cap of caps) {
		const own = new Set(caps.filter((c) => c.signal === cap.signal && c.service).map((c) => c.service));
		let total = 0;
		for (const r of rows) {
			if (r.signal !== cap.signal) continue;
			if (cap.service ? r.service === cap.service : !own.has(r.service)) total += Number(r.kept);
		}
		used.set(cap.id, total);
	}
	return used;
}

async function capUse(databaseConfigId: string, caps: Cap[], now: number): Promise<Map<string, number>> {
	const day = dayKey(now);
	const hit = CAP_USE.get(databaseConfigId);
	if (hit && hit.day === day && now - hit.at < CAP_REFRESH_MS) return hit.used;
	try {
		const rows = await prisma.ingestUsageDay.findMany({
			where: { databaseConfigId, day: dayOf(now) },
			select: { signal: true, service: true, kept: true },
			take: INGEST_LIMITS.servicesPerDay * 3 + 3,
		});
		const used = capUseFromRows(caps, rows);
		CAP_USE.set(databaseConfigId, { at: now, day, used });
		return used;
	} catch {
		return hit?.day === day ? hit.used : new Map();
	}
}

type Pending = { counts: Map<string, UsageCount>; capKept: Map<string, number>; services: Map<string, Set<string>>; lastFlush: number };
const PENDING = new Map<string, Pending>();

function pendingFor(databaseConfigId: string, now: number): Pending {
	let p = PENDING.get(databaseConfigId);
	if (!p) PENDING.set(databaseConfigId, (p = { counts: new Map(), capKept: new Map(), services: new Map(), lastFlush: now }));
	return p;
}

/** The service name the meter counts under: the first INGEST_LIMITS.servicesPerDay a day, then "(other)". */
function meteredService(p: Pending, day: string, signal: IngestSignal, service: string): string {
	const key = `${day}|${signal}`;
	let seen = p.services.get(key);
	if (!seen) p.services.set(key, (seen = new Set()));
	if (seen.has(service)) return service;
	if (seen.size >= INGEST_LIMITS.servicesPerDay) return OTHER_SERVICES;
	seen.add(service);
	return service;
}

/** Adds an outcome to this pod's counts; flushes when due. */
export function recordOutcome(databaseConfigId: string, outcome: ControlOutcome, now = Date.now()): void {
	const p = pendingFor(databaseConfigId, now);
	const day = dayKey(now);
	for (const [service, u] of outcome.usage) {
		if (!u.received && !u.labelsDropped) continue;
		const key = `${day}|${outcome.signal}|${meteredService(p, day, outcome.signal, service)}`;
		let into = p.counts.get(key);
		if (!into) p.counts.set(key, (into = emptyUsage()));
		for (const k of Object.keys(into) as (keyof UsageCount)[]) into[k] += u[k];
	}
	for (const [capId, n] of outcome.capKept) p.capKept.set(`${day}|${capId}`, (p.capKept.get(`${day}|${capId}`) ?? 0) + n);
	if (now - p.lastFlush >= FLUSH_MS) void flushUsage(databaseConfigId, now);
}

export async function flushUsage(databaseConfigId: string, now = Date.now()): Promise<void> {
	const p = PENDING.get(databaseConfigId);
	if (!p) return;
	const batch = p.counts;
	p.counts = new Map();
	p.capKept = new Map();
	p.lastFlush = now;
	const big = (n: number) => BigInt(Math.max(0, Math.round(n)));
	for (const [key, c] of batch) {
		const [dayText, signal, ...rest] = key.split("|");
		const service = rest.join("|");
		try {
			await prisma.$executeRaw`
				INSERT INTO "ingest_usage_days" ("database_config_id", "day", "signal", "service", "received", "kept", "capped", "sampled", "labels_dropped", "bytes", "capped_ceiling")
				SELECT ${databaseConfigId}, ${new Date(`${dayText}T00:00:00.000Z`)}::date, ${signal}, ${service}, ${big(c.received)}, ${big(c.kept)}, ${big(c.capped)}, ${big(c.sampled)}, ${big(c.labelsDropped)}, ${big(c.bytes)}, ${big(c.cappedCeiling)}
				WHERE EXISTS (SELECT 1 FROM "databaseconfig" WHERE "id" = ${databaseConfigId})
				ON CONFLICT ("database_config_id", "day", "signal", "service") DO UPDATE SET
					"received" = "ingest_usage_days"."received" + EXCLUDED."received",
					"kept" = "ingest_usage_days"."kept" + EXCLUDED."kept",
					"capped" = "ingest_usage_days"."capped" + EXCLUDED."capped",
					"sampled" = "ingest_usage_days"."sampled" + EXCLUDED."sampled",
					"labels_dropped" = "ingest_usage_days"."labels_dropped" + EXCLUDED."labels_dropped",
					"bytes" = "ingest_usage_days"."bytes" + EXCLUDED."bytes",
					"capped_ceiling" = "ingest_usage_days"."capped_ceiling" + EXCLUDED."capped_ceiling"`;
		} catch (err) {
			consoleLog(`Ingest usage could not be written: ${err instanceof Error ? err.name : "error"}`);
		}
	}
	// The next decision reads what was just written.
	CAP_USE.delete(databaseConfigId);
}

/** A cap's count today, as the engine reads it: flushed rows plus this pod's pending counts. */
export async function capUsageReader(databaseConfigId: string, caps: Cap[], now = Date.now()): Promise<(capId: string) => number> {
	const flushed = await capUse(databaseConfigId, caps, now);
	const p = PENDING.get(databaseConfigId);
	const day = dayKey(now);
	return (capId) => (flushed.get(capId) ?? 0) + (p?.capKept.get(`${day}|${capId}`) ?? 0);
}

// ---------------------------------------------------------------- alerts

const ALERTED = new Map<string, number>();

/**
 * The 80% / 100% levels a cap's count has reached. Each is alerted once per
 * cap and day (remembered here, and by the alert's dedupe key across pods and
 * restarts), so a level is reported even when the pod that crossed it missed it.
 * A request that had records capped has reached 100% whatever the count says. Pure.
 */
export function capThresholds(count: number, limit: number, capped: boolean): (80 | 100)[] {
	const out: (80 | 100)[] = [];
	if (count >= limit * 0.8 || capped) out.push(80);
	if (count >= limit || capped) out.push(100);
	return out;
}

/** Emits the 80% and 100% alerts a request's counts crossed. Never throws. */
export async function alertCaps(databaseConfigId: string, compiled: Compiled, before: (capId: string) => number, outcome: ControlOutcome, now = Date.now()): Promise<void> {
	if (!compiled.organisationId) return;
	const m = getMessage();
	const day = dayKey(now);
	for (const cap of compiled.caps) {
		if (cap.dailyLimit === null || cap.signal !== outcome.signal) continue;
		const after = before(cap.id) + (outcome.capKept.get(cap.id) ?? 0);
		const serviceUsage = cap.service ? [outcome.usage.get(cap.service)] : Array.from(outcome.usage.values());
		const capped = serviceUsage.some((u) => (u?.capped ?? 0) > 0);
		for (const level of capThresholds(after, cap.dailyLimit, capped)) {
			const key = `ingest-cap:${cap.id}:${day}:${level}`;
			if (ALERTED.has(key)) continue;
			ALERTED.set(key, now);
			if (ALERTED.size > 10_000) ALERTED.delete(ALERTED.keys().next().value as string);
			const { emitAlertEvent } = await import("@/lib/alerts/emit");
			const service = cap.service || m.INGEST_ALL_SERVICES;
			await emitAlertEvent({
				organisationId: compiled.organisationId,
				projectId: compiled.projectId ?? undefined,
				databaseConfigId,
				kind: level === 100 ? "ingest.cap_reached" : "ingest.cap_warning",
				severity: level === 100 ? "critical" : "warning",
				title: level === 100 ? m.INGEST_ALERT_REACHED(m.INGEST_SIGNAL_LABELS[cap.signal], service, cap.dailyLimit) : m.INGEST_ALERT_WARNING(m.INGEST_SIGNAL_LABELS[cap.signal], service, cap.dailyLimit),
				link: "/telemetry/usage?tab=caps",
				dedupeKey: key,
				attributes: { capId: cap.id, signal: cap.signal, service: cap.service, dailyLimit: cap.dailyLimit, percent: level },
			}).catch(() => undefined);
		}
	}
}

/** Tests only. */
export function resetIngestControlCaches() {
	CACHE.clear();
	CAP_USE.clear();
	PENDING.clear();
	ALERTED.clear();
}

export { dayKey as ingestDayKey };
