// SHIELD: the review queue — sampling, reviewing and what reviews teach.
//
// A sampling policy picks a share of the environment's AI interactions (the
// AI spans in its traces) or guard decisions for a person to review: a
// deterministic hash of each event's id against the policy's rate, so a run
// repeated over the same events picks the same ones, at most `maxPerRun` a
// run, once a day (with the detection scan) or on demand.
//
// What is kept is a reference and metadata: the model, service or tool, the
// category and outcome, token counts, and who it was (sealed, subjects.ts).
// Content is never copied. Where the organisation stores prompts and
// responses (Data retention, storeContent) the item says so, and a reviewer
// who may also read requests opens the content from telemetry at review time
// — an access the audit log records. Where it does not, the review is of the
// metadata alone.
//
// A review's outcome (compliant, violation, false positive) is kept on the
// item; a violation may open a case. Outcomes per policy, and how cases a
// detection rule opened were closed, are the tuning statistics.

import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { connectorDataCollector } from "@/lib/platform/common";
import { ch, readCollector } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { isValidTenantId, tenantPredicate } from "@/lib/platform/collector/tenant";
import { GUARD_CATEGORY_SQL, GUARD_OUTCOME_SQL } from "@/lib/platform/detections/signals";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { contentPolicyFor } from "@/lib/platform/retention/store";
import { redactSecrets } from "@/lib/platform/analyst/privacy";
import { consoleLog } from "@/utils/log";
import type { ReviewDecision, SamplingPolicyInput } from "./input";
import { createCaseFromReview, type Refusal } from "./records";
import { sealSubject, unsealSubject } from "./subjects";
import {
	REVIEW_LIMITS,
	aliasOf,
	isReviewOutcome,
	isReviewSource,
	isSubjectType,
	type CaseView,
	type ContentResult,
	type QueueEntry,
	type ReviewItemFacts,
	type ReviewItemView,
	type ReviewSource,
	type SamplingFilters,
	type SamplingPolicyView,
	type TuningRow,
} from "./types";
import { isBreached, severityFromLevel, sortQueue, tuningStats, type TuningInput } from "./workflow";

const HOUR_MS = 3_600_000;
/** How often a policy samples by itself. */
export const SAMPLING_INTERVAL_HOURS = 24;
/** Policies one scheduled run samples at most. */
export const MAX_POLICIES_PER_RUN = 50;

const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const num = (v: unknown) => {
	const n = Number(v);
	return Number.isFinite(n) ? n : 0;
};

// ---------------------------------------------------------------- policies

type PolicyRow = {
	id: string;
	databaseConfigId: string;
	name: string;
	enabled: boolean;
	source: string;
	ratePerTenThousand: number;
	maxPerRun: number;
	slaHours: number;
	filters: unknown;
	lastRunAt: Date | null;
	nextRunAt: Date | null;
	createdAt: Date;
	updatedAt: Date;
};

const POLICY_SELECT = { id: true, databaseConfigId: true, name: true, enabled: true, source: true, ratePerTenThousand: true, maxPerRun: true, slaHours: true, filters: true, lastRunAt: true, nextRunAt: true, createdAt: true, updatedAt: true } as const;

function toPolicyView(row: PolicyRow): SamplingPolicyView {
	return {
		id: row.id,
		name: row.name,
		enabled: row.enabled,
		source: isReviewSource(row.source) ? row.source : "interactions",
		ratePerTenThousand: row.ratePerTenThousand,
		maxPerRun: row.maxPerRun,
		slaHours: row.slaHours,
		filters: record(row.filters) as SamplingFilters,
		lastRunAt: row.lastRunAt ? row.lastRunAt.toISOString() : null,
		nextRunAt: row.nextRunAt ? row.nextRunAt.toISOString() : null,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

export async function listPolicies(tenantId: string): Promise<SamplingPolicyView[]> {
	const rows = (await prisma.reviewSamplingPolicy.findMany({ where: { databaseConfigId: tenantId }, select: POLICY_SELECT, orderBy: { createdAt: "asc" }, take: REVIEW_LIMITS.policiesPerConfig })) as PolicyRow[];
	return rows.map(toPolicyView);
}

export async function createPolicy(tenantId: string, input: SamplingPolicyInput, userId: string, now = new Date()): Promise<[Refusal | null, SamplingPolicyView | null]> {
	const m = getMessage();
	const count = await prisma.reviewSamplingPolicy.count({ where: { databaseConfigId: tenantId } });
	if (count >= REVIEW_LIMITS.policiesPerConfig) return [{ err: m.REVIEW_POLICY_LIMIT(REVIEW_LIMITS.policiesPerConfig), status: 409 }, null];
	const row = (await prisma.reviewSamplingPolicy.create({
		data: { databaseConfigId: tenantId, ...input, filters: input.filters as object, nextRunAt: input.enabled ? now : null, createdByUserId: userId, updatedByUserId: userId },
		select: POLICY_SELECT,
	})) as PolicyRow;
	return [null, toPolicyView(row)];
}

export async function readPolicyInput(tenantId: string, id: string): Promise<SamplingPolicyInput | null> {
	const row = (await prisma.reviewSamplingPolicy.findFirst({ where: { id, databaseConfigId: tenantId }, select: POLICY_SELECT })) as PolicyRow | null;
	if (!row) return null;
	const v = toPolicyView(row);
	return { name: v.name, enabled: v.enabled, source: v.source, ratePerTenThousand: v.ratePerTenThousand, maxPerRun: v.maxPerRun, slaHours: v.slaHours, filters: v.filters };
}

export async function updatePolicy(tenantId: string, id: string, input: SamplingPolicyInput, userId: string, now = new Date()): Promise<[Refusal | null, SamplingPolicyView | null]> {
	const m = getMessage();
	const before = (await prisma.reviewSamplingPolicy.findFirst({ where: { id, databaseConfigId: tenantId }, select: POLICY_SELECT })) as PolicyRow | null;
	if (!before) return [{ err: m.REVIEW_POLICY_NOT_FOUND, status: 404 }, null];
	const nextRunAt = input.enabled ? before.nextRunAt ?? now : null;
	await prisma.reviewSamplingPolicy.updateMany({ where: { id, databaseConfigId: tenantId }, data: { ...input, filters: input.filters as object, nextRunAt, updatedByUserId: userId } });
	const row = (await prisma.reviewSamplingPolicy.findFirst({ where: { id, databaseConfigId: tenantId }, select: POLICY_SELECT })) as PolicyRow | null;
	return [null, row ? toPolicyView(row) : null];
}

/** Removes a policy. Its items stay, with their reviews; they lose the link. */
export async function deletePolicy(tenantId: string, id: string): Promise<boolean> {
	const { count } = await prisma.reviewSamplingPolicy.deleteMany({ where: { id, databaseConfigId: tenantId } });
	return count === 1;
}

// ---------------------------------------------------------------- sampling

const FILTER = /^[A-Za-z0-9_.:@/ -]{1,120}$/;
const safe = (v: string | undefined) => (v && FILTER.test(v) ? esc(v) : null);

/** The query that samples AI interactions (AI spans) from the environment's own traces. */
export function interactionsSampleSql(policy: Pick<SamplingPolicyView, "ratePerTenThousand" | "maxPerRun" | "filters">, start: Date, end: Date): string {
	const model = safe(policy.filters.model);
	const service = safe(policy.filters.service);
	const user = `coalesce(nullIf(ResourceAttributes['coding_agent.os_user'], ''), nullIf(ResourceAttributes['gen_ai.user.name'], ''), nullIf(SpanAttributes['gen_ai.user.name'], ''), nullIf(SpanAttributes['user.id'], ''), '')`;
	return `SELECT TraceId AS trace_id, SpanId AS span_id, toString(Timestamp) AS at,
		SpanAttributes['gen_ai.request.model'] AS model, ServiceName AS service, ${user} AS person,
		toFloat64OrZero(SpanAttributes['gen_ai.usage.input_tokens']) AS input_tokens,
		toFloat64OrZero(SpanAttributes['gen_ai.usage.output_tokens']) AS output_tokens
	FROM ${OTEL_TABLES.traces}
	WHERE Timestamp >= ${ch(start)} AND Timestamp < ${ch(end)}
		AND SpanAttributes['gen_ai.request.model'] != ''
		AND cityHash64(TraceId, SpanId) % 10000 < ${Math.floor(policy.ratePerTenThousand)}
		${model ? `AND SpanAttributes['gen_ai.request.model'] = '${model}'` : ""}
		${service ? `AND ServiceName = '${service}'` : ""}
	ORDER BY Timestamp DESC
	LIMIT ${Math.floor(policy.maxPerRun)}`;
}

/** The query that samples guard decisions, held to one tenant like every collector read. */
export function guardSampleSql(tenantId: string, policy: Pick<SamplingPolicyView, "ratePerTenThousand" | "maxPerRun" | "filters">, start: Date, end: Date): string {
	const category = safe(policy.filters.category);
	const outcome = safe(policy.filters.outcome);
	const tool = safe(policy.filters.tool);
	return `SELECT event_id, toString(occurred_at) AS at, ${GUARD_OUTCOME_SQL} AS outcome, ${GUARD_CATEGORY_SQL} AS category,
		tool, kinds, client, user_name AS person
	FROM ${COLLECTOR_TABLES.guardEvents} FINAL
	WHERE ${tenantPredicate(tenantId)}
		AND occurred_at >= ${ch(start)} AND occurred_at < ${ch(end)}
		AND cityHash64(event_id) % 10000 < ${Math.floor(policy.ratePerTenThousand)}
		${category ? `AND ${GUARD_CATEGORY_SQL} = '${category}'` : ""}
		${outcome ? `AND ${GUARD_OUTCOME_SQL} = '${outcome}'` : ""}
		${tool ? `AND tool = '${tool}'` : ""}
	ORDER BY occurred_at DESC
	LIMIT ${Math.floor(policy.maxPerRun)}`;
}

const CREDENTIAL_KINDS = new Set(["credential", "private_key", "api_key", "jwt"]);

/** Where a sampled guard decision goes in the queue: what was stopped or sent anyway first. */
export function guardRisk(outcome: string, kinds: string[]): number {
	const base = outcome === "sent_anyway" ? 70 : outcome === "blocked" ? 60 : outcome === "warned" ? 45 : outcome === "masked" ? 35 : 20;
	return Math.min(100, base + (kinds.some((k) => CREDENTIAL_KINDS.has(k)) ? 20 : 0));
}

export type Sampled = { ref: string; occurredAt: Date; person: string; facts: ReviewItemFacts; riskScore: number };

export type SampleReader = {
	interactions: (tenantId: string, sql: string) => Promise<Record<string, unknown>[]>;
	guard: (tenantId: string, sql: string) => Promise<Record<string, unknown>[]>;
	storesContent: (tenantId: string) => Promise<boolean>;
};

export const liveSampleReader: SampleReader = {
	async interactions(tenantId, sql) {
		const { data, err } = await connectorDataCollector({ query: sql }, "query", tenantId);
		if (err) {
			if (/UNKNOWN_TABLE|doesn't exist|does not exist|Unknown table/i.test(String(err))) return [];
			throw new Error("The interaction sample could not be read.");
		}
		return (Array.isArray(data) ? data : []) as Record<string, unknown>[];
	},
	guard: (tenantId, sql) => readCollector<Record<string, unknown>>(sql, tenantId),
	async storesContent(tenantId) {
		const policy = await contentPolicyFor(tenantId);
		return !policy.fallback && !!policy.settings.storeContent;
	},
};

function toSampled(source: ReviewSource, r: Record<string, unknown>): Sampled | null {
	const at = new Date(`${str(r.at).replace(" ", "T")}Z`);
	if (!Number.isFinite(at.getTime())) return null;
	if (source === "interactions") {
		const trace = str(r.trace_id);
		const span = str(r.span_id);
		if (!/^[0-9a-f]{1,64}$/i.test(trace) || !/^[0-9a-f]{1,32}$/i.test(span)) return null;
		return {
			ref: `${trace}:${span}`,
			occurredAt: at,
			person: str(r.person),
			facts: { model: str(r.model).slice(0, 120), service: str(r.service).slice(0, 120), inputTokens: num(r.input_tokens), outputTokens: num(r.output_tokens) },
			riskScore: 30,
		};
	}
	const id = str(r.event_id);
	if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(id)) return null;
	const kinds = str(r.kinds).split(",").filter(Boolean).slice(0, 10);
	const outcome = str(r.outcome);
	return {
		ref: id,
		occurredAt: at,
		person: str(r.person),
		facts: { category: str(r.category), outcome, tool: str(r.tool || r.client).slice(0, 120), kinds },
		riskScore: guardRisk(outcome, kinds),
	};
}

/** Samples one policy now: new items for the queue. Items already sampled are not sampled again. */
export async function samplePolicy(tenantId: string, policyId: string, now = new Date(), reader: SampleReader = liveSampleReader): Promise<[Refusal | null, { sampled: number; created: number; contentStored: boolean } | null]> {
	const m = getMessage();
	const row = (await prisma.reviewSamplingPolicy.findFirst({ where: { id: policyId, databaseConfigId: tenantId }, select: POLICY_SELECT })) as PolicyRow | null;
	if (!row) return [{ err: m.REVIEW_POLICY_NOT_FOUND, status: 404 }, null];
	if (!isValidTenantId(tenantId)) return [{ err: m.OPERATION_FAILED, status: 400 }, null];
	const policy = toPolicyView(row);
	const start = new Date(now.getTime() - REVIEW_LIMITS.windowHours * HOUR_MS);
	const rows = policy.source === "interactions" ? await reader.interactions(tenantId, interactionsSampleSql(policy, start, now)) : await reader.guard(tenantId, guardSampleSql(tenantId, policy, start, now));
	// Content is offered only where the organisation stores it; otherwise the review is of metadata.
	const contentStored = policy.source === "interactions" ? await reader.storesContent(tenantId) : false;
	const sampled = rows.map((r) => toSampled(policy.source, r)).filter((s): s is Sampled => !!s);
	const dueAt = new Date(now.getTime() + policy.slaHours * HOUR_MS);
	const { count } = sampled.length
		? await prisma.reviewItem.createMany({
				data: sampled.map((s) => {
					const subject = sealSubject(tenantId, "person", s.person);
					return {
						databaseConfigId: tenantId,
						policyId: policy.id,
						source: policy.source,
						ref: s.ref,
						occurredAt: s.occurredAt,
						subjectType: subject?.subjectType ?? null,
						subjectHash: subject?.subjectHash ?? null,
						subjectSealed: subject?.subjectSealed ?? null,
						facts: s.facts as object,
						contentStored,
						riskScore: s.riskScore,
						dueAt,
					};
				}),
				skipDuplicates: true,
			})
		: { count: 0 };
	await prisma.reviewSamplingPolicy.updateMany({
		where: { id: policy.id, databaseConfigId: tenantId },
		data: { lastRunAt: now, nextRunAt: policy.enabled ? new Date(now.getTime() + SAMPLING_INTERVAL_HOURS * HOUR_MS) : null },
	});
	return [null, { sampled: sampled.length, created: count, contentStored }];
}

/** The scheduled sampling: every enabled policy that is due, once a day each. */
export async function runDueSampling(now = new Date(), reader: SampleReader = liveSampleReader): Promise<{ due: number; sampled: number; failed: number }> {
	const due = await prisma.reviewSamplingPolicy.findMany({
		where: { enabled: true, OR: [{ nextRunAt: null }, { nextRunAt: { lte: now } }] },
		select: { id: true, databaseConfigId: true, nextRunAt: true, databaseConfig: { select: { project: { select: { organisationId: true } } } } },
		orderBy: { nextRunAt: "asc" },
		take: MAX_POLICIES_PER_RUN,
	});
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("security");
	let sampled = 0;
	let failed = 0;
	for (const p of due) {
		const organisationId = p.databaseConfig?.project?.organisationId;
		// Claim it first, so two runs never sample one policy twice.
		const { count } = await prisma.reviewSamplingPolicy.updateMany({
			where: { id: p.id, enabled: true, nextRunAt: p.nextRunAt },
			data: { nextRunAt: new Date(now.getTime() + SAMPLING_INTERVAL_HOURS * HOUR_MS) },
		});
		if (count !== 1) continue;
		if (!organisationId || !(await gate.allows(organisationId))) continue;
		try {
			const [, result] = await samplePolicy(p.databaseConfigId, p.id, now, reader);
			sampled += result?.created ?? 0;
		} catch (err) {
			failed += 1;
			consoleLog(`Review sampling failed for ${p.id}: ${err instanceof Error ? err.name : "error"}`);
		}
	}
	return { due: due.length, sampled, failed };
}

// ---------------------------------------------------------------- items

type ItemRow = {
	id: string;
	policyId: string | null;
	source: string;
	ref: string;
	occurredAt: Date;
	subjectType: string | null;
	subjectHash: string | null;
	facts: unknown;
	contentStored: boolean;
	riskScore: number;
	dueAt: Date;
	status: string;
	outcome: string | null;
	note: string;
	reviewerUserId: string | null;
	reviewedAt: Date | null;
	caseId: string | null;
};

const ITEM_SELECT = { id: true, policyId: true, source: true, ref: true, occurredAt: true, subjectType: true, subjectHash: true, facts: true, contentStored: true, riskScore: true, dueAt: true, status: true, outcome: true, note: true, reviewerUserId: true, reviewedAt: true, caseId: true } as const;

export function toItemView(row: ItemRow, now: Date): ReviewItemView {
	const status = row.status === "reviewed" ? "reviewed" : "pending";
	return {
		id: row.id,
		policyId: row.policyId,
		source: isReviewSource(row.source) ? row.source : "interactions",
		ref: row.ref,
		occurredAt: row.occurredAt.toISOString(),
		subjectType: isSubjectType(row.subjectType) ? row.subjectType : null,
		subjectAlias: aliasOf(row.subjectHash),
		facts: record(row.facts) as ReviewItemFacts,
		contentStored: row.contentStored,
		riskScore: row.riskScore,
		dueAt: row.dueAt.toISOString(),
		breached: isBreached(status, row.dueAt, now),
		status,
		outcome: isReviewOutcome(row.outcome) ? row.outcome : null,
		note: row.note,
		reviewerUserId: row.reviewerUserId,
		reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
		caseId: row.caseId,
	};
}

export async function listItems(tenantId: string, status: "pending" | "reviewed", now = new Date()): Promise<ReviewItemView[]> {
	const rows = (await prisma.reviewItem.findMany({
		where: { databaseConfigId: tenantId, status },
		select: ITEM_SELECT,
		orderBy: status === "pending" ? { dueAt: "asc" } : { reviewedAt: "desc" },
		take: REVIEW_LIMITS.queue,
	})) as ItemRow[];
	return rows.map((r) => toItemView(r, now));
}

export async function getItem(tenantId: string, id: string, now = new Date()): Promise<ReviewItemView | null> {
	const row = (await prisma.reviewItem.findFirst({ where: { id, databaseConfigId: tenantId }, select: ITEM_SELECT })) as ItemRow | null;
	return row ? toItemView(row, now) : null;
}

/** Records a review. Only a pending item can be reviewed; a violation may open a case with the item as evidence. */
export async function decideItem(tenantId: string, id: string, decision: ReviewDecision, userId: string, now = new Date()): Promise<[Refusal | null, { item: ReviewItemView; caseId: string | null } | null]> {
	const m = getMessage();
	const row = (await prisma.reviewItem.findFirst({ where: { id, databaseConfigId: tenantId }, select: { ...ITEM_SELECT, subjectSealed: true } })) as (ItemRow & { subjectSealed: string | null }) | null;
	if (!row) return [{ err: m.REVIEW_ITEM_NOT_FOUND, status: 404 }, null];
	if (row.status !== "pending") return [{ err: m.REVIEW_ALREADY_REVIEWED, status: 409 }, null];
	const { count } = await prisma.reviewItem.updateMany({
		where: { id, databaseConfigId: tenantId, status: "pending" },
		data: { status: "reviewed", outcome: decision.outcome, note: decision.note, reviewerUserId: userId, reviewedAt: now },
	});
	if (count !== 1) return [{ err: m.REVIEW_ALREADY_REVIEWED, status: 409 }, null];
	let caseId: string | null = null;
	if (decision.openCase && decision.outcome === "violation") {
		const facts = record(row.facts) as ReviewItemFacts;
		caseId = await createCaseFromReview(
			tenantId,
			{
				itemId: row.id,
				occurredAt: row.occurredAt,
				severity: severityFromLevel(row.riskScore >= 70 ? "high" : "medium"),
				facts: { category: facts.category, outcome: facts.outcome, tool: facts.tool || facts.model, kinds: facts.kinds },
				subject: row.subjectHash && isSubjectType(row.subjectType) ? { subjectType: row.subjectType, subjectHash: row.subjectHash, subjectSealed: row.subjectSealed } : null,
			},
			userId,
			now
		);
		await prisma.reviewItem.updateMany({ where: { id, databaseConfigId: tenantId }, data: { caseId } });
	}
	const item = await getItem(tenantId, id, now);
	return [null, item ? { item, caseId } : null];
}

/** The name behind a review item's subject. */
export async function revealItemSubject(tenantId: string, id: string): Promise<[Refusal | null, { name: string; subjectType: string } | null]> {
	const m = getMessage();
	const row = await prisma.reviewItem.findFirst({ where: { id, databaseConfigId: tenantId }, select: { subjectType: true, subjectSealed: true } });
	if (!row) return [{ err: m.REVIEW_ITEM_NOT_FOUND, status: 404 }, null];
	const name = unsealSubject(row.subjectSealed);
	if (!name || !row.subjectType) return [{ err: m.CASE_NOTHING_TO_REVEAL, status: 409 }, null];
	return [null, { name, subjectType: row.subjectType }];
}

// ---------------------------------------------------------------- content

const CONTENT_KEY = /(^|\.)(prompt|completion|input\.messages|output\.messages|input\.value|output\.value|input_messages|output_messages)(\.|$)|^ai\.(prompt|response\.text)$|^(gen_ai\.prompt|gen_ai\.completion)/i;

/** The content fields of one span's attributes: clipped, credentials redacted. */
export function contentFields(attributes: Record<string, unknown>): { key: string; text: string }[] {
	return Object.entries(attributes)
		.filter(([key, value]) => CONTENT_KEY.test(key) && typeof value === "string" && value.trim())
		.slice(0, REVIEW_LIMITS.contentFields)
		.map(([key, value]) => ({ key: key.slice(0, 120), text: redactSecrets(String(value)).slice(0, REVIEW_LIMITS.contentChars) }));
}


/**
 * An interaction's content, read from telemetry now — only when the item was
 * sampled while content was stored and the organisation still stores it.
 * The caller checks the reviewer may read requests and records the access.
 */
export async function readItemContent(tenantId: string, item: ReviewItemView, reader: Pick<SampleReader, "interactions" | "storesContent"> = liveSampleReader): Promise<ContentResult> {
	if (item.source !== "interactions") return { available: false, reason: "not_interaction", fields: [] };
	if (!item.contentStored || !(await reader.storesContent(tenantId))) return { available: false, reason: "not_stored", fields: [] };
	const [trace, span] = item.ref.split(":");
	if (!/^[0-9a-f]{1,64}$/i.test(trace || "") || !/^[0-9a-f]{1,32}$/i.test(span || "")) return { available: false, reason: "not_found", fields: [] };
	const rows = await reader.interactions(tenantId, `SELECT SpanAttributes AS attributes FROM ${OTEL_TABLES.traces} WHERE TraceId = '${esc(trace)}' AND SpanId = '${esc(span)}' LIMIT 1`);
	const attributes = record(rows[0]?.attributes);
	const fields = contentFields(attributes);
	return fields.length ? { available: true, reason: null, fields } : { available: false, reason: "not_found", fields: [] };
}

// ---------------------------------------------------------------- queue

/** The reviewer inbox: pending items, and the open cases given to this reviewer or nobody. Breached first, then riskiest. */
export async function readQueue(tenantId: string, userId: string, cases: CaseView[], now = new Date()): Promise<QueueEntry[]> {
	const m = getMessage();
	const items = await listItems(tenantId, "pending", now);
	const entries: QueueEntry[] = items.map((item) => ({
		type: "review",
		id: item.id,
		title: item.source === "interactions" ? m.REVIEW_ITEM_TITLE_INTERACTION(item.facts.model || item.facts.service || "") : m.REVIEW_ITEM_TITLE_GUARD(m.CASE_CATEGORY_LABELS[item.facts.category || ""] || item.facts.category || "", m.REVIEW_GUARD_OUTCOME_LABELS[item.facts.outcome || ""] || item.facts.outcome || ""),
		severity: severityFromLevel(item.riskScore >= 70 ? "high" : item.riskScore >= 40 ? "medium" : "low"),
		riskScore: item.riskScore,
		dueAt: item.dueAt,
		breached: item.breached,
		subjectAlias: item.subjectAlias,
		item,
	}));
	for (const c of cases) {
		if (c.status === "resolved" || c.status === "dismissed") continue;
		if (c.assigneeUserId && c.assigneeUserId !== userId) continue;
		entries.push({ type: "case", id: c.id, title: c.title, severity: c.severity, riskScore: c.riskScore, dueAt: c.slaDueAt, breached: c.breached, subjectAlias: c.subjectAlias, case: c });
	}
	return sortQueue(entries).slice(0, REVIEW_LIMITS.queue);
}

// ---------------------------------------------------------------- tuning

/** Review outcomes per sampling policy and guard category, and how detection rules' cases were closed. */
export async function readTuning(tenantId: string, now = new Date()): Promise<TuningRow[]> {
	const m = getMessage();
	const since = new Date(now.getTime() - REVIEW_LIMITS.statsDays * 24 * HOUR_MS);
	const [items, policies, cases] = await Promise.all([
		prisma.reviewItem.findMany({ where: { databaseConfigId: tenantId, status: "reviewed", reviewedAt: { gte: since } }, select: { policyId: true, source: true, outcome: true, facts: true }, take: 5000 }),
		prisma.reviewSamplingPolicy.findMany({ where: { databaseConfigId: tenantId }, select: { id: true, name: true } }),
		prisma.securityCase.findMany({
			where: { databaseConfigId: tenantId, detectionRuleId: { not: null }, status: { in: ["resolved", "dismissed"] }, closedAt: { gte: since } },
			select: { detectionRuleId: true, status: true, dismissReason: true },
			take: 5000,
		}),
	]);
	const ruleIds = Array.from(new Set(cases.map((c) => c.detectionRuleId).filter((id): id is string => !!id)));
	const rules = ruleIds.length ? await prisma.detectionRule.findMany({ where: { id: { in: ruleIds }, databaseConfigId: tenantId }, select: { id: true, name: true } }) : [];
	const policyName = new Map(policies.map((p) => [p.id, p.name]));
	const ruleName = new Map(rules.map((r) => [r.id, r.name]));
	const inputs: TuningInput[] = [];
	for (const i of items) {
		if (!isReviewOutcome(i.outcome)) continue;
		if (i.policyId) inputs.push({ key: `sampling:${i.policyId}`, kind: "sampling", label: policyName.get(i.policyId) || m.REVIEW_POLICY_REMOVED, outcome: i.outcome });
		const category = str(record(i.facts).category);
		if (i.source === "guard_decisions" && category) inputs.push({ key: `guard:${category}`, kind: "guard", label: m.CASE_CATEGORY_LABELS[category] || category, outcome: i.outcome });
	}
	for (const c of cases) {
		if (!c.detectionRuleId) continue;
		const outcome = c.status === "resolved" ? "violation" : c.dismissReason === "false_positive" ? "false_positive" : "compliant";
		inputs.push({ key: `detection:${c.detectionRuleId}`, kind: "detection", label: ruleName.get(c.detectionRuleId) || m.REVIEW_RULE_REMOVED, outcome });
	}
	return tuningStats(inputs);
}
