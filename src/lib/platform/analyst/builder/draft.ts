import getMessage from "@/constants/messages";
import { RULE_TYPE_DEFINITIONS, RULE_TYPES, parseRuleInput, type RuleInput } from "@/lib/alerts/rules/types";
import { normalizeImportedDashboard, type NormalizedDashboardImport } from "@/lib/platform/manage-dashboard/board-format";
import { validateWidgetSql } from "@/lib/platform/manage-dashboard/widget-sql-safety";
import { runAnalystTask, type RefusalReason } from "../service";
import { redactSecrets, revealText } from "../privacy";

// SHIELD: AI analyst — natural-language alert rules and dashboards.
//
// Someone describes what they want ("page me when checkout's error rate
// passes 5% for five minutes", "a dashboard of p95 latency and errors per
// service"). One bounded model call (the analyst's model: the one Rex uses in
// the environment, under the analyst's switch, budget and hourly cap) turns
// the description into a structured definition, and the server validates it
// with the same parser the save path uses: parseRuleInput for a rule,
// normalizeImportedDashboard and validateWidgetSql (one read-only SELECT per
// widget) for a dashboard. The result is only a draft: nothing is saved here.
// The screen shows it, and the person saves it through the normal form or
// import, with its own permission checks.
//
// What the model sees: the description (pseudonymised like any analyst
// brief), the rule types and their parameters, or the telemetry tables and
// widget kinds. No telemetry, names or values. The description is not kept;
// the run record counts its length only.

export const DESCRIPTION_MAX = 1_000;
const MAX_OUTPUT_TOKENS = 1_500;
export const DASHBOARD_MAX_WIDGETS = 8;
export const WIDGET_TYPES = ["STAT_CARD", "BAR_CHART", "LINE_CHART", "AREA_CHART", "PIE_CHART", "TABLE"] as const;

export type DraftOutcome<T> =
	| { status: "ok"; draft: T; model: string }
	| { status: "invalid"; error: string; raw?: unknown }
	| { status: "refused"; reason: RefusalReason }
	| { status: "failed"; errorCode: string };

/** The first JSON object in a model's answer (fenced or bare), or null. */
export function extractJson(text: string): unknown {
	const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
	const candidate = fenced ? fenced[1] : text;
	const start = candidate.indexOf("{");
	const end = candidate.lastIndexOf("}");
	if (start < 0 || end <= start) return null;
	try {
		return JSON.parse(candidate.slice(start, end + 1));
	} catch {
		return null;
	}
}

/** The rule types and their parameters as the model is told them. Event routing and per-span checks are left out. */
export function ruleCatalog(): string {
	const m = getMessage();
	return RULE_TYPES.filter((t) => t !== "event")
		.map((t) => {
			const d = RULE_TYPE_DEFINITIONS[t];
			return `- ${t}: ${m.ALERTS_RULE_TYPE_HELP[t] ?? m.ALERTS_RULE_TYPE_LABELS[t] ?? t} Default params: ${JSON.stringify(d.defaults)}. Default severity: ${d.defaultSeverity}.`;
		})
		.join("\n");
}

export const RULE_SYSTEM_PROMPT = [
	"You turn a person's description of an alert into one Shield360 alert rule.",
	'Answer with only a JSON object: {"name": string (up to 120 characters), "type": one of the rule types below, "params": object for that type, "severity": "info" | "warning" | "critical", "cooldownMinutes": integer 5 to 10080 (1 to 10080 for span_match, span_health, log_health and infra_metric), "explanation": one sentence saying what the rule does}.',
	"Use the parameter names exactly as in the defaults; leave out a parameter to keep its default. Pick the rule type that matches what is described. If nothing fits, choose the closest and say what differs in the explanation.",
	"Never invent channel ids; channels are chosen by the person after the draft.",
	"Rule types:",
].join(" ");

export type RuleDraft = { input: Pick<RuleInput, "name" | "type" | "params" | "severity" | "cooldownMinutes">; explanation: string };

/** A model's rule answer, validated by the save path's parser. */
export function validateRuleDraft(raw: unknown): { ok: true; draft: RuleDraft } | { ok: false; error: string } {
	const m = getMessage();
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: m.BUILDER_NO_DEFINITION };
	const r = raw as Record<string, unknown>;
	const body = { name: r.name, type: r.type, params: r.params ?? {}, severity: r.severity, cooldownMinutes: r.cooldownMinutes ?? 60, enabled: true, channelIds: [] };
	const [err, input] = parseRuleInput(body);
	if (err || !input) return { ok: false, error: err || m.BUILDER_NO_DEFINITION };
	const explanation = typeof r.explanation === "string" ? redactSecrets(r.explanation.slice(0, 400)) : "";
	return { ok: true, draft: { input: { name: input.name, type: input.type, params: input.params, severity: input.severity, cooldownMinutes: input.cooldownMinutes }, explanation } };
}

export const DASHBOARD_TABLES = [
	"otel_traces (Timestamp DateTime64, TraceId, SpanId, ParentSpanId, SpanName, SpanKind, ServiceName, Duration UInt64 nanoseconds, StatusCode ('Ok','Error','Unset'), SpanAttributes Map(String,String), ResourceAttributes Map(String,String))",
	"otel_logs (Timestamp DateTime64, TimestampTime DateTime, SeverityText, SeverityNumber, ServiceName, Body, LogAttributes Map(String,String), ResourceAttributes Map(String,String))",
];

export const DASHBOARD_SYSTEM_PROMPT = [
	"You turn a person's description of a dashboard into a Shield360 dashboard definition.",
	`Answer with only a JSON object: {"title": string, "description": string, "widgets": {"w1": {"id": "w1", "title": string, "description": string, "type": one of ${WIDGET_TYPES.join(", ")}, "properties": object, "config": {"query": ClickHouse SQL}}, ...}, "layouts": {"lg": [{"i": widget key, "x": 0-11, "y": integer, "w": 1-12, "h": 1-6}]}}.`,
	'Properties by type: STAT_CARD {"value": "0.<column>"}; LINE_CHART and BAR_CHART {"xAxis": "<column>", "yAxis": "<column>"}; AREA_CHART {"xAxis": "<column>", "yAxes": [{"key": "<column>"}]}; PIE_CHART {"labelPath": "<column>", "valuePath": "<column>"}; TABLE {}.',
	`At most ${DASHBOARD_MAX_WIDGETS} widgets. Each query is one read-only SELECT over the tables below, no semicolon, no SETTINGS or FORMAT, no system tables or table functions.`,
	"Filter time with Timestamp >= parseDateTimeBestEffort('{{filter.timeLimit.start}}') AND Timestamp <= parseDateTimeBestEffort('{{filter.timeLimit.end}}') so the dashboard's time picker applies.",
	"For a STAT_CARD return one row. For charts return a time or category column first and numeric columns after it. Durations are nanoseconds: divide by 1e6 for milliseconds.",
	"Tables:",
	...DASHBOARD_TABLES,
].join(" ");

export type DashboardDraft = { dashboard: NormalizedDashboardImport; widgets: { key: string; title: string; type: string; query: string }[] };

/** A model's dashboard answer, validated like an import, every widget's SQL checked by the widget validator. */
export function validateDashboardDraft(raw: unknown): { ok: true; draft: DashboardDraft } | { ok: false; error: string } {
	const m = getMessage();
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: m.BUILDER_NO_DEFINITION };
	const normalized = normalizeImportedDashboard({ ...(raw as object), formatVersion: 2, isPinned: false, isMainDashboard: false });
	if ("err" in normalized) return { ok: false, error: normalized.err };
	const entries = Object.entries(normalized.data.widgets);
	if (!entries.length) return { ok: false, error: m.BUILDER_NO_WIDGETS };
	if (entries.length > DASHBOARD_MAX_WIDGETS) return { ok: false, error: m.BUILDER_TOO_MANY_WIDGETS(DASHBOARD_MAX_WIDGETS) };
	const widgets: DashboardDraft["widgets"] = [];
	for (const [key, w] of entries) {
		if (!(WIDGET_TYPES as readonly string[]).includes(w.type)) return { ok: false, error: m.BUILDER_WIDGET_TYPE(w.title || key) };
		const query = typeof w.config?.query === "string" ? w.config.query : "";
		const check = validateWidgetSql(query);
		if (!query.trim() || !check.valid) return { ok: false, error: m.BUILDER_WIDGET_SQL(w.title || key, check.error || m.WIDGET_QUERY_ONLY_SELECT) };
		widgets.push({ key, title: w.title, type: w.type, query });
	}
	return { ok: true, draft: { dashboard: normalized.data, widgets } };
}

type Scope = { organisationId: string; databaseConfigId: string };

/** Checks a description from a request body; null when it is not usable text. */
export function parseDescription(body: unknown): string | null {
	const d = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).description : undefined;
	if (typeof d !== "string") return null;
	const text = d.trim();
	return text.length >= 3 && text.length <= DESCRIPTION_MAX ? text : null;
}

async function draft<T>(scope: Scope, kind: "rule" | "dashboard", description: string, validate: (raw: unknown) => { ok: true; draft: T } | { ok: false; error: string }, now: Date): Promise<DraftOutcome<T>> {
	const result = await runAnalystTask({
		organisationId: scope.organisationId,
		databaseConfigId: scope.databaseConfigId,
		feature: "analyst.builder",
		subject: { type: kind === "rule" ? "alert_rule_draft" : "dashboard_draft", id: scope.databaseConfigId },
		now: () => now,
		maxSteps: 1,
		maxOutputTokens: MAX_OUTPUT_TOKENS,
		prepare: async ({ pseudonymiser }) => ({
			system: kind === "rule" ? `${RULE_SYSTEM_PROMPT}\n${ruleCatalog()}` : DASHBOARD_SYSTEM_PROMPT,
			brief: `Description: ${redactSecrets(pseudonymiser.text(description))}`,
			wrapUp: "Answer now with only the JSON object.",
			inputSummary: { kind, descriptionLength: description.length },
		}),
	});
	if (result.status === "refused") return { status: "refused", reason: result.reason };
	if (result.status === "failed") return { status: "failed", errorCode: result.errorCode };
	const raw = extractJson(revealText(result.text, result.subjects));
	const checked = validate(raw);
	if (!checked.ok) return { status: "invalid", error: checked.error };
	return { status: "ok", draft: checked.draft, model: result.model };
}

export const draftAlertRule = (scope: Scope, description: string, now = new Date()) => draft(scope, "rule", description, validateRuleDraft, now);
export const draftDashboard = (scope: Scope, description: string, now = new Date()) => draft(scope, "dashboard", description, validateDashboardDraft, now);
