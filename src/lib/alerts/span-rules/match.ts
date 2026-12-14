import { isSensitiveAttributeKey } from "./attributes";
import type { SpanCondition } from "./fields";

// SHIELD: one span, described by the fields span rules name, and whether a
// rule's conditions hold for it.
//
// Ported from upstream OpenLIT 89aaf4f3e (src/client/src/lib/platform/
// realtime/match.ts), renamed, with the span read from a trace row rather
// than a bus message. The collector's processor (alerts_match.go) is the same
// logic in Go; the platform uses this one for the telemetry it writes itself
// (lib/platform/otlp/write.ts) — every tenant but the bundled collector's.

export type SpanSignal = {
	service: string;
	spanName: string;
	operation: string;
	provider: string;
	model: string;
	environment: string;
	/** "ok" | "error" | "unset" */
	status: string;
	httpStatus: number | null;
	durationMs: number;
	inputTokens: number | null;
	outputTokens: number | null;
	totalTokens: number | null;
	cost: number | null;
	traceId: string;
	spanId: string;
	/** Span attributes over resource attributes, sensitive keys never included. */
	attributes: Record<string, string>;
};

const TEXT_LIMIT = 256;

const text = (value: unknown) => (typeof value === "string" ? value.slice(0, TEXT_LIMIT) : "");

function numberOf(value: unknown): number | null {
	if (value === undefined || value === null || value === "") return null;
	const n = typeof value === "number" ? value : Number(String(value).trim());
	return Number.isFinite(n) ? n : null;
}

const STATUS: Record<string, string> = { Error: "error", Ok: "ok", STATUS_CODE_ERROR: "error", STATUS_CODE_OK: "ok" };

/**
 * A span from a trace row as the exporter shapes it (lib/platform/otlp/rows.ts):
 * ResourceAttributes and SpanAttributes are string maps, Duration nanoseconds.
 */
export function signalFromTraceRow(row: Record<string, unknown>): SpanSignal {
	const resource = (row.ResourceAttributes && typeof row.ResourceAttributes === "object" ? row.ResourceAttributes : {}) as Record<string, unknown>;
	const span = (row.SpanAttributes && typeof row.SpanAttributes === "object" ? row.SpanAttributes : {}) as Record<string, unknown>;
	const pick = (...keys: string[]) => {
		for (const key of keys) {
			const value = span[key] ?? resource[key];
			if (value !== undefined && value !== null && value !== "") return String(value);
		}
		return "";
	};
	const attributes: Record<string, string> = {};
	for (const source of [resource, span]) {
		for (const [key, value] of Object.entries(source)) {
			if (isSensitiveAttributeKey(key) || value === undefined || value === null) continue;
			attributes[key] = String(value).slice(0, TEXT_LIMIT);
		}
	}
	const input = numberOf(pick("gen_ai.usage.input_tokens"));
	const output = numberOf(pick("gen_ai.usage.output_tokens"));
	const total = numberOf(pick("gen_ai.usage.total_tokens")) ?? (input !== null || output !== null ? (input || 0) + (output || 0) : null);
	return {
		service: text(row.ServiceName) || text(resource["service.name"]),
		spanName: text(row.SpanName),
		operation: text(pick("gen_ai.operation.name")),
		provider: text(pick("gen_ai.provider.name", "gen_ai.system")),
		model: text(pick("gen_ai.request.model", "gen_ai.response.model")),
		environment: text(pick("deployment.environment", "deployment.environment.name")),
		status: STATUS[String(row.StatusCode)] || "unset",
		httpStatus: numberOf(pick("http.response.status_code", "http.status_code")),
		durationMs: (numberOf(row.Duration) || 0) / 1e6,
		inputTokens: input,
		outputTokens: output,
		totalTokens: total,
		cost: numberOf(pick("gen_ai.usage.cost")),
		traceId: text(row.TraceId),
		spanId: text(row.SpanId),
		attributes,
	};
}

/** A string field's value, or undefined when the span does not have it. */
export function stringField(signal: SpanSignal, field: string): string | undefined {
	switch (field) {
		case "service":
			return signal.service;
		case "model":
			return signal.model;
		case "provider":
			return signal.provider;
		case "operation":
			return signal.operation;
		case "status":
			return signal.status;
		case "environment":
			return signal.environment;
		case "span_name":
			return signal.spanName;
	}
	if (isSensitiveAttributeKey(field)) return undefined;
	return Object.prototype.hasOwnProperty.call(signal.attributes, field) ? signal.attributes[field] : undefined;
}

/** A number field's value, or undefined when the span does not have it. */
export function numberField(signal: SpanSignal, field: string): number | undefined {
	const known: Record<string, number | null> = {
		http_status: signal.httpStatus,
		duration_ms: signal.durationMs,
		input_tokens: signal.inputTokens,
		output_tokens: signal.outputTokens,
		total_tokens: signal.totalTokens,
		cost: signal.cost,
	};
	if (field in known) return known[field] ?? undefined;
	if (isSensitiveAttributeKey(field)) return undefined;
	const n = numberOf(signal.attributes[field]);
	return n ?? undefined;
}

function compare(op: string, value: number, threshold: number): boolean {
	switch (op) {
		case "gt":
			return value > threshold;
		case "gte":
			return value >= threshold;
		case "lt":
			return value < threshold;
		case "lte":
			return value <= threshold;
	}
	return false;
}

export function conditionMatches(signal: SpanSignal, condition: SpanCondition): boolean {
	const values = condition.values || [];
	if (condition.op === "gt" || condition.op === "gte" || condition.op === "lt" || condition.op === "lte") {
		const value = numberField(signal, condition.field);
		const threshold = Number(values[0]);
		if (value === undefined || !values.length || !Number.isFinite(threshold)) return false;
		return compare(condition.op, value, threshold);
	}
	let value = stringField(signal, condition.field);
	if (value === undefined) {
		const n = numberField(signal, condition.field);
		if (n === undefined) return false;
		value = String(n);
	}
	const lower = value.toLowerCase();
	const has = (candidate: string) => candidate.toLowerCase() === lower;
	switch (condition.op) {
		case "exists":
			return value !== "" && value !== "0";
		case "eq":
		case "in":
			return values.some(has);
		case "neq":
			return values.length > 0 && !values.some(has);
		case "not_in":
			return value !== "" && !values.some(has);
		case "contains":
			return values.length > 0 && lower.includes(values[0].toLowerCase());
	}
	return false;
}

/** True when every condition holds. */
export function signalMatches(signal: SpanSignal, conditions: SpanCondition[]): boolean {
	return conditions.every((condition) => conditionMatches(signal, condition));
}

/** The span's value for each group-by field, "" where it has none. */
export function groupOf(signal: SpanSignal, groupBy: string[]): Record<string, string> {
	const out: Record<string, string> = {};
	for (const field of groupBy) {
		const value = stringField(signal, field) ?? (numberField(signal, field) !== undefined ? String(numberField(signal, field)) : "");
		out[field] = value.slice(0, TEXT_LIMIT);
	}
	return out;
}
