// SHIELD: log retention — how long the automatically generated logs are kept.
// Pure: no database, safe to import from client code.
//
// The trace and log tables keep rows for the deployment's minimal default
// (OTEL_TTL_HOURS, 730 hours, about 30 days) unless the organisation chooses
// longer. The EU AI Act asks providers (Art. 19(1)) and deployers (Art. 26(6))
// to keep the logs their high-risk systems generate for at least six months,
// so "EU AI Act logs" is a preset that raises them to 183 days.
//
// How long logs are kept is not what they hold: prompts, responses and tool
// content stay governed by the content settings (model.ts). Keeping logs
// longer keeps longer exactly what is already stored, nothing more.
//
// The organisation sets the period; an environment may keep logs for less,
// never more, as with every other retention setting:
//
//     effective = min(organisation ?? default, override ?? organisation)
//
// An override longer than the organisation is refused when written and
// clamped again when read.

import { OTEL_TABLES, OTEL_TTL_HOURS } from "@/lib/platform/otlp/schema";
import { CONTROL_TARGETS } from "@/lib/platform/governance/controls/types";

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_HOURS = 24;

/** The deployment's minimal default, in hours (the collector config's `ttl: 730h`). */
export const DEFAULT_LOG_RETENTION_HOURS = OTEL_TTL_HOURS;

/** EU AI Act Art. 19(1), 26(6): at least six months, the same target the check holds to. */
export const EU_AI_ACT_LOG_RETENTION_DAYS: number = CONTROL_TARGETS.logRetentionMinDays;

/** The longest period that can be chosen: ten years. */
export const MAX_LOG_RETENTION_DAYS = 3650;

export const LOG_RETENTION_PRESETS = ["default", "eu_ai_act_logs"] as const;
export type LogRetentionPreset = (typeof LOG_RETENTION_PRESETS)[number];

/** Days each preset sets; null is the deployment's default. */
export const LOG_RETENTION_PRESET_DAYS: Record<LogRetentionPreset, number | null> = {
	default: null,
	eu_ai_act_logs: EU_AI_ACT_LOG_RETENTION_DAYS,
};

/** Settings → Data retention, opening the EU AI Act logs preset (its effect is shown before it is applied). */
export const LOG_RETENTION_PRESET_HREF = "/settings/data-retention?preset=eu_ai_act_logs#log-retention";

/** EU AI Act roles that keep logs: providers (Art. 19(1)) and deployers (Art. 26(6)). */
export const LOG_KEEPING_EU_ROLES: readonly string[] = ["provider", "deployer"];

/** The EU AI Act check the preset answers. */
export const EU_LOG_RETENTION_CHECK_ID = "logs.retained_six_months";

/** Suggest the preset: a role that keeps logs is recorded and the six-month check is a gap. */
export function suggestsEuLogRetentionPreset(roles: readonly string[], controls: readonly { checks: readonly { id: string; status: string }[] }[]): boolean {
	return roles.some((r) => LOG_KEEPING_EU_ROLES.includes(r)) && controls.some((c) => c.checks.some((k) => k.id === EU_LOG_RETENTION_CHECK_ID && k.status === "gap"));
}

export const isLogRetentionPreset = (value: unknown): value is LogRetentionPreset => typeof value === "string" && (LOG_RETENTION_PRESETS as readonly string[]).includes(value);

/**
 * The tables that hold the logs EU AI Act Art. 12 and 19 mean — spans, the
 * trace index the trace pages look spans up by, and OpenTelemetry log events
 * (AI log events among them) — and the column each one's TTL counts from,
 * exactly as the exporter's DDL has it (otlp/schema.ts). Metrics are not logs
 * and keep the default.
 */
export const LOG_RETENTION_TABLES = [
	{ table: OTEL_TABLES.traces, kind: "traces", expression: "toDateTime(Timestamp)" },
	{ table: OTEL_TABLES.tracesTraceIdTs, kind: "trace_index", expression: "toDateTime(Start)" },
	{ table: OTEL_TABLES.logs, kind: "logs", expression: "TimestampTime" },
] as const;
export type LogRetentionTable = (typeof LOG_RETENTION_TABLES)[number];
export type LogRetentionTableKind = LogRetentionTable["kind"];

/** Hours a period of `days` keeps rows; null is the default. */
export function logRetentionHours(days: number | null | undefined): number {
	return typeof days === "number" ? days * DAY_HOURS : DEFAULT_LOG_RETENTION_HOURS;
}

/** The period that applies to an environment: the organisation's, shortened by its override. */
export function effectiveLogRetentionHours(organisationDays: number | null | undefined, overrideDays: number | null | undefined): number {
	const organisation = logRetentionHours(organisationDays);
	return typeof overrideDays === "number" ? Math.min(organisation, overrideDays * DAY_HOURS) : organisation;
}

/** Does a period of `hours` keep logs the six months EU AI Act Art. 19 and 26 ask for? */
export function meetsEuLogRetention(hours: number | null): boolean {
	return hours === null || Math.floor(hours / DAY_HOURS) >= EU_AI_ACT_LOG_RETENTION_DAYS;
}

/** Whole days in `hours`, rounded down as the check rounds them. */
export const hoursToDays = (hours: number) => Math.floor(hours / DAY_HOURS);

const isDays = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= MAX_LOG_RETENTION_DAYS;

export type LogRetentionParse = { ok: true; value: number | null; preset: LogRetentionPreset | null } | { ok: false; reason: "shape" | "widens" };

/**
 * The organisation's period from a request: `{ preset }` or `{ days }`, where
 * days is a whole number from 1 to 3650 or null for the default.
 */
export function parseLogRetention(input: unknown): LogRetentionParse {
	if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, reason: "shape" };
	const body = input as Record<string, unknown>;
	if (body.preset !== undefined) {
		if (!isLogRetentionPreset(body.preset)) return { ok: false, reason: "shape" };
		return { ok: true, value: LOG_RETENTION_PRESET_DAYS[body.preset], preset: body.preset };
	}
	if (body.days === null) return { ok: true, value: null, preset: null };
	if (!isDays(body.days)) return { ok: false, reason: "shape" };
	return { ok: true, value: body.days, preset: null };
}

/**
 * An environment's period from a request, against the organisation's: null
 * follows the organisation; a number must keep logs no longer than the
 * organisation does. Equal to the organisation it overrides nothing (null).
 */
export function validateLogRetentionOverride(input: unknown, organisationDays: number | null): LogRetentionParse {
	if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, reason: "shape" };
	const days = (input as Record<string, unknown>).days;
	if (days === null || days === undefined) return { ok: true, value: null, preset: null };
	if (!isDays(days)) return { ok: false, reason: "shape" };
	const organisation = logRetentionHours(organisationDays);
	if (days * DAY_HOURS > organisation) return { ok: false, reason: "widens" };
	return { ok: true, value: days * DAY_HOURS === organisation ? null : days, preset: null };
}

/** A stored column as a period: anything but a valid whole number of days reads as unset. */
export function logRetentionDaysFromRow(value: unknown): number | null {
	return isDays(value) ? value : null;
}

/**
 * The statement that sets one table's delete TTL to `hours`. MODIFY TTL
 * replaces the table's TTL whole, so running it twice changes nothing, and
 * ClickHouse re-evaluates the parts already written: rows past the new period
 * go at the next merge, and rows not yet deleted are kept for the longer one.
 */
export function logRetentionTtlQuery(table: LogRetentionTable, hours: number): string {
	if (!Number.isInteger(hours) || hours < 1 || hours > MAX_LOG_RETENTION_DAYS * DAY_HOURS) throw new Error(`Invalid log retention: ${hours} hours`);
	return `ALTER TABLE ${table.table} MODIFY TTL ${table.expression} + toIntervalHour(${hours})`;
}

// ---------------------------------------------------------------------------
// What a change would do, shown before it is confirmed.

export type LogRetentionEnvironment = {
	databaseConfigId: string;
	name: string;
	projectName: string | null;
	/** The environment's own shorter period; null follows the organisation. */
	overrideDays: number | null;
	/** What the tables keep now, read from ClickHouse; null when kept indefinitely, undefined when unread. */
	appliedHours?: number | null;
};

export type LogRetentionPreviewRow = {
	databaseConfigId: string;
	name: string;
	projectName: string | null;
	beforeHours: number;
	afterHours: number;
	appliedHours: number | null | undefined;
	/** The environment keeps less than the organisation chose, by its own setting. */
	narrowed: boolean;
	/** Rows older than the new period will be deleted. */
	deletes: boolean;
	meetsEuAiAct: boolean;
};

export type LogRetentionPreview = {
	beforeDays: number | null;
	afterDays: number | null;
	beforeHours: number;
	afterHours: number;
	tables: string[];
	environments: LogRetentionPreviewRow[];
	/** How many times as long rows are kept: about how much more the tables hold at the same volume. */
	storageFactor: number;
	changes: boolean;
};

export function previewLogRetention(beforeDays: number | null, afterDays: number | null, environments: LogRetentionEnvironment[]): LogRetentionPreview {
	const beforeHours = logRetentionHours(beforeDays);
	const afterHours = logRetentionHours(afterDays);
	const rows = environments.map((env) => {
		const before = effectiveLogRetentionHours(beforeDays, env.overrideDays);
		const after = effectiveLogRetentionHours(afterDays, env.overrideDays);
		const current = typeof env.appliedHours === "number" ? env.appliedHours : before;
		return {
			databaseConfigId: env.databaseConfigId,
			name: env.name,
			projectName: env.projectName,
			beforeHours: before,
			afterHours: after,
			appliedHours: env.appliedHours,
			narrowed: after < afterHours,
			deletes: after < current,
			meetsEuAiAct: meetsEuLogRetention(after),
		};
	});
	return {
		beforeDays,
		afterDays,
		beforeHours,
		afterHours,
		tables: LOG_RETENTION_TABLES.map((t) => t.table),
		environments: rows,
		storageFactor: Math.round((afterHours / beforeHours) * 10) / 10,
		changes: beforeHours !== afterHours || rows.some((r) => r.beforeHours !== r.afterHours || (r.appliedHours !== undefined && r.appliedHours !== r.afterHours)),
	};
}
