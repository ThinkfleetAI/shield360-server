import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { compact, learn, parseProfile, type Observation, type Profile } from "@/lib/behavior/traffic/model";
import { labelReliability, relabel, type Discovery, type LabelEntry } from "@/lib/behavior/traffic/patterns";
import { subjectId } from "@/lib/behavior/traffic/observe";
import type { AnomalyCandidate, Env, LearnState, LearnStore, RecordedAnomaly, StoredProfile } from "@/lib/behavior/traffic/learn";
import {
	DAY_MS,
	MODEL_LIMITS,
	isSubjectKind,
	subjectLabel,
	type AnomalyStatus,
	type AnomalyTriage,
	type AnomalyView,
	type PatternLabel,
	type PatternView,
	type ProtectRecord,
	type RunStatus,
	type SubjectKind,
} from "@/lib/behavior/traffic/shared";

// SHIELD: behavior learning — Postgres persistence: profiles, anomalies,
// behaviors, each environment's learning state, and people's feedback. Every
// read and write names the environment (database config); an id from a
// request only ever matches inside it.

const toDate = (ms: number | null) => (ms ? new Date(ms) : null);
const ms = (d: Date | null | undefined) => (d ? d.getTime() : null);
/** A run is claimed for this long; a crashed worker's claim lapses. */
export const CLAIM_MS = 5 * 60_000;
/** A behavior not seen again for this long has ended (validTo is set). */
export const PATTERN_EXPIRY_MS = 7 * DAY_MS;

function parseGaps(raw: unknown): [number, number][] {
	return Array.isArray(raw) ? raw.filter((g): g is [number, number] => Array.isArray(g) && g.length === 2 && g.every((x) => typeof x === "number")) : [];
}

export async function getLearnState(databaseConfigId: string): Promise<LearnState & { runAt: number | null }> {
	const row = await prisma.behaviorLearnState.findUnique({ where: { databaseConfigId } });
	return {
		edgeUntil: ms(row?.edgeUntil),
		rollupUntil: ms(row?.rollupUntil),
		patternsAt: ms(row?.patternsAt),
		gaps: parseGaps(row?.gaps),
		status: row?.status && typeof row.status === "object" && !Array.isArray(row.status) ? (row.status as RunStatus["sources"]) : {},
		runAt: ms(row?.runAt),
	};
}

/** Claims the environment for one run; false when another worker has it. */
export async function claimLearning(databaseConfigId: string, now: number): Promise<boolean> {
	const { count } = await prisma.behaviorLearnState.updateMany({
		where: { databaseConfigId, OR: [{ runAt: null }, { runAt: { lte: new Date(now - CLAIM_MS) } }] },
		data: { runAt: new Date(now) },
	});
	if (count) return true;
	try {
		await prisma.behaviorLearnState.create({ data: { databaseConfigId, runAt: new Date(now) } });
		return true;
	} catch {
		return false;
	}
}

export async function releaseLearning(databaseConfigId: string): Promise<void> {
	await prisma.behaviorLearnState.updateMany({ where: { databaseConfigId }, data: { runAt: null } }).catch(() => undefined);
}

const toStored = (row: { id: string; model: Prisma.JsonValue }): StoredProfile | null => {
	const profile = parseProfile(row.model);
	return profile ? { id: row.id, profile } : null;
};

export const liveLearnStore: LearnStore = {
	state: (env) => getLearnState(env.databaseConfigId),
	async saveState(env, state, now) {
		const data = {
			edgeUntil: toDate(state.edgeUntil),
			rollupUntil: toDate(state.rollupUntil),
			patternsAt: toDate(state.patternsAt),
			gaps: state.gaps as unknown as Prisma.InputJsonValue,
			status: state.status as unknown as Prisma.InputJsonValue,
			runAt: null,
		};
		await prisma.behaviorLearnState.upsert({ where: { databaseConfigId: env.databaseConfigId }, create: { databaseConfigId: env.databaseConfigId, ...data }, update: data });
		void now;
	},
	async profiles(env, ids, allOfKinds) {
		const out = new Map<string, StoredProfile>();
		const keysByKind = new Map<SubjectKind, string[]>();
		for (const { kind, key } of ids) (keysByKind.get(kind) ?? keysByKind.set(kind, []).get(kind)!).push(key);
		const or: Prisma.BehaviorProfileWhereInput[] = [];
		for (const [kind, keys] of keysByKind) if (!allOfKinds.includes(kind)) or.push({ subjectKind: kind, subjectKey: { in: Array.from(new Set(keys)).slice(0, 5000) } });
		if (allOfKinds.length) or.push({ subjectKind: { in: allOfKinds } });
		if (!or.length) return out;
		const rows = await prisma.behaviorProfile.findMany({ where: { databaseConfigId: env.databaseConfigId, OR: or }, select: { id: true, model: true, subjectKind: true, subjectKey: true } });
		for (const row of rows) {
			const s = toStored(row);
			if (s && isSubjectKind(row.subjectKind)) out.set(subjectId(row.subjectKind, row.subjectKey), s);
		}
		return out;
	},
	async busiest(env, kind, limit) {
		const rows = await prisma.behaviorProfile.findMany({ where: { databaseConfigId: env.databaseConfigId, subjectKind: kind }, orderBy: { volume: "desc" }, take: limit, select: { id: true, model: true } });
		return rows.map(toStored).filter((s): s is StoredProfile => !!s);
	},
	async counts(env) {
		const rows = await prisma.behaviorProfile.groupBy({ by: ["subjectKind"], where: { databaseConfigId: env.databaseConfigId }, _count: { _all: true } });
		return Object.fromEntries(rows.map((r) => [r.subjectKind, r._count._all]));
	},
	async saveProfiles(env, profiles, now) {
		for (let i = 0; i < profiles.length; i += 50) {
			await prisma.$transaction(
				profiles.slice(i, i + 50).map((p) => {
					const data = {
						source: p.source,
						app: p.app,
						model: p as unknown as Prisma.InputJsonValue,
						volume: p.volume,
						windows: p.windows,
						firstEventAt: toDate(p.firstAt),
						lastEventAt: toDate(p.lastAt),
						learnedAt: new Date(now),
					};
					return prisma.behaviorProfile.upsert({
						where: { databaseConfigId_subjectKind_subjectKey: { databaseConfigId: env.databaseConfigId, subjectKind: p.kind, subjectKey: p.key } },
						create: { organisationId: env.organisationId, projectId: env.projectId, databaseConfigId: env.databaseConfigId, subjectKind: p.kind, subjectKey: p.key, ...data },
						update: data,
					});
				})
			);
		}
	},
	async evict(env, kind, keep) {
		const keepIds = await prisma.behaviorProfile.findMany({
			where: { databaseConfigId: env.databaseConfigId, subjectKind: kind },
			orderBy: [{ volume: "desc" }, { lastEventAt: "desc" }],
			take: keep,
			select: { id: true },
		});
		const { count } = await prisma.behaviorProfile.deleteMany({ where: { databaseConfigId: env.databaseConfigId, subjectKind: kind, id: { notIn: keepIds.map((r) => r.id) } } });
		return count;
	},
	recordAnomalies,
	savePatterns,
};

/**
 * Records anomalies. A window that continues an open anomaly of the same
 * subject (it starts where that one ends) extends it and keeps the higher
 * score; anything else is a new anomaly. Over the cap, the oldest closed
 * anomalies go first.
 */
export async function recordAnomalies(env: Env, list: AnomalyCandidate[], now: number): Promise<RecordedAnomaly[]> {
	const out: RecordedAnomaly[] = [];
	for (const a of list) {
		const open = await prisma.behaviorAnomaly.findFirst({
			where: { databaseConfigId: env.databaseConfigId, subjectKind: a.subjectKind, subjectKey: a.subjectKey, status: "open", windowEnd: { gte: new Date(a.windowStart) } },
			orderBy: { windowEnd: "desc" },
		});
		const common = {
			factors: a.factors as unknown as Prisma.InputJsonValue,
			provenance: a.provenance as unknown as Prisma.InputJsonValue,
			observation: a.observation as unknown as Prisma.InputJsonValue,
			blockTarget: a.blockTarget,
		};
		if (open) {
			const stronger = a.score >= open.score;
			await prisma.behaviorAnomaly.update({
				where: { id: open.id },
				data: {
					windowEnd: new Date(Math.max(a.windowEnd, open.windowEnd.getTime())),
					detectedAt: new Date(now),
					...(stronger ? { score: a.score, confidence: a.confidence, severity: a.severity, ...common } : {}),
				},
			});
			out.push({ ...a, id: open.id, created: false });
		} else {
			const row = await prisma.behaviorAnomaly.create({
				data: {
					organisationId: env.organisationId,
					projectId: env.projectId,
					databaseConfigId: env.databaseConfigId,
					subjectKind: a.subjectKind,
					subjectKey: a.subjectKey,
					app: a.app,
					windowStart: new Date(a.windowStart),
					windowEnd: new Date(a.windowEnd),
					detectedAt: new Date(now),
					score: a.score,
					confidence: a.confidence,
					severity: a.severity,
					...common,
				},
				select: { id: true },
			});
			out.push({ ...a, id: row.id, created: true });
		}
	}
	const total = await prisma.behaviorAnomaly.count({ where: { databaseConfigId: env.databaseConfigId } });
	if (total > MODEL_LIMITS.anomalies) {
		const old = await prisma.behaviorAnomaly.findMany({
			where: { databaseConfigId: env.databaseConfigId, status: { not: "open" } },
			orderBy: { windowEnd: "asc" },
			take: total - MODEL_LIMITS.anomalies,
			select: { id: true },
		});
		if (old.length) await prisma.behaviorAnomaly.deleteMany({ where: { id: { in: old.map((r) => r.id) } } });
	}
	return out;
}

/**
 * Discovered behaviors: a known signature is refreshed (its validTo cleared,
 * so a behavior that came back is current again), a new one is created with
 * validFrom now; behaviors not seen for PATTERN_EXPIRY_MS get validTo, which
 * keeps them in history but out of what is current. Labels are never touched.
 */
export async function savePatterns(env: Env, discoveries: Discovery[], now: number): Promise<void> {
	const existing = await prisma.behaviorPattern.findMany({ where: { databaseConfigId: env.databaseConfigId }, select: { id: true, signature: true, validTo: true } });
	const bySignature = new Map(existing.map((e) => [e.signature, e]));
	const at = new Date(now);
	for (const d of discoveries) {
		const data = { detail: d.detail as unknown as Prisma.InputJsonValue, support: d.support, confidence: d.confidence, lastConfirmedAt: at, app: d.app };
		const known = bySignature.get(d.signature);
		if (known) await prisma.behaviorPattern.update({ where: { id: known.id }, data: { ...data, ...(known.validTo ? { validTo: null, validFrom: at } : {}) } });
		else if (existing.length < MODEL_LIMITS.patterns) {
			await prisma.behaviorPattern.create({
				data: {
					organisationId: env.organisationId,
					projectId: env.projectId,
					databaseConfigId: env.databaseConfigId,
					signature: d.signature,
					kind: d.kind,
					subjectKind: d.subjectKind,
					subjectKey: d.subjectKey,
					validFrom: at,
					learnedAt: at,
					...data,
				},
			});
		}
	}
	await prisma.behaviorPattern.updateMany({
		where: { databaseConfigId: env.databaseConfigId, validTo: null, lastConfirmedAt: { lt: new Date(now - PATTERN_EXPIRY_MS) } },
		data: { validTo: at },
	});
}

// ------------------------------------------------------------------ reads

const asFactors = (v: Prisma.JsonValue) => (Array.isArray(v) ? (v as unknown as AnomalyView["factors"]) : []);

export function toAnomalyView(row: Prisma.BehaviorAnomalyGetPayload<object>): AnomalyView {
	const provenance = (row.provenance && typeof row.provenance === "object" && !Array.isArray(row.provenance) ? row.provenance : {}) as unknown as AnomalyView["provenance"];
	return {
		id: row.id,
		subjectKind: isSubjectKind(row.subjectKind) ? row.subjectKind : "app",
		subjectKey: row.subjectKey,
		app: row.app,
		label: subjectLabel(isSubjectKind(row.subjectKind) ? row.subjectKind : "app", row.subjectKey, row.app),
		windowStart: row.windowStart.toISOString(),
		windowEnd: row.windowEnd.toISOString(),
		detectedAt: row.detectedAt.toISOString(),
		score: row.score,
		confidence: row.confidence,
		severity: row.severity === "critical" || row.severity === "warning" ? row.severity : "info",
		status: row.status as AnomalyStatus,
		factors: asFactors(row.factors),
		provenance,
		blockTarget: row.blockTarget,
		protect: (row.protect as unknown as ProtectRecord | null) ?? null,
	};
}

export async function listAnomalies(databaseConfigId: string, opts: { statuses?: AnomalyStatus[]; since?: Date; until?: Date; limit?: number } = {}): Promise<AnomalyView[]> {
	const rows = await prisma.behaviorAnomaly.findMany({
		where: {
			databaseConfigId,
			...(opts.statuses ? { status: { in: opts.statuses } } : {}),
			...(opts.since || opts.until ? { windowEnd: { ...(opts.since ? { gte: opts.since } : {}) }, windowStart: { ...(opts.until ? { lt: opts.until } : {}) } } : {}),
		},
		orderBy: { windowEnd: "desc" },
		take: Math.min(opts.limit ?? 200, 500),
	});
	return rows.map(toAnomalyView);
}

export async function getAnomaly(databaseConfigId: string, id: string): Promise<AnomalyView | null> {
	const row = await prisma.behaviorAnomaly.findFirst({ where: { id, databaseConfigId } });
	return row ? toAnomalyView(row) : null;
}

export async function listProfiles(databaseConfigId: string, kinds: SubjectKind[], limit = 200): Promise<StoredProfile[]> {
	const rows = await prisma.behaviorProfile.findMany({ where: { databaseConfigId, subjectKind: { in: kinds } }, orderBy: { volume: "desc" }, take: limit, select: { id: true, model: true } });
	return rows.map(toStored).filter((s): s is StoredProfile => !!s);
}

export async function getProfile(databaseConfigId: string, kind: SubjectKind, key: string): Promise<StoredProfile | null> {
	const row = await prisma.behaviorProfile.findUnique({ where: { databaseConfigId_subjectKind_subjectKey: { databaseConfigId, subjectKind: kind, subjectKey: key } }, select: { id: true, model: true } });
	return row ? toStored(row) : null;
}

export async function getProfileById(databaseConfigId: string, id: string): Promise<StoredProfile | null> {
	const row = await prisma.behaviorProfile.findFirst({ where: { id, databaseConfigId }, select: { id: true, model: true } });
	return row ? toStored(row) : null;
}

const asHistory = (v: Prisma.JsonValue): LabelEntry[] => (Array.isArray(v) ? (v as unknown as LabelEntry[]) : []);

export async function listPatterns(databaseConfigId: string, opts: { current?: boolean; limit?: number } = {}): Promise<PatternView[]> {
	const rows = await prisma.behaviorPattern.findMany({
		where: { databaseConfigId, ...(opts.current === false ? {} : { validTo: null }) },
		orderBy: [{ confidence: "desc" }],
		take: Math.min(opts.limit ?? 100, MODEL_LIMITS.patterns),
	});
	// Reliability per subject from its labels (MemMesh's Beta posterior).
	const tally = new Map<string, { e: number; u: number }>();
	for (const r of rows) {
		const t = tally.get(`${r.subjectKind}|${r.subjectKey}`) ?? { e: 0, u: 0 };
		if (r.label === "expected") t.e++;
		if (r.label === "unexpected") t.u++;
		tally.set(`${r.subjectKind}|${r.subjectKey}`, t);
	}
	return rows.map((r) => {
		const t = tally.get(`${r.subjectKind}|${r.subjectKey}`) ?? { e: 0, u: 0 };
		return {
			id: r.id,
			kind: r.kind as PatternView["kind"],
			subjectKind: isSubjectKind(r.subjectKind) ? r.subjectKind : "app",
			subjectKey: r.subjectKey,
			app: r.app,
			label: subjectLabel(isSubjectKind(r.subjectKind) ? r.subjectKind : "app", r.subjectKey, r.app),
			detail: r.detail as unknown as PatternView["detail"],
			support: r.support,
			confidence: r.confidence,
			reliability: labelReliability(t.e, t.u),
			tag: r.label as PatternLabel,
			validFrom: r.validFrom.toISOString(),
			validTo: r.validTo ? r.validTo.toISOString() : null,
			learnedAt: r.learnedAt.toISOString(),
			labeledAt: r.labeledAt ? r.labeledAt.toISOString() : null,
		};
	});
}

// --------------------------------------------------------------- feedback

/**
 * A person's triage of an anomaly, and what it teaches the model:
 *
 *   expected        a false alarm: the subject's dismissed count rises (its
 *                   future confidence falls) and the quarantined window is
 *                   learned after all, so the same traffic is normal next time
 *   investigating   a true alarm: the confirmed count rises
 *   resolved, open  no change to the model
 *
 * Feedback counts once per anomaly: moving it between states does not count
 * it again. Returns the anomaly before and after, or null when it is not in
 * this environment.
 */
export async function triageAnomaly(databaseConfigId: string, id: string, status: AnomalyTriage | "blocked", userId: string, now = Date.now()): Promise<{ before: AnomalyView; after: AnomalyView } | null> {
	const row = await prisma.behaviorAnomaly.findFirst({ where: { id, databaseConfigId } });
	if (!row) return null;
	const before = toAnomalyView(row);
	const updated = await prisma.behaviorAnomaly.update({ where: { id: row.id }, data: { status, statusChangedAt: new Date(now), statusByUserId: userId } });
	const wasJudged = row.status === "expected" || row.status === "investigating" || row.status === "blocked";
	const judgement = status === "expected" ? "dismissed" : status === "investigating" || status === "blocked" ? "confirmed" : null;
	if (judgement && !wasJudged && isSubjectKind(row.subjectKind)) {
		const stored = await getProfile(databaseConfigId, row.subjectKind, row.subjectKey);
		if (stored) {
			const p: Profile = stored.profile;
			p.feedback[judgement]++;
			if (judgement === "dismissed") replayExpected(p, row.observation, now);
			await prisma.behaviorProfile.update({ where: { id: stored.id }, data: { model: compact(p) as unknown as Prisma.InputJsonValue, volume: p.volume, windows: p.windows } });
		}
	}
	return { before, after: toAnomalyView(updated) };
}

/** Learns a window people said was normal (it was quarantined when it scored). */
export function replayExpected(p: Profile, raw: unknown, now: number) {
	const o = raw as Observation;
	if (!o || typeof o !== "object" || typeof o.start !== "number" || typeof o.minutes !== "number" || typeof o.count !== "number") return;
	learn(p, { start: o.start, minutes: o.minutes, count: o.count, facets: o.facets, sequences: o.sequences }, now);
}

export async function recordProtect(databaseConfigId: string, id: string, protect: ProtectRecord, status?: AnomalyStatus): Promise<void> {
	await prisma.behaviorAnomaly.updateMany({ where: { id, databaseConfigId }, data: { protect: protect as unknown as Prisma.InputJsonValue, ...(status ? { status } : {}) } });
}

/** A label for a behavior; the previous one is closed in its history (bi-temporal). */
export async function labelPattern(databaseConfigId: string, id: string, label: PatternLabel, userId: string, now = Date.now()): Promise<{ before: PatternLabel; after: PatternView } | null> {
	const row = await prisma.behaviorPattern.findFirst({ where: { id, databaseConfigId } });
	if (!row) return null;
	const at = new Date(now).toISOString();
	await prisma.behaviorPattern.update({
		where: { id: row.id },
		data: { label, labeledAt: new Date(now), labeledByUserId: userId, labelHistory: relabel(asHistory(row.labelHistory), label, at, userId) as unknown as Prisma.InputJsonValue },
	});
	const after = (await listPatterns(databaseConfigId, { current: false, limit: MODEL_LIMITS.patterns })).find((p) => p.id === id);
	return after ? { before: row.label as PatternLabel, after } : null;
}

export async function getAutoAct(organisationId: string): Promise<boolean> {
	const row = await prisma.behaviorProtectSettings.findUnique({ where: { organisationId } });
	return row?.autoAct ?? false;
}

export async function setAutoAct(organisationId: string, autoAct: boolean, userId: string): Promise<boolean> {
	const row = await prisma.behaviorProtectSettings.upsert({ where: { organisationId }, create: { organisationId, autoAct, updatedByUserId: userId }, update: { autoAct, updatedByUserId: userId } });
	return row.autoAct;
}
