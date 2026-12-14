import type { Prisma } from "@prisma/client";
import { compact, daysLearned, facetTotal, learn, newProfile, OTHER, parseProfile, shares, type Observation, type Profile } from "@/lib/behavior/traffic/model";
import { noveltyFactor } from "@/lib/behavior/traffic/score";
import type { AnomalySeverity } from "@/lib/behavior/traffic/shared";

// SHIELD: host agent — unexpected outbound connections judged by the behavior
// learning engine (#995) instead of each host's own 24-hour baseline.
//
//   learn     every heartbeat brings what each program reached since the last
//             one (network /24 or /48 and port, with counts; never a full
//             address). Each program on each host is a subject of the engine
//             (kind host_process, source host): its destinations are the
//             profile's "destination" distribution. A window with a new
//             destination is scored by the engine's own novelty factor and,
//             when it scores, recorded as a behavior anomaly (it shows with
//             behaviorAnomalies) and kept out of the profile (quarantine), so
//             an attack does not teach the engine it is normal.
//   answer    the heartbeat reply carries each program's profile: ready (the
//             engine answers) or abstaining (the host keeps its own
//             baseline: the fallback while the engine has no profile yet).
//
// Pure apart from the two store functions at the end.

export const HOST_SUBJECT = "host_process" as const;
export const MAX_OBSERVATIONS = 500;
/** When a program's profile answers: a day learned, enough connections, and few destinations folded away. */
export const READY = { days: 1, events: 50, otherShare: 0.05 } as const;

export type OutboundObservation = { process: string; destination: string; count: number };

const PROCESS = /^[A-Za-z0-9_.+@:-]{1,64}$/;
const DEST = /^[0-9a-fA-F.:]{2,45}\/\d{1,3}:\d{1,5}$/;

/** The heartbeat's outbound summary, shaped strictly (bounded; anything else dropped). */
export function parseOutbound(v: unknown): OutboundObservation[] {
	if (!Array.isArray(v)) return [];
	const out: OutboundObservation[] = [];
	for (const o of v.slice(0, MAX_OBSERVATIONS)) {
		if (!o || typeof o !== "object") continue;
		const r = o as Record<string, unknown>;
		const count = typeof r.count === "number" && Number.isInteger(r.count) && r.count > 0 ? Math.min(r.count, 1_000_000) : 0;
		if (typeof r.process === "string" && PROCESS.test(r.process) && typeof r.destination === "string" && DEST.test(r.destination) && count) out.push({ process: r.process, destination: r.destination, count });
	}
	return out;
}

export const subjectKey = (hostId: string, process: string) => `${hostId}|${process}`;

/** One observation per program: the heartbeat's own window (a minute), so rates stay true. */
export const HEARTBEAT_MINUTES = 1;
export function observationsOf(list: OutboundObservation[], now: number): Map<string, Observation> {
	const step = HEARTBEAT_MINUTES * 60_000;
	const start = Math.floor(now / step) * step;
	const out = new Map<string, Observation>();
	for (const o of list) {
		const ob = out.get(o.process) ?? { start, minutes: HEARTBEAT_MINUTES, count: 0, facets: { destination: {} } };
		ob.count += o.count;
		ob.facets!.destination![o.destination] = (ob.facets!.destination![o.destination] ?? 0) + o.count;
		out.set(o.process, ob);
	}
	return out;
}

export type OutboundAnswer = { ready: boolean; destinations: string[] };

/** What the host is told about one program: ready with its destinations, or abstaining. */
export function answerOf(p: Profile): OutboundAnswer {
	const dist = p.dist.destination;
	const other = shares(dist).find((s) => s.value === OTHER)?.share ?? 0;
	const ready = daysLearned(p) >= READY.days && facetTotal(dist) >= READY.events && other <= READY.otherShare;
	return { ready, destinations: ready ? Object.keys(dist ?? {}).filter((k) => k !== OTHER) : [] };
}

export type OutboundLearned = { profile: Profile; anomaly: { weight: number; value: string; severity: AnomalySeverity } | null };

/**
 * Learns one window for one program (pure). A new destination for a ready
 * profile is scored by the engine's novelty factor; a scoring window is
 * quarantined (kept out of the profile until it persists).
 */
export function learnWindow(profile: Profile | null, key: string, hostname: string, o: Observation, now: number): OutboundLearned {
	const p = profile ?? newProfile(HOST_SUBJECT, key, "host", hostname, now);
	const ready = answerOf(p).ready;
	const factor = ready ? noveltyFactor(p, o, "destination") : null;
	const scoring = !!factor && factor.weight >= 0.3;
	learn(p, o, now, scoring);
	return {
		profile: compact(p),
		anomaly: scoring && factor ? { weight: factor.weight, value: factor.value ?? "", severity: factor.weight >= 0.8 ? "critical" : factor.weight >= 0.5 ? "warning" : "info" } : null,
	};
}

// ------------------------------------------------------------------ store

type Host = { id: string; hostname: string; databaseConfigId: string };

/** Learns a heartbeat's outbound summary into the engine's profiles, and records the anomalies. Never throws. */
export async function learnHostOutbound(host: Host, organisationId: string, list: OutboundObservation[], now = new Date()): Promise<number> {
	if (!list.length) return 0;
	try {
		const prisma = (await import("@/lib/prisma")).default;
		const config = await prisma.databaseConfig.findUnique({ where: { id: host.databaseConfigId }, select: { projectId: true } });
		const projectId = config?.projectId ?? "";
		if (!projectId || !organisationId) return 0;
		const obs = observationsOf(list, now.getTime());
		const keys = [...obs.keys()].map((p) => subjectKey(host.id, p));
		const rows = await prisma.behaviorProfile.findMany({ where: { databaseConfigId: host.databaseConfigId, subjectKind: HOST_SUBJECT, subjectKey: { in: keys } }, select: { id: true, subjectKey: true, model: true } });
		const byKey = new Map(rows.map((r) => [r.subjectKey, r]));
		const anomalies: import("@/lib/behavior/traffic/learn").AnomalyCandidate[] = [];
		for (const [process, o] of obs) {
			const key = subjectKey(host.id, process);
			const row = byKey.get(key);
			const { profile, anomaly } = learnWindow(row ? parseProfile(row.model) : null, key, host.hostname, o, now.getTime());
			const data = { source: "host", app: host.hostname.slice(0, 128), model: profile as unknown as Prisma.InputJsonValue, volume: profile.volume, windows: profile.windows, firstEventAt: profile.firstAt ? new Date(profile.firstAt) : null, lastEventAt: profile.lastAt ? new Date(profile.lastAt) : null, learnedAt: now };
			const saved = await prisma.behaviorProfile.upsert({
				where: { databaseConfigId_subjectKind_subjectKey: { databaseConfigId: host.databaseConfigId, subjectKind: HOST_SUBJECT, subjectKey: key } },
				create: { organisationId, projectId, databaseConfigId: host.databaseConfigId, subjectKind: HOST_SUBJECT, subjectKey: key, ...data },
				update: data,
				select: { id: true },
			});
			if (anomaly) {
				anomalies.push({
					subjectKind: HOST_SUBJECT,
					subjectKey: key,
					app: host.hostname.slice(0, 128),
					source: "host",
					windowStart: o.start,
					windowEnd: o.start + o.minutes * 60_000,
					score: anomaly.weight,
					confidence: anomaly.weight,
					severity: anomaly.severity,
					factors: [{ kind: "new_destination", weight: anomaly.weight, value: anomaly.value, observed: o.count }],
					provenance: { profileId: saved.id, windowsLearned: profile.windows, daysLearned: daysLearned(profile), baseline: null, windowStart: o.start, windowEnd: o.start + o.minutes * 60_000, source: "host", confirmed: profile.feedback.confirmed, dismissed: profile.feedback.dismissed },
					observation: o,
					blockTarget: null,
				});
			}
		}
		if (anomalies.length) {
			const { recordAnomalies } = await import("@/lib/behavior/traffic/store");
			await recordAnomalies({ databaseConfigId: host.databaseConfigId, projectId, organisationId }, anomalies, now.getTime());
		}
		return obs.size;
	} catch {
		return 0;
	}
}

/** The engine's answer for every program of this host (absent: the host keeps its own baseline). */
export async function outboundProfilesFor(host: Pick<Host, "id" | "databaseConfigId">): Promise<Record<string, OutboundAnswer>> {
	const prisma = (await import("@/lib/prisma")).default;
	const rows = await prisma.behaviorProfile.findMany({ where: { databaseConfigId: host.databaseConfigId, subjectKind: HOST_SUBJECT, subjectKey: { startsWith: `${host.id}|` } }, select: { subjectKey: true, model: true }, take: 2000 });
	const out: Record<string, OutboundAnswer> = {};
	for (const r of rows) {
		const p = parseProfile(r.model);
		if (p) out[r.subjectKey.slice(host.id.length + 1)] = answerOf(p);
	}
	return out;
}
