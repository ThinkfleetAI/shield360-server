import getMessage from "@/constants/messages";

// SHIELD: ingest caps — what a cap and a label rule are, and checking one
// before it is saved. Pure and client-safe.
//
// A cap belongs to one signal of one environment, for every service ("") or
// one service, and does up to two things to what enters:
//
//   keepPercent          sampling, always: that share is kept, by a hash of
//                        the trace id (spans and logs of a trace together) or
//                        of the series (metric data points), so every pod and
//                        batch decides the same;
//   dailyLimit           the records (spans, log records, metric data points)
//                        kept in a UTC day; past it, overflowKeepPercent of
//                        what arrives is kept (0: nothing).
//
// With keepErrors, error spans and ERROR/FATAL logs are always kept (and
// still count). A service's own cap wins over the every-service one. A label
// rule takes one attribute off a signal's records (or one metric's data
// points) as they enter. Nothing is capped until a cap exists.

export const INGEST_SIGNALS = ["spans", "logs", "metrics"] as const;
export type IngestSignal = (typeof INGEST_SIGNALS)[number];
export const isIngestSignal = (v: unknown): v is IngestSignal => typeof v === "string" && (INGEST_SIGNALS as readonly string[]).includes(v);

export const INGEST_LIMITS = Object.freeze({
	caps: 50,
	labelRules: 100,
	serviceLength: 256,
	labelLength: 128,
	metricLength: 256,
	maxDailyLimit: 1e13,
	/** Services counted per environment, signal and day; the rest are "(other)". */
	servicesPerDay: 200,
});

/** What the meter calls telemetry with no service.name. */
export const UNKNOWN_SERVICE = "(unknown)";
export const OTHER_SERVICES = "(other)";

export type CapInput = {
	signal: IngestSignal;
	service: string;
	dailyLimit: number | null;
	keepPercent: number;
	overflowKeepPercent: number;
	keepErrors: boolean;
	enabled: boolean;
};
export type Cap = CapInput & { id: string };

export type LabelRuleInput = { signal: IngestSignal; metric: string; label: string; enabled: boolean };
export type LabelRule = LabelRuleInput & { id: string };

export const CAP_ID = /^[a-z0-9]{8,40}$/;
/** OpenTelemetry-style attribute names, bounded. */
const LABEL = /^[A-Za-z0-9_.:@/-]{1,128}$/;
const METRIC = /^[A-Za-z0-9_.:/-]{1,256}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
/** Attributes a label rule may not take off: Shield360's own, and what attribution and tenancy read. */
const PROTECTED_LABELS = new Set(["service.name", "deployment.environment", "deployment.environment.name", "le"]);
export const isProtectedLabel = (label: string) => PROTECTED_LABELS.has(label) || label.startsWith("shield360.");

type Result<T> = [string | null, T | null];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function intIn(v: unknown, min: number, max: number): number | null {
	const n = typeof v === "string" && v.trim() ? Number(v) : v;
	return typeof n === "number" && Number.isInteger(n) && n >= min && n <= max ? n : null;
}

export function parseCapInput(body: unknown): Result<CapInput> {
	const m = getMessage();
	if (!isObj(body)) return [m.INGEST_CAP_INVALID, null];
	if (!isIngestSignal(body.signal)) return [m.INGEST_CAP_SIGNAL, null];
	const service = body.service === undefined || body.service === null ? "" : typeof body.service === "string" ? body.service.trim() : null;
	if (service === null || service.length > INGEST_LIMITS.serviceLength || CONTROL.test(service)) return [m.INGEST_CAP_SERVICE, null];
	let dailyLimit: number | null = null;
	if (body.dailyLimit !== undefined && body.dailyLimit !== null && body.dailyLimit !== "") {
		dailyLimit = intIn(body.dailyLimit, 1, INGEST_LIMITS.maxDailyLimit);
		if (dailyLimit === null) return [m.INGEST_CAP_LIMIT, null];
	}
	const keepPercent = body.keepPercent === undefined ? 100 : intIn(body.keepPercent, 1, 100);
	if (keepPercent === null) return [m.INGEST_CAP_KEEP_PERCENT, null];
	const overflowKeepPercent = body.overflowKeepPercent === undefined ? 0 : intIn(body.overflowKeepPercent, 0, 99);
	if (overflowKeepPercent === null) return [m.INGEST_CAP_OVERFLOW_PERCENT, null];
	if (dailyLimit === null && keepPercent === 100) return [m.INGEST_CAP_NOTHING, null];
	const keepErrors = body.keepErrors === undefined ? true : body.keepErrors;
	const enabled = body.enabled === undefined ? true : body.enabled;
	if (typeof keepErrors !== "boolean" || typeof enabled !== "boolean") return [m.INGEST_CAP_INVALID, null];
	return [null, { signal: body.signal, service, dailyLimit, keepPercent, overflowKeepPercent, keepErrors, enabled }];
}

export function parseLabelRuleInput(body: unknown): Result<LabelRuleInput> {
	const m = getMessage();
	if (!isObj(body)) return [m.INGEST_LABEL_INVALID, null];
	if (!isIngestSignal(body.signal)) return [m.INGEST_CAP_SIGNAL, null];
	const label = typeof body.label === "string" ? body.label.trim() : "";
	if (!LABEL.test(label)) return [m.INGEST_LABEL_NAME, null];
	if (isProtectedLabel(label)) return [m.INGEST_LABEL_PROTECTED(label), null];
	const metric = body.metric === undefined || body.metric === null ? "" : typeof body.metric === "string" ? body.metric.trim() : null;
	if (metric === null || (metric !== "" && !METRIC.test(metric))) return [m.INGEST_LABEL_METRIC, null];
	if (metric && body.signal !== "metrics") return [m.INGEST_LABEL_METRIC, null];
	const enabled = body.enabled === undefined ? true : body.enabled;
	if (typeof enabled !== "boolean") return [m.INGEST_LABEL_INVALID, null];
	return [null, { signal: body.signal, metric, label, enabled }];
}

/** A stored cap row as a cap (BigInt limits as numbers). Null when it no longer passes the checks. */
export function storedCap(row: { id: string; signal: string; service: string; dailyLimit: bigint | number | null; keepPercent: number; overflowKeepPercent: number; keepErrors: boolean; enabled: boolean }): Cap | null {
	const [err, input] = parseCapInput({ ...row, dailyLimit: row.dailyLimit === null ? null : Number(row.dailyLimit) });
	return err || !input ? null : { ...input, id: row.id };
}

export function storedLabelRule(row: { id: string; signal: string; metric: string; label: string; enabled: boolean }): LabelRule | null {
	const [err, input] = parseLabelRuleInput(row);
	return err || !input ? null : { ...input, id: row.id };
}

/** Which signal an OTLP export is. */
export const signalOfOtlp = (otlp: "traces" | "logs" | "metrics"): IngestSignal => (otlp === "traces" ? "spans" : otlp);
