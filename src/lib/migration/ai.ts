import getMessage from "@/constants/messages";
import { isQueryError } from "@/lib/query/errors";
import { parsePromQl } from "@/lib/query/promql/parse";
import { parseQueryRequest } from "@/lib/query/run";
import { staticCatalog } from "@/lib/query/catalog";
import { MIGRATION_LIMITS, type AiRequestItem, type AiResultItem } from "@/lib/migration/types";

// SHIELD: migration — the AI's part: only the queries the deterministic rules
// could not map, only when a person asks (on demand), and only through the
// analyst's one way to run a model (runAnalystTask: the organization's
// analyst switch, its model, the plan allowance and its own daily budget and
// hourly cap, a run record, metering). One run for up to
// MIGRATION_LIMITS.aiQueries queries, no tools.
//
// Nothing the model answers is trusted: each answer must be a single PromQL
// expression the engine's own parser and request validator accept, or it is
// refused with the engine's reason. An accepted answer is always "review".

export const AI_ID = /^[A-Za-z0-9_/.:#-]{1,160}$/;

export class MigrationAiError extends Error {
	constructor(
		message: string,
		readonly status = 400
	) {
		super(message);
	}
}

/** The AI request from a body: at most aiQueries items, each bounded. Throws MigrationAiError. */
export function parseAiItems(body: unknown): AiRequestItem[] {
	const m = getMessage();
	const raw = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).items : null;
	if (!Array.isArray(raw) || !raw.length) throw new MigrationAiError(m.MIG_AI_NO_ITEMS);
	if (raw.length > MIGRATION_LIMITS.aiQueries) throw new MigrationAiError(m.MIG_AI_TOO_MANY(MIGRATION_LIMITS.aiQueries));
	const seen = new Set<string>();
	return raw.map((item) => {
		const o = item && typeof item === "object" ? (item as Record<string, unknown>) : {};
		const id = typeof o.id === "string" ? o.id : "";
		const text = typeof o.text === "string" ? o.text.trim() : "";
		const dialect = o.dialect === "grafana" ? "grafana" : o.dialect === "datadog" ? "datadog" : null;
		if (!AI_ID.test(id) || seen.has(id) || !dialect || !text || text.length > MIGRATION_LIMITS.aiQueryLength || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) {
			throw new MigrationAiError(m.MIG_AI_BAD_ITEM);
		}
		seen.add(id);
		return { id, dialect, text };
	});
}

/** An answer accepted only when the engine's parser and request validator accept it. */
export function validateAiExpr(expr: unknown): { expr: string | null; error?: string } {
	const m = getMessage();
	if (typeof expr !== "string" || !expr.trim()) return { expr: null, error: m.MIG_AI_NO_ANSWER };
	const text = expr.trim().replace(/^`+|`+$/g, "").trim();
	try {
		parsePromQl(text);
		parseQueryRequest({ queries: [{ name: "q", expr: text }] });
		return { expr: text };
	} catch (err) {
		return { expr: null, error: m.MIG_AI_REFUSED(isQueryError(err) ? err.message : m.QUERY_MALFORMED) };
	}
}

/** The model's answer, read as a JSON object of id → PromQL. */
export function readAnswer(text: string, items: AiRequestItem[]): AiResultItem[] {
	let parsed: Record<string, unknown> = {};
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start >= 0 && end > start) {
		try {
			const value = JSON.parse(text.slice(start, end + 1));
			if (value && typeof value === "object" && !Array.isArray(value)) parsed = value as Record<string, unknown>;
		} catch {
			parsed = {};
		}
	}
	return items.map((item) => {
		const answer = parsed[item.id];
		if (answer === null || answer === undefined) return { id: item.id, expr: null, error: getMessage().MIG_AI_NO_ANSWER };
		const checked = validateAiExpr(answer);
		return { id: item.id, ...checked };
	});
}

function systemPrompt(): string {
	const sources = staticCatalog()
		.map((s) => `- ${s.name} (${s.kind}; labels: ${s.labels.join(", ") || "none"})`)
		.join("\n");
	return [
		"You translate monitoring queries from Datadog's metric query language, Grafana PromQL, or LogQL into the PromQL subset of Shield360's query engine.",
		"Answer with one JSON object only: each id mapped to one PromQL expression, or null when there is no faithful translation. No prose.",
		"Supported: selectors with = != =~ !~ matchers, offset, range vectors; rate, irate, increase, sum_over_time, count_over_time, avg_over_time, min_over_time, max_over_time, last_over_time; abs, ceil, floor, round, sqrt, exp, ln, log2, log10, clamp, clamp_min, clamp_max, histogram_quantile; sum, avg, min, max, count, topk, bottomk with by/without; + - * / % ^ and comparisons with on/ignoring. Not supported: group_left/right, and/or/unless, subqueries, label_replace, predict_linear, deriv.",
		"Fixed sources (events: read with rate or increase):",
		sources,
		"Any other metric name is an OpenTelemetry metric written with dots as underscores (system.cpu.utilization → system_cpu_utilization). Its labels are the OpenTelemetry attribute names, quoted when they contain dots: {\"host.name\"=\"web-1\"}.",
		"Datadog hints: host → \"host.name\", env → \"deployment.environment\", service → \"service.name\"; trace.<op>.hits → spans_total{kind=\"server\"}; trace.<op>.errors adds status=\"error\"; Datadog CPU percentages are system_cpu_utilization * 100.",
		"Never invent a source: answer null rather than guess.",
	].join("\n");
}

export type AiDeps = { run?: typeof import("@/lib/platform/analyst/service").runAnalystTask };

export type AiOutcome = { status: "ok"; results: AiResultItem[] } | { status: "refused"; reason: string } | { status: "failed"; reason: string };

/** Translates the items in one analyst run. Never throws for a model or budget problem. */
export async function translateWithAi(scope: { organisationId: string; databaseConfigId: string }, items: AiRequestItem[], deps: AiDeps = {}): Promise<AiOutcome> {
	const m = getMessage();
	const run = deps.run ?? (await import("@/lib/platform/analyst/service")).runAnalystTask;
	const result = await run({
		organisationId: scope.organisationId,
		databaseConfigId: scope.databaseConfigId,
		feature: "analyst.migration",
		subject: { type: "migration", id: items[0]?.id.split("/")[0] ?? "migration" },
		maxSteps: 1,
		maxOutputTokens: 2_000,
		timeoutMs: 60_000,
		prepare: async ({ pseudonymiser }) => ({
			system: systemPrompt(),
			// Queries are configuration, not personal data; the pseudonymiser still runs over them.
			brief: JSON.stringify(items.map((i) => ({ id: i.id, dialect: i.dialect, query: pseudonymiser.text(i.text) }))),
			inputSummary: { queries: items.length, dialects: Array.from(new Set(items.map((i) => i.dialect))) },
			wrapUp: "Answer now with the JSON object.",
		}),
	});
	if (result.status === "refused") return { status: "refused", reason: m.MIG_AI_REFUSED_REASON[result.reason] ?? m.MIG_AI_UNAVAILABLE };
	if (result.status === "failed") return { status: "failed", reason: m.MIG_AI_UNAVAILABLE };
	const { revealText } = await import("@/lib/platform/analyst/privacy");
	return { status: "ok", results: readAnswer(revealText(result.text, result.subjects), items) };
}
