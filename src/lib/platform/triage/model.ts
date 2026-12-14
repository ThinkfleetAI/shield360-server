// SHIELD: log triage — what Triage compares and what Groups groups by,
// checked strictly. Client-safe: the views build requests with it and the
// routes refuse anything it does not accept with a 400.
//
// Triage: the target is the current filter plus a condition — "errors"
// (severity ERROR or above for logs, an error status for spans) or one filter
// clause a person chose. The baseline is the same filter without that
// condition, over the same window.

import { clauseApplies, parseFilterClauses, type FilterClause, type FilterField, type FilterScope, type FilterSignal } from "@/lib/platform/filter-query/model";

/** The signals Triage reads: logs (error lines against all lines) and traces (error spans against all spans). */
export const TRIAGE_SIGNALS = ["logs", "traces"] as const;
export type TriageSignal = (typeof TRIAGE_SIGNALS)[number];
export const isTriageSignal = (v: unknown): v is TriageSignal => typeof v === "string" && (TRIAGE_SIGNALS as readonly string[]).includes(v);

/** The window a view read: the newest part of the chosen range, and whether it was cut. */
export type ModeWindow = { start: string; end: string; clamped: boolean };
/** Why a result is not the whole picture: sampled, the window cut, or a budget reached. */
export type PartialReason = "sampled" | "window" | "budget";

export type TriageTarget = { kind: "errors" } | { kind: "clause"; clause: FilterClause };

export type TriageTargetResult = { ok: true; target: TriageTarget } | { ok: false };

/** A target from a request body; absent is "errors". */
export function parseTriageTarget(raw: unknown, signal: TriageSignal): TriageTargetResult {
	if (raw === undefined || raw === null) return { ok: true, target: { kind: "errors" } };
	if (typeof raw !== "object" || Array.isArray(raw)) return { ok: false };
	const { kind, clause } = raw as Record<string, unknown>;
	if (kind === "errors") return { ok: true, target: { kind: "errors" } };
	if (kind !== "clause") return { ok: false };
	const parsed = parseFilterClauses([clause]);
	if (!parsed.ok || !clauseApplies(parsed.clauses[0], signal)) return { ok: false };
	return { ok: true, target: { kind: "clause", clause: parsed.clauses[0] } };
}

const sameClause = (a: FilterClause, b: FilterClause) =>
	a.scope === b.scope && a.key === b.key && a.op === b.op && a.values.length === b.values.length && a.values.every((v, i) => v === b.values[i]);

/** The baseline's clauses: the filter without the target's own clause. */
export function baselineClauses(clauses: readonly FilterClause[], target: TriageTarget): FilterClause[] {
	if (target.kind !== "clause") return [...clauses];
	return clauses.filter((c) => !sameClause(c, target.clause));
}

/** The fixed fields Triage compares and Groups may group by, per signal. Bodies and ids are not. */
export const GROUP_FIELDS: Record<TriageSignal, readonly FilterField[]> = {
	logs: ["service", "severity", "scope_name"],
	traces: ["service", "span_name", "span_kind", "status", "scope_name"],
};

/** The field the target condition is about; it is not a candidate (it would always be 100%). */
export function targetField(target: TriageTarget, signal: TriageSignal): { scope: FilterScope; key: string } {
	if (target.kind === "clause") return { scope: target.clause.scope, key: target.clause.key };
	return { scope: "field", key: signal === "logs" ? "severity" : "status" };
}

export type GroupField = { scope: FilterScope; key: string };

/** A field to group by: a fixed field from GROUP_FIELDS, or an attribute or resource key. */
export function parseGroupField(raw: unknown, signal: TriageSignal): GroupField | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const { scope, key } = raw as Record<string, unknown>;
	const parsed = parseFilterClauses([{ scope, key, op: "exists", values: [] }]);
	if (!parsed.ok) return null;
	const field = { scope: parsed.clauses[0].scope, key: parsed.clauses[0].key };
	if (field.scope === "field" && !(GROUP_FIELDS[signal] as readonly string[]).includes(field.key)) return null;
	return field;
}
