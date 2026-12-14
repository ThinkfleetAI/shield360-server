import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import type { Environment } from "@/lib/platform/response-rules/store";
import { appSecurityHref } from "@/lib/application-security/shared";
import { isSecurityEventId, securityEventHref } from "@/lib/security/event-replay/shared";
import { responseRuleHref } from "@/lib/security/rules/view";
import { DRILL_LIMITS } from "./breakdown";
import { maskAddresses, maskRecord } from "./evidence";
import { entitiesOfAlert, isSecurityKind, RISK_ALERT_PREFIXES } from "./signals";
import { basePoints, clientNetworkOf, decayFactor, HALF_LIFE_HOURS, LOOKBACK_DAYS, type EntityType, type RiskCategory, type Severity, type SignalSource } from "./score";

// SHIELD: risk drill-down — one item behind a risk score (an alert, an
// automatic response, or a case), down to its raw record: why it counts, the
// evidence, the assets it is about (each with its own score), its timeline,
// the related items around it and what to do next. Reads are PostgreSQL only,
// by id within the caller's environment (another environment's id is a
// miss), and bounded. The record is masked (evidence.ts): no credentials, and
// client addresses as networks unless the viewer may see addresses. A case's
// title, description and comments stay on the case page, which has its own
// access rules; here a case is its severity, status and steps.

const DAY_MS = 86_400_000;

export type ItemLinkKind = "event_replay" | "case" | "actor" | "app" | "response_rule" | "alert_link" | "app_detections" | "app_vulnerabilities" | "rasp";
export type ItemLink = { kind: ItemLinkKind; href: string; label?: string };
export type TimelineStep = { at: string; what: "fired" | "last_seen" | "acknowledged" | "resolved" | "created" | "updated" | "expires" | "sla_due" | "case_step"; detail?: string };
export type RelatedItem = { source: SignalSource; id: string; kind: string; title: string; severity: string | null; at: string };
export type ItemEntity = { entityType: EntityType; entityKey: string; label: string; score: number | null };

export type RiskItemDetail = {
	source: SignalSource;
	id: string;
	kind: string;
	title: string;
	category: RiskCategory;
	severity: string | null;
	status: string | null;
	at: string;
	points: { base: number; remaining: number; halfLives: number; agesOutAt: string; counts: boolean };
	summary: string | null;
	entities: ItemEntity[];
	timeline: TimelineStep[];
	related: RelatedItem[];
	links: ItemLink[];
	record: unknown;
};

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const round1 = (n: number) => Math.round(n * 10) / 10;
const asSeverity = (s: string): Severity => (s === "critical" || s === "warning" ? s : "info");
const CASE_SEVERITY: Record<string, Severity> = { critical: "critical", high: "critical", medium: "warning", low: "info" };

function points(category: RiskCategory, severity: Severity | undefined, confidence: number | undefined, at: Date, now: Date) {
	const base = basePoints({ category, severity, confidence });
	const age = now.getTime() - at.getTime();
	return {
		base,
		remaining: round1(base * decayFactor(age)),
		halfLives: round1(Math.max(0, age) / (HALF_LIFE_HOURS * 3_600_000)),
		agesOutAt: new Date(at.getTime() + LOOKBACK_DAYS * DAY_MS).toISOString(),
		counts: decayFactor(age) > 0,
	};
}

function categoryOfAlert(kind: string): RiskCategory {
	if (kind === "threat_intel.match") return "ioc_match";
	if (kind.startsWith("behavior.")) return "anomaly";
	if (kind.startsWith("policy.") || kind.startsWith("guard.") || kind === "models.unapproved_use") return "policy_violation";
	return "detection";
}

async function scoresOf(databaseConfigId: string, entities: Omit<ItemEntity, "score">[]): Promise<ItemEntity[]> {
	if (!entities.length) return [];
	const rows = await prisma.securityEntityRisk.findMany({
		where: { databaseConfigId, OR: entities.map((e) => ({ entityType: e.entityType, entityKey: e.entityKey })) },
		select: { entityType: true, entityKey: true, score: true },
		take: entities.length,
	});
	const by = new Map(rows.map((r) => [`${r.entityType}|${r.entityKey}`, r.score]));
	return entities.map((e) => ({ ...e, score: by.get(`${e.entityType}|${e.entityKey}`) ?? null }));
}

function entityLinks(entities: ItemEntity[]): ItemLink[] {
	const out: ItemLink[] = [];
	for (const e of entities) {
		if (e.entityType === "client_network") out.push({ kind: "actor", href: `/security/investigate?network=${encodeURIComponent(e.entityKey)}`, label: e.label });
		else if (e.entityType === "agent") out.push({ kind: "actor", href: `/security/investigate?agent=${encodeURIComponent(e.entityKey)}`, label: e.label });
		else if (e.entityType === "app") out.push({ kind: "app", href: appSecurityHref(e.entityKey), label: e.label });
	}
	return out;
}

async function alertItem(env: Environment, id: string, canSeeAddresses: boolean, now: Date): Promise<RiskItemDetail | null> {
	const row = await prisma.alertEvent.findFirst({
		where: { id, organisationId: env.organisationId, OR: [{ databaseConfigId: env.databaseConfigId }, { databaseConfigId: null, projectId: env.projectId }] },
	});
	if (!row || row.kind.startsWith("response_rule.") || !isSecurityKind(row.kind)) return null;
	const attrs = isObject(row.attributes) ? row.attributes : {};
	const category = categoryOfAlert(row.kind);
	const confidence = typeof attrs.confidence === "number" ? attrs.confidence : undefined;
	const entities = await scoresOf(env.databaseConfigId, entitiesOfAlert(row.attributes));

	// Related: the same kind about the same assets in the lookback, newest first (bounded read, filtered here).
	const since = new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS);
	const nearby = await prisma.alertEvent.findMany({
		where: {
			organisationId: env.organisationId,
			firedAt: { gte: since },
			id: { not: row.id },
			AND: [{ OR: [{ databaseConfigId: env.databaseConfigId }, { databaseConfigId: null, projectId: env.projectId }] }, { OR: RISK_ALERT_PREFIXES.map((p) => ({ kind: { startsWith: p } })) }],
		},
		select: { id: true, kind: true, title: true, severity: true, firedAt: true, attributes: true },
		orderBy: { firedAt: "desc" },
		take: 500,
	});
	const mine = new Set(entities.map((e) => `${e.entityType}|${e.entityKey}`));
	const related: RelatedItem[] = nearby
		.filter((r) => isSecurityKind(r.kind) && !r.kind.startsWith("response_rule.") && entitiesOfAlert(r.attributes).some((e) => mine.has(`${e.entityType}|${e.entityKey}`)))
		.slice(0, DRILL_LIMITS.related)
		.map((r) => ({ source: "alert", id: r.id, kind: r.kind, title: canSeeAddresses ? r.title : maskAddresses(r.title), severity: r.severity, at: r.firedAt.toISOString() }));

	const links: ItemLink[] = [];
	const eventId = typeof attrs.eventId === "string" ? attrs.eventId.toLowerCase() : "";
	if (isSecurityEventId(eventId)) {
		const source = row.kind.startsWith("ai_security.") ? "ai_security" : "rasp";
		links.push({ kind: "event_replay", href: securityEventHref(source, eventId, { app: typeof attrs.app === "string" ? attrs.app : undefined, at: row.firedAt.toISOString() }) });
	}
	if (row.link && row.link.startsWith("/") && !row.link.startsWith("//")) links.push({ kind: "alert_link", href: row.link });
	links.push(...entityLinks(entities));

	const timeline: TimelineStep[] = [{ at: row.firedAt.toISOString(), what: "fired" }];
	if (row.lastSeenAt.getTime() !== row.firedAt.getTime()) timeline.push({ at: row.lastSeenAt.toISOString(), what: "last_seen", detail: String(row.occurrences) });
	if (row.acknowledgedAt) timeline.push({ at: row.acknowledgedAt.toISOString(), what: "acknowledged" });
	if (row.resolvedAt) timeline.push({ at: row.resolvedAt.toISOString(), what: "resolved" });

	const opts = { addresses: canSeeAddresses };
	return {
		source: "alert",
		id: row.id,
		kind: row.kind,
		title: canSeeAddresses ? row.title : maskAddresses(row.title),
		category,
		severity: row.severity,
		status: row.status,
		at: row.firedAt.toISOString(),
		points: points(category, asSeverity(row.severity), confidence, row.firedAt, now),
		summary: row.body ? (maskRecord(row.body, opts) as string) : null,
		entities,
		timeline: timeline.sort((a, b) => a.at.localeCompare(b.at)),
		related,
		links,
		record: maskRecord(
			{ id: row.id, kind: row.kind, severity: row.severity, status: row.status, title: row.title, body: row.body, firedAt: row.firedAt, lastSeenAt: row.lastSeenAt, occurrences: row.occurrences, value: row.value, ruleId: row.ruleId, attributes: attrs },
			opts
		),
	};
}

async function responseItem(env: Environment, id: string, canSeeAddresses: boolean, now: Date): Promise<RiskItemDetail | null> {
	const row = await prisma.responseAction.findFirst({ where: { id, databaseConfigId: env.databaseConfigId } });
	if (!row || row.targetKind !== "client_ip") return null;
	const net = clientNetworkOf(row.target);
	const entities = net ? await scoresOf(env.databaseConfigId, [{ entityType: "client_network", entityKey: net, label: net }]) : [];
	const category: RiskCategory = row.trigger === "auth_failures" ? "auth_failure" : "containment";
	const since = new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS);
	const nearby = await prisma.responseAction.findMany({
		where: { databaseConfigId: env.databaseConfigId, createdAt: { gte: since }, targetKind: "client_ip", id: { not: row.id } },
		select: { id: true, ruleName: true, trigger: true, target: true, outcome: true, createdAt: true },
		orderBy: { createdAt: "desc" },
		take: 500,
	});
	const related: RelatedItem[] = nearby
		.filter((r) => net && clientNetworkOf(r.target) === net)
		.slice(0, DRILL_LIMITS.related)
		.map((r) => ({ source: "response_action", id: r.id, kind: r.trigger, title: r.ruleName || r.trigger, severity: null, at: r.createdAt.toISOString() }));
	const timeline: TimelineStep[] = [{ at: row.createdAt.toISOString(), what: "created", detail: row.outcome }];
	if (row.expiresAt) timeline.push({ at: row.expiresAt.toISOString(), what: "expires" });
	const opts = { addresses: canSeeAddresses };
	return {
		source: "response_action",
		id: row.id,
		kind: row.trigger,
		title: row.ruleName || row.trigger,
		category,
		severity: null,
		status: row.outcome,
		at: row.createdAt.toISOString(),
		points: points(category, undefined, undefined, row.createdAt, now),
		summary: row.reason ? (maskRecord(row.reason, opts) as string) : null,
		entities,
		timeline,
		related,
		links: [{ kind: "response_rule", href: responseRuleHref(row.ruleId) }, ...entityLinks(entities)],
		record: maskRecord(
			{
				id: row.id,
				ruleName: row.ruleName,
				target: canSeeAddresses ? row.target : (net ?? "[redacted]"),
				trigger: row.trigger,
				observed: row.observed,
				threshold: row.threshold,
				windowSeconds: row.windowSeconds,
				intended: row.intended,
				mode: row.mode,
				outcome: row.outcome,
				reason: row.reason,
				ttlMinutes: row.ttlMinutes,
				createdAt: row.createdAt,
				expiresAt: row.expiresAt,
				summary: row.summary,
			},
			opts
		),
	};
}

async function caseItem(env: Environment, id: string, now: Date): Promise<RiskItemDetail | null> {
	const row = await prisma.securityCase.findFirst({
		where: { id, databaseConfigId: env.databaseConfigId },
		select: { id: true, severity: true, status: true, source: true, subjectType: true, subjectHash: true, riskScore: true, slaDueAt: true, createdAt: true, updatedAt: true },
	});
	if (!row) return null;
	const m = getMessage();
	const person = row.subjectType === "person" && row.subjectHash && /^[0-9a-f]{16,64}$/.test(row.subjectHash) ? row.subjectHash : null;
	const entities = person ? await scoresOf(env.databaseConfigId, [{ entityType: "person", entityKey: person, label: m.RISK_PERSON_LABEL(person.slice(0, 6)) }]) : [];
	const steps = await prisma.securityCaseEvent.findMany({
		where: { caseId: row.id, databaseConfigId: env.databaseConfigId },
		select: { action: true, fromStatus: true, toStatus: true, createdAt: true },
		orderBy: { createdAt: "asc" },
		take: 50,
	});
	const at = row.updatedAt > row.createdAt ? row.updatedAt : row.createdAt;
	const timeline: TimelineStep[] = (
		[
		{ at: row.createdAt.toISOString(), what: "created" },
		...steps.map((s) => ({ at: s.createdAt.toISOString(), what: "case_step" as const, detail: [s.action, s.fromStatus && s.toStatus ? `${s.fromStatus} → ${s.toStatus}` : ""].filter(Boolean).join(" · ") })),
		{ at: row.slaDueAt.toISOString(), what: "sla_due" },
		] as TimelineStep[]
	).sort((a, b) => a.at.localeCompare(b.at));
	const open = ["new", "investigating", "escalated"].includes(row.status);
	const p = points("case", CASE_SEVERITY[row.severity] ?? "info", undefined, at, now);
	return {
		source: "case",
		id: row.id,
		kind: "case",
		title: "",
		category: "case",
		severity: row.severity,
		status: row.status,
		at: at.toISOString(),
		points: open ? p : { ...p, remaining: 0, counts: false },
		summary: null,
		entities,
		timeline,
		related: [],
		links: [{ kind: "case", href: `/cases?case=${encodeURIComponent(row.id)}` }],
		record: { id: row.id, severity: row.severity, status: row.status, source: row.source, subjectType: row.subjectType, riskScore: row.riskScore, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(), slaDueAt: row.slaDueAt.toISOString() },
	};
}

/** One item by source and id, in the caller's environment; null when it is not there. */
export async function riskItem(env: Environment, source: SignalSource, id: string, opts: { canSeeAddresses: boolean }, now = new Date()): Promise<RiskItemDetail | null> {
	if (source === "alert") return alertItem(env, id, opts.canSeeAddresses, now);
	if (source === "response_action") return responseItem(env, id, opts.canSeeAddresses, now);
	return caseItem(env, id, now);
}
