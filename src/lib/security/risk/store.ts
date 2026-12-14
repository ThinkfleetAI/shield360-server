import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import type { Environment } from "@/lib/platform/response-rules/store";
import { alertSignals, caseSignals, RISK_ALERT_PREFIXES, responseSignals } from "./signals";
import { isEntityType, LOOKBACK_DAYS, RISK_LIMITS, riskBand, scoreEntities, type EntityScore, type EntityType, type RiskFactor, type RiskSignal, type RiskView } from "./score";

// SHIELD: risk scoring — one pass per environment: read the last
// LOOKBACK_DAYS of signals (each read bounded), score every entity, keep the
// riskiest entitiesKept, and tell the playbooks about each score that rose
// over a threshold. Reads are PostgreSQL only (alerts, response actions,
// cases): no ClickHouse, so a pass costs prod's small ClickHouse nothing.

const DAY_MS = 86_400_000;

export type ScoreDeps = {
	/** Called with each entity whose score rose since the last pass; never throws. */
	onScore?: (env: Environment, entity: EntityScore, previous: number) => Promise<void>;
};

/** The signals of the last `days` days, and whether any read hit its cap (so older days may be missing some). */
export async function readSignalsWithCap(env: Environment, now: Date, days: number = LOOKBACK_DAYS): Promise<{ signals: RiskSignal[]; partial: boolean }> {
	const since = new Date(now.getTime() - days * DAY_MS);
	const [alerts, actions, cases] = await Promise.all([
		prisma.alertEvent.findMany({
			where: {
				organisationId: env.organisationId,
				firedAt: { gte: since },
				AND: [{ OR: [{ databaseConfigId: env.databaseConfigId }, { databaseConfigId: null, projectId: env.projectId }] }, { OR: RISK_ALERT_PREFIXES.map((p) => ({ kind: { startsWith: p } })) }],
			},
			select: { id: true, title: true, kind: true, severity: true, firedAt: true, attributes: true },
			orderBy: { firedAt: "desc" },
			take: RISK_LIMITS.signalsRead,
		}),
		prisma.responseAction.findMany({
			where: { databaseConfigId: env.databaseConfigId, createdAt: { gte: since }, targetKind: "client_ip" },
			select: { id: true, ruleId: true, ruleName: true, targetKind: true, target: true, trigger: true, outcome: true, createdAt: true },
			orderBy: { createdAt: "desc" },
			take: RISK_LIMITS.signalsRead,
		}),
		prisma.securityCase.findMany({
			where: { databaseConfigId: env.databaseConfigId, status: { in: ["new", "investigating", "escalated"] }, subjectType: "person", updatedAt: { gte: since } },
			select: { id: true, subjectType: true, subjectHash: true, severity: true, createdAt: true, updatedAt: true },
			take: 1000,
		}),
	]);
	const m = getMessage();
	return {
		signals: [...alertSignals(alerts), ...responseSignals(actions), ...caseSignals(cases, (hash) => m.RISK_PERSON_LABEL(hash.slice(0, 6)))],
		partial: alerts.length >= RISK_LIMITS.signalsRead || actions.length >= RISK_LIMITS.signalsRead || cases.length >= 1000,
	};
}

export async function readSignals(env: Environment, now: Date, days: number = LOOKBACK_DAYS): Promise<RiskSignal[]> {
	return (await readSignalsWithCap(env, now, days)).signals;
}

/** Scores the environment, saves the riskiest, drops the rest; returns them. */
export async function scoreEnvironment(env: Environment, now: Date, deps: ScoreDeps = {}): Promise<EntityScore[]> {
	const scores = scoreEntities(await readSignals(env, now), now).slice(0, RISK_LIMITS.entitiesKept);
	const previous = await prisma.securityEntityRisk.findMany({ where: { databaseConfigId: env.databaseConfigId }, select: { id: true, entityType: true, entityKey: true, score: true }, take: RISK_LIMITS.entitiesKept * 2 });
	const before = new Map(previous.map((p) => [`${p.entityType}|${p.entityKey}`, p]));
	const kept = new Set<string>();
	for (const s of scores) {
		const key = `${s.entityType}|${s.entityKey}`;
		kept.add(key);
		const prior = before.get(key)?.score ?? 0;
		await prisma.securityEntityRisk.upsert({
			where: { databaseConfigId_entityType_entityKey: { databaseConfigId: env.databaseConfigId, entityType: s.entityType, entityKey: s.entityKey } },
			create: { databaseConfigId: env.databaseConfigId, entityType: s.entityType, entityKey: s.entityKey, label: s.label.slice(0, 200), score: s.score, factors: s.factors as unknown as Prisma.InputJsonValue, computedAt: now, peakScore: s.score },
			update: { label: s.label.slice(0, 200), score: s.score, factors: s.factors as unknown as Prisma.InputJsonValue, computedAt: now },
		});
		if (s.score > prior && deps.onScore) await deps.onScore(env, s, prior).catch(() => undefined);
	}
	const gone = previous.filter((p) => !kept.has(`${p.entityType}|${p.entityKey}`)).map((p) => p.id);
	if (gone.length) await prisma.securityEntityRisk.deleteMany({ where: { databaseConfigId: env.databaseConfigId, id: { in: gone } } });
	return scores;
}

const readFactors = (v: unknown): RiskFactor[] =>
	Array.isArray(v) ? (v.filter((f) => f && typeof f === "object" && typeof (f as RiskFactor).category === "string") as RiskFactor[]).slice(0, 10) : [];

/** The riskiest entities, optionally of one type. */
export async function riskView(databaseConfigId: string, type?: EntityType | null, take: number = RISK_LIMITS.listed): Promise<RiskView> {
	const rows = await prisma.securityEntityRisk.findMany({
		where: { databaseConfigId, ...(type ? { entityType: type } : {}) },
		orderBy: [{ score: "desc" }, { label: "asc" }],
		take: Math.max(1, Math.min(RISK_LIMITS.entitiesKept, take)),
	});
	const entities = rows
		.filter((r) => isEntityType(r.entityType))
		.map((r) => ({ entityType: r.entityType as EntityType, entityKey: r.entityKey, label: r.label, score: r.score, factors: readFactors(r.factors), computedAt: r.computedAt.toISOString() }));
	return {
		entities,
		counts: { high: entities.filter((e) => riskBand(e.score) === "high").length, medium: entities.filter((e) => riskBand(e.score) === "medium").length, total: entities.length },
		computedAt: rows.length ? rows.reduce((a, r) => (r.computedAt > a ? r.computedAt : a), rows[0].computedAt).toISOString() : null,
	};
}

/** One entity's score, for an entity panel. Null when it has none. */
export async function entityRisk(databaseConfigId: string, type: EntityType, key: string) {
	const row = await prisma.securityEntityRisk.findUnique({ where: { databaseConfigId_entityType_entityKey: { databaseConfigId, entityType: type, entityKey: key.slice(0, 200) } } });
	return row ? { entityType: type, entityKey: row.entityKey, label: row.label, score: row.score, factors: readFactors(row.factors), computedAt: row.computedAt.toISOString() } : null;
}
