import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { detectCredentialStuffing, detectDrift, detectEnumeration, detectExfiltration, detectFirstSeen, orderFindings, type Window } from "./detectors";
import { credentialStuffingQuery, driftQuery, enumerationQuery, exfiltrationQuery, firstSeenQuery, READ_SETTINGS, type Built } from "./queries";
import { overridesOf, resolveThresholds, type MissedThresholds } from "./settings";
import { DETECTORS, type DetectorId, type MissedFinding, type MissedThreatsView } from "./types";

// SHIELD: AI Defense — what people miss: the scan.
//
// Hourly per environment (a few environments per tick, least recently
// scanned first, each under a lease), every detector runs on its own: one
// bounded query (queries.ts) and a pure evaluation (detectors.ts). A detector
// whose query times out or fails is recorded as unavailable and the others
// carry on. Each finding is raised through the existing alerts
// (emitAlertEvent, deduplicated by its fingerprint for a day), so it reaches
// the inbox, routing, cases and the AI investigator, which explains it when a
// person asks. The latest findings are kept on the scan row for the AI
// Defense command center (getMissedThreats): Postgres only, no ClickHouse.

export const SCAN_INTERVAL_MS = 55 * 60_000;
export const SCAN_LEASE_MS = 10 * 60_000;
export const SCANS_PER_TICK = 5;
export const MAX_ALERTS_PER_SCAN = 10;
export const MAX_STORED_FINDINGS = 50;
const HOUR = 3_600_000;

export type Reader = (databaseConfigId: string, built: (table: string) => Built) => Promise<Record<string, unknown>[]>;

export const liveReader: Reader = async (databaseConfigId, build) => {
	const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
	const { isMissingTable } = await import("@/lib/platform/clickhouse/errors");
	const scope = await traceReadScope(databaseConfigId);
	const q = build(scope.table);
	const { data, err } = await queryScopedTracesSql(q.sql, scope, databaseConfigId, { query_params: q.params, clickhouse_settings: READ_SETTINGS });
	if (err) {
		if (isMissingTable(err)) return [];
		const text = typeof err === "string" ? err : "";
		throw Object.assign(new Error("read failed"), { name: /TIMEOUT|timeout|159/.test(text) ? "TimeoutError" : "Error" });
	}
	return (Array.isArray(data) ? data : []) as Record<string, unknown>[];
};

type Emit = (event: Parameters<typeof import("@/lib/alerts/emit").emitAlertEvent>[0]) => Promise<unknown>;
const liveEmit: Emit = async (event) => (await import("@/lib/alerts/emit")).emitAlertEvent(event);

/** Every detector, its window and its query. */
function plan(now: Date, t: MissedThresholds): { id: DetectorId; window: Window; build: (t: string) => Built; evaluate: (rows: Record<string, unknown>[], w: Window) => MissedFinding[] }[] {
	const ago = (ms: number) => new Date(now.getTime() - ms);
	return [
		{ id: "credential_stuffing", window: { start: ago(6 * HOUR), end: now }, build: (t) => credentialStuffingQuery(t, ago(6 * HOUR), now), evaluate: (r, w) => detectCredentialStuffing(r, w, t.credential_stuffing) },
		{ id: "object_enumeration", window: { start: ago(HOUR), end: now }, build: (t) => enumerationQuery(t, ago(HOUR), now), evaluate: (r, w) => detectEnumeration(r, w, t.object_enumeration) },
		{ id: "gradual_exfiltration", window: { start: ago(24 * HOUR), end: now }, build: (t) => exfiltrationQuery(t, ago(24 * HOUR), now), evaluate: (r, w) => detectExfiltration(r, w, t.gradual_exfiltration) },
		{ id: "new_endpoint", window: { start: ago(HOUR), end: now }, build: (t) => firstSeenQuery(t, "route", ago(48 * HOUR), now, ago(HOUR)), evaluate: (r, w) => detectFirstSeen("new_endpoint", r, w, t.new_endpoint.minRequests) },
		{ id: "new_destination", window: { start: ago(HOUR), end: now }, build: (t) => firstSeenQuery(t, "destination", ago(48 * HOUR), now, ago(HOUR)), evaluate: (r, w) => detectFirstSeen("new_destination", r, w, t.new_destination.minRequests) },
		{ id: "route_drift", window: { start: ago(HOUR), end: now }, build: (t) => driftQuery(t, ago(25 * HOUR), ago(HOUR), now), evaluate: (r, w) => detectDrift(r, w, t.route_drift) },
	];
}

export type Target = { organisationId: string; projectId: string; databaseConfigId: string };
export type ScanOutcome = { status: "ok"; findings: number; alerts: number; unavailable: number } | { status: "busy" | "failed" };

/** One scan of one environment. Never throws. */
export async function scanMissedThreats(target: Target, options: { now?: Date; reader?: Reader; emit?: Emit } = {}): Promise<ScanOutcome> {
	const now = options.now ?? new Date();
	const reader = options.reader ?? liveReader;
	const emit = options.emit ?? liveEmit;
	let thresholds: MissedThresholds;
	try {
		const row = await prisma.securityMissedThreatScan.upsert({ where: { databaseConfigId: target.databaseConfigId }, create: { databaseConfigId: target.databaseConfigId, organisationId: target.organisationId }, update: {}, select: { thresholds: true } });
		// The environment's thresholds: defaults with its valid overrides (settings.ts).
		thresholds = resolveThresholds(row?.thresholds);
		const taken = await prisma.securityMissedThreatScan.updateMany({
			where: { databaseConfigId: target.databaseConfigId, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
			data: { lockedUntil: new Date(now.getTime() + SCAN_LEASE_MS), lastStartedAt: now },
		});
		if (!taken.count) return { status: "busy" };
	} catch {
		return { status: "failed" };
	}
	const findings: MissedFinding[] = [];
	const unavailable: MissedThreatsView["unavailable"] = [];
	for (const d of plan(now, thresholds)) {
		try {
			findings.push(...d.evaluate(await reader(target.databaseConfigId, d.build), d.window));
		} catch (err) {
			unavailable.push({ detector: d.id, reason: err instanceof Error && err.name === "TimeoutError" ? "timeout" : "error" });
		}
	}
	const ordered = orderFindings(findings);
	let alerts = 0;
	for (const f of ordered.filter((x) => x.severity !== "info").slice(0, MAX_ALERTS_PER_SCAN)) {
		await emit({
			organisationId: target.organisationId,
			projectId: target.projectId,
			databaseConfigId: target.databaseConfigId,
			kind: `security.missed.${f.detector}`,
			severity: f.severity,
			title: f.headline.slice(0, 200),
			body: `${f.why}\n\n${getMessage().MISSED_NEXT_STEP}: ${f.nextStep}`,
			link: f.evidenceHref,
			dedupeKey: f.fingerprint,
			occurredAt: now,
			attributes: { detector: f.detector, app: f.app, ...Object.fromEntries(f.evidence.map((e) => [e.label.slice(0, 40), e.value])) },
		}).catch(() => undefined);
		alerts++;
	}
	try {
		await prisma.securityMissedThreatScan.update({
			where: { databaseConfigId: target.databaseConfigId },
			data: {
				lockedUntil: null,
				lastFinishedAt: now,
				lastOutcome: unavailable.length === DETECTORS.length ? "failed" : unavailable.length ? "partial" : "ok",
				findings: ordered.slice(0, MAX_STORED_FINDINGS) as unknown as Prisma.InputJsonValue,
				unavailable: unavailable as unknown as Prisma.InputJsonValue,
			},
		});
	} catch (err) {
		consoleLog(`Missed-threat scan could not be recorded: ${err instanceof Error ? err.name : "error"}`);
	}
	return { status: "ok", findings: ordered.length, alerts, unavailable: unavailable.length };
}

/** The scheduled tick: a few due environments, one at a time. */
export async function runDueMissedThreatScans({ now = new Date(), limit = SCANS_PER_TICK }: { now?: Date; limit?: number } = {}) {
	const summary = { due: 0, scanned: 0, busy: 0, failed: 0 };
	const [configs, scans] = await Promise.all([
		prisma.databaseConfig.findMany({ where: { projectId: { not: null } }, select: { id: true, projectId: true, project: { select: { organisationId: true } } }, orderBy: { id: "asc" }, take: 5_000 }),
		prisma.securityMissedThreatScan.findMany({ select: { databaseConfigId: true, lastStartedAt: true, lockedUntil: true }, take: 5_000 }),
	]);
	const last = new Map(scans.map((s) => [s.databaseConfigId, s]));
	const due = configs
		.filter((c) => c.projectId && c.project?.organisationId)
		.filter((c) => {
			const s = last.get(c.id);
			if (s?.lockedUntil && s.lockedUntil > now) return false;
			return !s?.lastStartedAt || now.getTime() - s.lastStartedAt.getTime() >= SCAN_INTERVAL_MS;
		})
		.sort((a, b) => (last.get(a.id)?.lastStartedAt?.getTime() ?? 0) - (last.get(b.id)?.lastStartedAt?.getTime() ?? 0));
	summary.due = due.length;
	for (const c of due.slice(0, limit)) {
		const out = await scanMissedThreats({ organisationId: c.project!.organisationId, projectId: c.projectId!, databaseConfigId: c.id }, { now });
		if (out.status === "ok") summary.scanned++;
		else summary[out.status]++;
	}
	return summary;
}

const isFinding = (v: unknown): v is MissedFinding => !!v && typeof v === "object" && typeof (v as MissedFinding).fingerprint === "string" && (DETECTORS as readonly string[]).includes((v as MissedFinding).detector);

/** The provider for the AI Defense command center: the last scan's findings, most severe first. Postgres only. */
export async function getMissedThreats(databaseConfigId: string): Promise<MissedThreatsView> {
	const m = getMessage();
	const row = await prisma.securityMissedThreatScan.findUnique({ where: { databaseConfigId }, select: { lastFinishedAt: true, findings: true, unavailable: true } });
	const findings = (Array.isArray(row?.findings) ? row!.findings : []).filter(isFinding);
	const unavailable = (Array.isArray(row?.unavailable) ? row!.unavailable : []) as MissedThreatsView["unavailable"];
	return {
		scannedAt: row?.lastFinishedAt?.toISOString() ?? null,
		findings,
		unavailable,
		headline: !row?.lastFinishedAt ? m.MISSED_HEADLINE_NOT_YET : m.MISSED_HEADLINE(findings.filter((f) => f.severity === "critical").length, findings.filter((f) => f.severity === "warning").length, findings.length),
	};
}

export type MissedThresholdsView = { thresholds: MissedThresholds; updatedAt: string | null };

/** An environment's detector thresholds (defaults where it changed nothing). Postgres only. */
export async function getMissedThreatThresholds(databaseConfigId: string): Promise<MissedThresholdsView> {
	const row = await prisma.securityMissedThreatScan.findUnique({ where: { databaseConfigId }, select: { thresholds: true, thresholdsUpdatedAt: true } });
	return { thresholds: resolveThresholds(row?.thresholds), updatedAt: row?.thresholdsUpdatedAt?.toISOString() ?? null };
}

/** Saves an environment's thresholds; only what differs from the defaults is stored. The route checked who may, and that the environment is the caller's. */
export async function saveMissedThreatThresholds(target: Pick<Target, "organisationId" | "databaseConfigId">, thresholds: MissedThresholds, userId: string, now = new Date()): Promise<MissedThresholdsView> {
	const stored = overridesOf(thresholds) as unknown as Prisma.InputJsonValue;
	const data = { thresholds: stored, thresholdsUpdatedByUserId: userId, thresholdsUpdatedAt: now };
	await prisma.securityMissedThreatScan.upsert({ where: { databaseConfigId: target.databaseConfigId }, create: { databaseConfigId: target.databaseConfigId, organisationId: target.organisationId, ...data }, update: data });
	return { thresholds: resolveThresholds(stored), updatedAt: now.toISOString() };
}
