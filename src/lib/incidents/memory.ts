import prisma from "@/lib/prisma";
import { serviceOf } from "@/lib/incidents/policy";
import { RESOLUTION_NOTE_MAX, isFixKind, type FixKind, type SimilarIncidentView } from "@/lib/incidents/shared";

// SHIELD: incident memory — how each organization's past incidents were fixed.
//
// When someone resolves an incident and says how it was fixed (a fix kind,
// and optionally a note), a compact resolution record is kept: the incident's
// service, the kinds, signals and error signatures of its alerts, how long it
// lasted and the fix. It outlives the incident (incidents age out with their
// alerts) for RESOLUTION_RETENTION_DAYS, so a later alert investigation can
// find similar past incidents and cite how they were fixed.
//
// Data minimization: the note is free text, so it is kept only when the
// organization keeps free text (Data retention); otherwise only the fix kind
// is. Records are scoped to the organization and project; similar ones are
// looked up in the same project only.

export const RESOLUTION_RETENTION_DAYS = 365;
const MAX_TAGS = 20;
const CANDIDATES = 50;
export const SIMILAR_LIMIT = 3;

/** What an alert says about itself that a later alert can match on. */
export type AlertSignature = { service: string; kind: string; signal: string | null; signature: string | null };

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 200) : null);

export function signatureOf(alert: { kind: string; ruleId?: string | null; attributes: unknown }): AlertSignature {
	const attrs = alert.attributes && typeof alert.attributes === "object" && !Array.isArray(alert.attributes) ? (alert.attributes as Record<string, unknown>) : {};
	const signal = str(attrs.signal);
	// Error groups and detections name what failed; a behavior finding is its kind of change on a signal; a rule is itself.
	const signature =
		str(attrs.fingerprint) ??
		str(attrs.exception) ??
		str(attrs.exception_type) ??
		(str(attrs.findingKind) && signal ? `${str(attrs.findingKind)}:${signal}` : null) ??
		(alert.ruleId ? `rule:${alert.ruleId}` : null);
	return { service: serviceOf({ attributes: alert.attributes }).toLowerCase(), kind: alert.kind, signal, signature };
}

const uniq = (values: (string | null)[]) => Array.from(new Set(values.filter((v): v is string => !!v))).slice(0, MAX_TAGS);

export type ResolutionInput = { fixKind: FixKind; note: string | null };

/** A resolution from a resolve request body: nothing (no fix given), the fix, or why it is refused. */
export function parseResolutionInput(body: unknown): { ok: true; value: ResolutionInput | null } | { ok: false } {
	if (body === null || body === undefined) return { ok: true, value: null };
	if (typeof body !== "object" || Array.isArray(body)) return { ok: false };
	const raw = body as Record<string, unknown>;
	const unknownKeys = Object.keys(raw).filter((k) => k !== "fixKind" && k !== "note");
	if (unknownKeys.length) return { ok: false };
	if (raw.fixKind === undefined && raw.note === undefined) return { ok: true, value: null };
	if (!isFixKind(raw.fixKind)) return { ok: false };
	if (raw.note !== undefined && raw.note !== null && (typeof raw.note !== "string" || raw.note.length > RESOLUTION_NOTE_MAX)) return { ok: false };
	const note = typeof raw.note === "string" && raw.note.trim() ? raw.note.trim() : null;
	return { ok: true, value: { fixKind: raw.fixKind, note } };
}

type IncidentForMemory = {
	id: string;
	organisationId: string;
	projectId: string;
	title: string;
	service: string;
	severity: string;
	triggeredAt: Date;
	resolvedAt: Date | null;
};

/**
 * Records how a resolved incident was fixed. One record per incident: a second
 * resolve (after a reopen) replaces it. Never throws for the caller to handle;
 * returns whether the note was kept.
 */
export async function recordResolution(incident: IncidentForMemory, input: ResolutionInput, actorUserId: string | null, now = new Date()): Promise<{ noteKept: boolean }> {
	const links = await prisma.incidentAlert.findMany({ where: { incidentId: incident.id, organisationId: incident.organisationId }, select: { alertEventId: true }, take: 200 });
	const alerts = links.length
		? await prisma.alertEvent.findMany({
				where: { id: { in: links.map((l) => l.alertEventId) }, organisationId: incident.organisationId },
				select: { kind: true, ruleId: true, attributes: true, databaseConfigId: true },
				take: 200,
			})
		: [];
	const signatures = alerts.map(signatureOf);
	let noteKept = false;
	if (input.note) {
		const tenant = alerts.find((a) => a.databaseConfigId)?.databaseConfigId;
		if (tenant) {
			const { mayStoreContent } = await import("@/lib/platform/retention/apply");
			noteKept = await mayStoreContent(tenant, "free_text").catch(() => false);
		}
	}
	const { redactSecrets } = await import("@/lib/platform/analyst/privacy");
	const resolvedAt = incident.resolvedAt ?? now;
	const data = {
		organisationId: incident.organisationId,
		projectId: incident.projectId,
		title: incident.title.slice(0, 200),
		service: (incident.service || signatures.find((s) => s.service)?.service || "").toLowerCase().slice(0, 200),
		kinds: uniq(signatures.map((s) => s.kind)),
		signals: uniq(signatures.map((s) => s.signal)),
		signatures: uniq(signatures.map((s) => s.signature)),
		severity: incident.severity,
		fixKind: input.fixKind,
		note: noteKept && input.note ? redactSecrets(input.note.slice(0, RESOLUTION_NOTE_MAX)) : null,
		triggeredAt: incident.triggeredAt,
		resolvedAt,
		durationMinutes: Math.max(0, Math.round((resolvedAt.getTime() - incident.triggeredAt.getTime()) / 60_000)),
		resolvedByUserId: actorUserId,
	};
	await prisma.incidentResolution.upsert({ where: { incidentId: incident.id }, create: { incidentId: incident.id, ...data }, update: data });
	return { noteKept };
}

export type ResolutionRow = {
	id: string;
	incidentId: string;
	title: string;
	service: string;
	kinds: string[];
	signals: string[];
	signatures: string[];
	severity: string;
	fixKind: string;
	note: string | null;
	triggeredAt: Date;
	resolvedAt: Date;
	durationMinutes: number;
};

export type SimilarResolution = ResolutionRow & { score: number; matched: ("service" | "kind" | "signal" | "signature")[] };

/** How alike a past incident is: the same error signature counts most, then service and kind, then signal. */
export function scoreResolution(row: Pick<ResolutionRow, "service" | "kinds" | "signals" | "signatures">, want: AlertSignature[]): { score: number; matched: SimilarResolution["matched"] } {
	const matched = new Set<SimilarResolution["matched"][number]>();
	for (const w of want) {
		if (w.signature && row.signatures.includes(w.signature)) matched.add("signature");
		if (w.service && row.service === w.service) matched.add("service");
		if (row.kinds.includes(w.kind)) matched.add("kind");
		if (w.signal && row.signals.includes(w.signal)) matched.add("signal");
	}
	const weights = { signature: 4, service: 2, kind: 2, signal: 1 };
	const score = Array.from(matched).reduce((sum, k) => sum + weights[k], 0);
	return { score, matched: Array.from(matched) };
}

/** A past incident counts as similar with a matching signature, or the same service and kind (or signal). */
const MIN_SCORE = 3;

/**
 * The most similar past incidents of the project for these alert signatures,
 * best first, at most `limit`; recent ones win ties. `excludeIncidentId`
 * leaves the incident being looked at out.
 */
export async function similarResolutions(
	scope: { organisationId: string; projectId: string },
	want: AlertSignature[],
	{ now = new Date(), limit = SIMILAR_LIMIT, excludeIncidentId }: { now?: Date; limit?: number; excludeIncidentId?: string } = {}
): Promise<SimilarResolution[]> {
	if (!want.length) return [];
	const services = uniq(want.map((w) => w.service || null));
	const kinds = uniq(want.map((w) => w.kind));
	const sigs = uniq(want.map((w) => w.signature));
	const rows: ResolutionRow[] = await prisma.incidentResolution.findMany({
		where: {
			organisationId: scope.organisationId,
			projectId: scope.projectId,
			resolvedAt: { gte: new Date(now.getTime() - RESOLUTION_RETENTION_DAYS * 86_400_000) },
			...(excludeIncidentId ? { incidentId: { not: excludeIncidentId } } : {}),
			OR: [...(services.length ? [{ service: { in: services } }] : []), { kinds: { hasSome: kinds } }, ...(sigs.length ? [{ signatures: { hasSome: sigs } }] : [])],
		},
		select: { id: true, incidentId: true, title: true, service: true, kinds: true, signals: true, signatures: true, severity: true, fixKind: true, note: true, triggeredAt: true, resolvedAt: true, durationMinutes: true },
		orderBy: { resolvedAt: "desc" },
		take: CANDIDATES,
	});
	return rows
		.map((row) => ({ ...row, ...scoreResolution(row, want) }))
		.filter((r) => r.score >= MIN_SCORE)
		.sort((a, b) => b.score - a.score || b.resolvedAt.getTime() - a.resolvedAt.getTime())
		.slice(0, limit);
}

/** Deletes resolution records older than the retention. */
export async function pruneResolutions(now = new Date()): Promise<number> {
	const { count } = await prisma.incidentResolution.deleteMany({ where: { resolvedAt: { lt: new Date(now.getTime() - RESOLUTION_RETENTION_DAYS * 86_400_000) } } });
	return count;
}

/** What the incident sheet shows of a similar past incident. */
export function toSimilarView(r: SimilarResolution): SimilarIncidentView {
	return {
		incidentId: r.incidentId,
		title: r.title,
		service: r.service,
		fixKind: isFixKind(r.fixKind) ? r.fixKind : "other",
		note: r.note,
		resolvedAt: r.resolvedAt.toISOString(),
		durationMinutes: r.durationMinutes,
		matched: r.matched,
	};
}
