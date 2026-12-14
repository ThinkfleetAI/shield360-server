import { createHash } from "crypto";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { isAlertSeverity } from "@/lib/alerts/kinds";
import { isBundledCollectorDatabase } from "@/lib/platform/collector/bundled";
import { consoleLog } from "@/utils/log";
import { TokenBuckets, findingsPerMinute } from "./bucket";
import { SPAN_RULE_LIMITS, type SpanCondition } from "./fields";
import { parseConditions, parseGroupBy } from "./params";

// SHIELD: span rules — which rules each evaluator checks, and what happens
// when a span matches one.
//
// Two evaluators check spans against "span_match" rules as they arrive:
//
//   the collector   the bundled collector's shield360enrich processor, for
//                   the one database its ClickHouse exporter writes to
//                   (lib/platform/collector/bundled.ts). It reads its rules
//                   from GET /api/internal/alerts/span-rules and posts
//                   matches to POST /api/internal/alerts/span-matches.
//   the platform    for every other tenant, whose telemetry the platform
//                   writes itself (lib/platform/otlp/write.ts → ingest.ts).
//
// Both end here. A match names a rule and the database config the span was
// written to; it is accepted only when the rule is an enabled span rule of
// that config, the config belongs to the rule's project, and — from the
// collector — the config is the bundled collector's own. Anything else is
// refused, so a collector (or a leaked secret) cannot raise another tenant's
// alerts. Accepted matches go through emitAlertEvent with a dedupe key per
// rule and group and the rule's repeat interval as the window, so a rule
// matching on every span raises one alert and counts the rest on it.

export const SPAN_MATCH_TYPE = "span_match";
export const MAX_MATCHES_PER_BATCH = 100;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const HEX_ID = /^[0-9a-f]{1,64}$/i;
const GROUP_VALUE_LIMIT = 256;

export type CollectorSpanRule = { id: string; databaseConfigId: string; conditions: SpanCondition[]; groupBy: string[] };

export type SpanMatch = {
	ruleId: string;
	databaseConfigId: string;
	group: Record<string, string>;
	count: number;
	value: number | null;
	traceId?: string;
	spanId?: string;
};

export class SpanMatchError extends Error {
	constructor(
		message: string,
		readonly status = 400
	) {
		super(message);
	}
}

/** Whether a stored rule's params still pass, with the deployment's current attribute allowlist. */
export function cleanRuleParams(params: unknown, env: Record<string, string | undefined> = process.env): { conditions: SpanCondition[]; groupBy: string[] } | null {
	const p = (params && typeof params === "object" ? params : {}) as Record<string, unknown>;
	const [condErr, conditions] = parseConditions(p.conditions, env, { required: true });
	const [groupErr, groupBy] = parseGroupBy(p.groupBy, env);
	if (condErr || groupErr || !conditions || !groupBy) return null;
	return { conditions, groupBy };
}

/** The database configs whose database the bundled collector writes to. */
export async function bundledConfigIds(env: Record<string, string | undefined> = process.env): Promise<Set<string>> {
	if (!env.INIT_DB_HOST) return new Set();
	const configs = await prisma.databaseConfig.findMany({ select: { id: true, host: true, port: true, database: true } });
	return new Set(configs.filter((c) => isBundledCollectorDatabase({ host: c.host, port: String(c.port), database: c.database }, env)).map((c) => c.id));
}

/** The enabled span rules of these configs, at most maxRulesPerConfig each, oldest first; invalid ones skipped. */
export async function spanRulesFor(databaseConfigIds: string[], env: Record<string, string | undefined> = process.env): Promise<CollectorSpanRule[]> {
	if (!databaseConfigIds.length) return [];
	const rows = await prisma.alertRule.findMany({
		where: { type: SPAN_MATCH_TYPE, enabled: true, databaseConfigId: { in: databaseConfigIds } },
		orderBy: [{ createdAt: "asc" }, { id: "asc" }],
		select: { id: true, databaseConfigId: true, params: true },
	});
	const perConfig = new Map<string, number>();
	const out: CollectorSpanRule[] = [];
	for (const row of rows) {
		if (!row.databaseConfigId) continue;
		const n = perConfig.get(row.databaseConfigId) || 0;
		if (n >= SPAN_RULE_LIMITS.maxRulesPerConfig) continue;
		const clean = cleanRuleParams(row.params, env);
		if (!clean) continue;
		perConfig.set(row.databaseConfigId, n + 1);
		out.push({ id: row.id, databaseConfigId: row.databaseConfigId, ...clean });
	}
	return out;
}

/** What the collector is given: its rules, and a version that changes when they do. */
export async function collectorSpanRules(env: Record<string, string | undefined> = process.env) {
	const configs = await bundledConfigIds(env);
	const rules = await spanRulesFor(Array.from(configs), env);
	const limits = {
		maxRulesPerConfig: SPAN_RULE_LIMITS.maxRulesPerConfig,
		maxGroupsPerRule: 100,
		findingsPerMinute: findingsPerMinute(env),
	};
	const version = createHash("sha256").update(JSON.stringify({ rules, limits })).digest("hex").slice(0, 32);
	return { version, rules, limits };
}

// ------------------------------------------------------------- matches

function parseMatch(raw: unknown): SpanMatch | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const m = raw as Record<string, unknown>;
	if (typeof m.ruleId !== "string" || !ID.test(m.ruleId)) return null;
	if (typeof m.databaseConfigId !== "string" || !ID.test(m.databaseConfigId)) return null;
	const count = m.count === undefined ? 1 : m.count;
	if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 1_000_000) return null;
	if (m.value !== undefined && m.value !== null && (typeof m.value !== "number" || !Number.isFinite(m.value))) return null;
	const group: Record<string, string> = {};
	if (m.group !== undefined && m.group !== null) {
		if (typeof m.group !== "object" || Array.isArray(m.group)) return null;
		const entries = Object.entries(m.group as Record<string, unknown>);
		if (entries.length > SPAN_RULE_LIMITS.maxGroupBy) return null;
		for (const [key, value] of entries) {
			if (typeof value !== "string") return null;
			group[key] = value.slice(0, GROUP_VALUE_LIMIT);
		}
	}
	const traceId = typeof m.traceId === "string" && HEX_ID.test(m.traceId) ? m.traceId : undefined;
	const spanId = typeof m.spanId === "string" && HEX_ID.test(m.spanId) ? m.spanId : undefined;
	return { ruleId: m.ruleId, databaseConfigId: m.databaseConfigId, group, count, value: (m.value as number | null | undefined) ?? null, traceId, spanId };
}

/** A batch body: `{ matches: [...] }`, at most 100, each well formed. Throws a 400 otherwise. */
export function parseMatchBatch(body: unknown): SpanMatch[] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new SpanMatchError(m.SPAN_SIGNAL_INVALID_BODY);
	const list = (body as { matches?: unknown }).matches;
	if (!Array.isArray(list) || list.length > MAX_MATCHES_PER_BATCH) throw new SpanMatchError(m.SPAN_SIGNAL_INVALID_BODY);
	const out: SpanMatch[] = [];
	for (const item of list) {
		const match = parseMatch(item);
		if (!match) throw new SpanMatchError(m.SPAN_SIGNAL_INVALID_BODY);
		out.push(match);
	}
	return out;
}

const buckets = new TokenBuckets(findingsPerMinute());

/** For tests. */
export function resetSpanMatchBuckets() {
	buckets.reset();
}

export type RecordSummary = { accepted: number; rejected: number; limited: number };

const groupText = (group: Record<string, string>) =>
	Object.entries(group)
		.map(([k, v]) => `${k}=${v || "—"}`)
		.join(", ");

const conditionText = (conditions: SpanCondition[]) =>
	conditions.map((c) => `${c.field} ${c.op}${c.values.length ? ` ${c.values.join(" | ")}` : ""}`).join("; ");

/**
 * Raises alerts for matches. `source` says who is reporting:
 *
 * - "collector": each match's config must be a bundled-collector config.
 * - { databaseConfigId }: the platform's own evaluator for the telemetry it
 *   wrote into that config; every match must name it.
 *
 * In both, the rule must be an enabled span rule of the match's config, in
 * that config's project. Refused matches are counted, never raised.
 */
export async function recordSpanMatches(
	matches: SpanMatch[],
	source: "collector" | { databaseConfigId: string },
	{ env = process.env, now = Date.now() }: { env?: Record<string, string | undefined>; now?: number } = {}
): Promise<RecordSummary> {
	const summary: RecordSummary = { accepted: 0, rejected: 0, limited: 0 };
	if (!matches.length) return summary;

	const allowed = source === "collector" ? await bundledConfigIds(env) : new Set([source.databaseConfigId]);
	const candidates = matches.filter((match) => allowed.has(match.databaseConfigId));
	summary.rejected += matches.length - candidates.length;
	if (!candidates.length) return summary;

	const rules = await prisma.alertRule.findMany({
		where: { id: { in: Array.from(new Set(candidates.map((c) => c.ruleId))) }, type: SPAN_MATCH_TYPE, enabled: true },
		select: { id: true, name: true, organisationId: true, projectId: true, databaseConfigId: true, params: true, severity: true, cooldownMinutes: true },
	});
	const ruleById = new Map(rules.map((r) => [r.id, r]));
	const configIds = Array.from(new Set(rules.map((r) => r.databaseConfigId).filter((id): id is string => !!id)));
	const configs = configIds.length
		? await prisma.databaseConfig.findMany({ where: { id: { in: configIds } }, select: { id: true, projectId: true } })
		: [];
	const projectOf = new Map(configs.map((c) => [c.id, c.projectId]));

	for (const match of candidates) {
		const rule = ruleById.get(match.ruleId);
		// The rule must be this config's, and the config its project's.
		if (!rule || rule.databaseConfigId !== match.databaseConfigId || projectOf.get(match.databaseConfigId) !== rule.projectId) {
			summary.rejected += 1;
			continue;
		}
		const clean = cleanRuleParams(rule.params, env);
		if (!clean) {
			summary.rejected += 1;
			continue;
		}
		if (!buckets.take(match.databaseConfigId, now)) {
			summary.limited += 1;
			continue;
		}
		// Only the rule's own group-by fields, in its order.
		const group: Record<string, string> = {};
		for (const field of clean.groupBy) group[field] = match.group[field] ?? "";
		const groupHash = clean.groupBy.length
			? createHash("sha256").update(JSON.stringify(clean.groupBy.map((f) => group[f]))).digest("hex").slice(0, 24)
			: "all";
		const m = getMessage();
		await emitAlertEvent({
			organisationId: rule.organisationId,
			projectId: rule.projectId,
			databaseConfigId: match.databaseConfigId,
			ruleId: rule.id,
			kind: "span.match",
			severity: isAlertSeverity(rule.severity) ? rule.severity : "warning",
			title: m.ALERT_TITLE_SPAN_MATCH(rule.name, match.count, groupText(group)),
			body: m.ALERT_BODY_SPAN_MATCH(conditionText(clean.conditions)),
			link: "/telemetry",
			dedupeKey: `span:${rule.id}:${groupHash}`,
			dedupeWindowMinutes: Math.min(Math.max(rule.cooldownMinutes || 60, 1), 7 * 24 * 60),
			attributes: {
				...group,
				matches: match.count,
				...(match.value !== null ? { value: match.value } : {}),
				...(match.traceId ? { traceId: match.traceId } : {}),
			},
		});
		summary.accepted += 1;
	}
	if (summary.rejected) consoleLog(`Span rule matches refused: ${summary.rejected} (rule not in the reporting data source).`);
	return summary;
}
