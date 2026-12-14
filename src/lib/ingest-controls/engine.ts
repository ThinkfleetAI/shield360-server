import { anyValueToString } from "@/lib/platform/otlp/rows";
import { logSeverityNumber, sampledIn, traceIdHex } from "@/lib/platform/spam-filters/engine";
import { SEVERITY_RANGES } from "@/lib/platform/spam-filters/model";
import { UNKNOWN_SERVICE, type Cap, type IngestSignal, type LabelRule } from "@/lib/ingest-controls/model";

// SHIELD: ingest caps — applying an environment's caps and label rules to a
// decoded OTLP export request, in place, and counting every decision.
//
// For each record (a span, a log record, a metric data point):
//   1. label rules take their attributes off it (counted as labelsDropped);
//   2. its service's cap applies, or the every-service cap: with keepErrors
//      a failing record is kept; otherwise keepPercent samples it (by the
//      trace id, or the series), then once the cap's day is used up only
//      overflowKeepPercent is kept (sampled the same way) and the rest is
//      dropped as "capped";
//   3. what is kept counts against the cap at once, so one batch cannot run
//      far past it.
// `used(capId)` is the cap's count today before this batch (store.ts reads it
// from every pod's flushed counts). Records are never changed beyond the
// attributes a label rule names. Pure.

type Obj = Record<string, unknown>;
const list = (v: unknown): Obj[] => (Array.isArray(v) ? (v as Obj[]) : []);
const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});

export type CompiledControls = {
	caps: Record<IngestSignal, { byService: Map<string, Cap>; all: Cap | null }>;
	labels: Record<IngestSignal, LabelRule[]>;
};

export function compileControls(caps: readonly Cap[], labels: readonly LabelRule[]): CompiledControls {
	const out: CompiledControls = {
		caps: { spans: { byService: new Map(), all: null }, logs: { byService: new Map(), all: null }, metrics: { byService: new Map(), all: null } },
		labels: { spans: [], logs: [], metrics: [] },
	};
	for (const cap of caps) {
		if (!cap.enabled) continue;
		if (cap.service) out.caps[cap.signal].byService.set(cap.service, cap);
		else out.caps[cap.signal].all = cap;
	}
	for (const rule of labels) if (rule.enabled) out.labels[rule.signal].push(rule);
	return out;
}

export const hasControls = (c: CompiledControls) =>
	(["spans", "logs", "metrics"] as const).some((s) => c.caps[s].all || c.caps[s].byService.size || c.labels[s].length);

export type UsageCount = {
	received: number;
	kept: number;
	capped: number;
	sampled: number;
	labelsDropped: number;
	bytes: number;
	/** SHIELD: four-pillar billing — dropped because a paid plan's abuse ceiling was reached (never silently). */
	cappedCeiling: number;
};
export const emptyUsage = (): UsageCount => ({ received: 0, kept: 0, capped: 0, sampled: 0, labelsDropped: 0, bytes: 0, cappedCeiling: 0 });

/** A log record's size as stored, roughly: its body and attribute keys and values. */
export function logBytes(record: Obj): number {
	let n = anyValueToString(record.body).length;
	for (const a of list(record.attributes)) n += String(a?.key ?? "").length + anyValueToString(a?.value).length;
	return n + 64;
}

export type ControlOutcome = {
	signal: IngestSignal;
	/** By service. */
	usage: Map<string, UsageCount>;
	/** Records kept against each cap in this request. */
	capKept: Map<string, number>;
	/** SHIELD: four-pillar billing — what this request kept against the plan cap (records, or bytes for logs), and what the plan cap dropped. */
	planKept: number;
	planCapped: number;
};

/**
 * SHIELD: four-pillar billing — the Free plan's monthly allowance for one
 * signal, applied after the environment's own controls: once the month's use
 * (`used`, across the organization) and this request reach `limit`, every
 * further record is dropped and counted as capped, errors included (a hard
 * cap). Logs are measured in bytes (logBytes), the rest in records. Paid
 * plans never pass one.
 */
export type PlanCap = {
	limit: number;
	unit: "records" | "bytes";
	used: number;
	/** SHIELD: four-pillar billing — "free": the Free allowance (counted as capped); "ceiling": a paid plan's abuse ceiling (counted as cappedCeiling). */
	kind?: "free" | "ceiling";
};

function serviceOf(resource: Obj): string {
	for (const a of list(resource.attributes)) {
		if (a?.key === "service.name") {
			const v = anyValueToString(a.value);
			if (v) return v.slice(0, 256);
		}
	}
	return UNKNOWN_SERVICE;
}

/** Takes the named attributes off a list in place; answers how many went. */
function dropAttributes(holder: Obj, labels: readonly string[]): number {
	if (!labels.length || !Array.isArray(holder.attributes)) return 0;
	const before = (holder.attributes as Obj[]).length;
	holder.attributes = (holder.attributes as Obj[]).filter((a) => !(a && typeof a.key === "string" && labels.includes(a.key)));
	return before - (holder.attributes as Obj[]).length;
}

type Decide = { capFor: (service: string) => Cap | null; used: (capId: string) => number; capKept: Map<string, number>; plan: PlanCap | null; outcome: ControlOutcome };

/** SHIELD: four-pillar billing — the environment's own controls, then the plan cap. `size` is the record's measure for the plan cap. */
function decide(d: Decide, service: string, key: string, error: boolean, u: UsageCount, size = 1): boolean {
	if (!decideOwn(d, service, key, error, u)) return false;
	const plan = d.plan;
	if (!plan) return true;
	const measure = plan.unit === "bytes" ? size : 1;
	if (plan.used + d.outcome.planKept + measure <= plan.limit) {
		d.outcome.planKept += measure;
		return true;
	}
	// Kept by the environment's controls, dropped by the plan: counted as capped (Free) or capped_ceiling (a paid plan's abuse ceiling).
	u.kept -= 1;
	if (plan.kind === "ceiling") u.cappedCeiling += 1;
	else u.capped += 1;
	d.outcome.planCapped += 1;
	const cap = d.capFor(service);
	if (cap && d.capKept.has(cap.id)) d.capKept.set(cap.id, Math.max(0, (d.capKept.get(cap.id) ?? 0) - 1));
	return false;
}

/** Whether the environment's own controls keep one record; counts into `u`. */
function decideOwn(d: Decide, service: string, key: string, error: boolean, u: UsageCount): boolean {
	u.received += 1;
	const cap = d.capFor(service);
	if (!cap) {
		u.kept += 1;
		return true;
	}
	const count = () => d.capKept.set(cap.id, (d.capKept.get(cap.id) ?? 0) + 1);
	if (cap.keepErrors && error) {
		u.kept += 1;
		count();
		return true;
	}
	if (cap.keepPercent < 100 && !sampledIn(`${cap.id}:${key}`, cap.keepPercent)) {
		u.sampled += 1;
		return false;
	}
	if (cap.dailyLimit !== null && d.used(cap.id) + (d.capKept.get(cap.id) ?? 0) >= cap.dailyLimit) {
		if (cap.overflowKeepPercent > 0 && sampledIn(`${cap.id}:over:${key}`, cap.overflowKeepPercent)) {
			u.kept += 1;
			count();
			return true;
		}
		u.capped += 1;
		return false;
	}
	u.kept += 1;
	count();
	return true;
}

function usageFor(map: Map<string, UsageCount>, service: string): UsageCount {
	let u = map.get(service);
	if (!u) map.set(service, (u = emptyUsage()));
	return u;
}

function spanError(span: Obj): boolean {
	const code = obj(span.status).code;
	return code === 2 || code === "STATUS_CODE_ERROR" || code === "2";
}

const POINT_KINDS = ["gauge", "sum", "histogram", "exponentialHistogram", "summary"] as const;

function pointsHolder(metric: Obj): Obj | null {
	for (const kind of POINT_KINDS) {
		const data = metric[kind];
		if (data && typeof data === "object") return data as Obj;
	}
	return null;
}

function attrSignature(attributes: unknown): string {
	return list(attributes)
		.map((a) => `${String(a?.key ?? "")}=${anyValueToString(a?.value)}`)
		.sort()
		.join(",");
}

/**
 * Applies the controls to one decoded request in place. `used` answers a
 * cap's count today before this request.
 */
export function applyControls(
	compiled: CompiledControls,
	otlpSignal: "traces" | "logs" | "metrics",
	request: Obj,
	used: (capId: string) => number,
	// SHIELD: four-pillar billing — the Free plan's cap for this signal, if any.
	plan: PlanCap | null = null
): ControlOutcome {
	const signal: IngestSignal = otlpSignal === "traces" ? "spans" : otlpSignal;
	const outcome: ControlOutcome = { signal, usage: new Map(), capKept: new Map(), planKept: 0, planCapped: 0 };
	const caps = compiled.caps[signal];
	const d: Decide = { capFor: (service) => caps.byService.get(service) ?? caps.all, used, capKept: outcome.capKept, plan, outcome };
	const labelRules = compiled.labels[signal];
	const everyRecord = labelRules.filter((r) => !r.metric).map((r) => r.label);

	if (signal === "spans") {
		for (const rs of list(request.resourceSpans)) {
			const resource = obj(rs.resource);
			const service = serviceOf(resource);
			const u = usageFor(outcome.usage, service);
			for (const ss of list(rs.scopeSpans)) {
				if (!Array.isArray(ss.spans)) continue;
				ss.spans = (ss.spans as Obj[]).filter((span) => {
					if (!span || typeof span !== "object") return false;
					u.labelsDropped += dropAttributes(span, everyRecord);
					const key = traceIdHex(span.traceId) || String(span.spanId ?? "");
					return decide(d, service, key, spanError(span), u);
				});
			}
		}
	} else if (signal === "logs") {
		for (const rl of list(request.resourceLogs)) {
			const resource = obj(rl.resource);
			const service = serviceOf(resource);
			const u = usageFor(outcome.usage, service);
			for (const sl of list(rl.scopeLogs)) {
				if (!Array.isArray(sl.logRecords)) continue;
				sl.logRecords = (sl.logRecords as Obj[]).filter((record) => {
					if (!record || typeof record !== "object") return false;
					u.labelsDropped += dropAttributes(record, everyRecord);
					const trace = traceIdHex(record.traceId);
					const key = trace || `${String(record.timeUnixNano ?? record.observedTimeUnixNano ?? "")}:${anyValueToString(record.body).slice(0, 256)}`;
					const size = logBytes(record);
					const keep = decide(d, service, key, logSeverityNumber(record) >= SEVERITY_RANGES.ERROR[0], u, size);
					if (keep) u.bytes += size;
					return keep;
				});
			}
		}
	} else {
		for (const rm of list(request.resourceMetrics)) {
			const resource = obj(rm.resource);
			// A rule for every metric may take a resource attribute off too.
			const resourceDropped = dropAttributes(resource, everyRecord);
			const service = serviceOf(resource);
			const u = usageFor(outcome.usage, service);
			u.labelsDropped += resourceDropped;
			for (const sm of list(rm.scopeMetrics)) {
				if (!Array.isArray(sm.metrics)) continue;
				sm.metrics = (sm.metrics as Obj[]).filter((metric) => {
					if (!metric || typeof metric !== "object") return false;
					const name = typeof metric.name === "string" ? metric.name : "";
					const labels = [...everyRecord, ...labelRules.filter((r) => r.metric && r.metric === name).map((r) => r.label)];
					const holder = pointsHolder(metric);
					if (!holder || !Array.isArray(holder.dataPoints)) return true;
					holder.dataPoints = (holder.dataPoints as Obj[]).filter((point) => {
						if (!point || typeof point !== "object") return false;
						u.labelsDropped += dropAttributes(point, labels);
						// The series decides, so a sampled series is kept or dropped whole.
						return decide(d, service, `${name}|${attrSignature(point.attributes)}`, false, u);
					});
					return (holder.dataPoints as Obj[]).length > 0;
				});
			}
		}
	}
	return outcome;
}
