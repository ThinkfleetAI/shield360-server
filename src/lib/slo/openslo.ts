import { parseAllDocuments, stringify } from "yaml";
import getMessage from "@/constants/messages";
import { parseSloInput, type SloInput } from "@/lib/slo/shared";

// SHIELD: SLOs as code — import and export one SLO as an OpenSLO v1 document
// (openslo.com, the format Dash0 accepts). Only what Shield360 can measure is
// accepted, and strictly: an SLO kind, one rolling window of 7d, 28d or 30d,
// occurrences budgeting, one objective, and an inline ratio indicator whose
// metric source is "Shield360" (availability, latency with thresholdMs, or
// uptime with uptimeMonitorId). Anything else is refused with what was wrong.
//
//   apiVersion: openslo/v1
//   kind: SLO
//   metadata: { name: checkout-availability, displayName: Checkout availability }
//   spec:
//     service: checkout
//     budgetingMethod: Occurrences
//     timeWindow: [{ duration: 28d, isRolling: true }]
//     objectives: [{ target: 0.999 }]
//     indicator:
//       metadata: { name: checkout-availability-sli }
//       spec:
//         ratioMetric:
//           counter: true
//           good:  { metricSource: { type: Shield360, spec: { indicator: availability } } }
//           total: { metricSource: { type: Shield360, spec: { indicator: availability } } }

export const OPENSLO_MAX_BYTES = 64 * 1024;
export const OPENSLO_SOURCE = "Shield360";
const NAME = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;
const WINDOWS: Record<string, number> = { "7d": 7, "28d": 28, "30d": 30 };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** A DNS-label name for metadata.name. */
export function openSloName(name: string, fallback: string): string {
	const slug = name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 63)
		.replace(/-+$/, "");
	return NAME.test(slug) ? slug : fallback;
}

export function toOpenSlo(slo: SloInput & { id: string }): string {
	const name = openSloName(slo.name, `slo-${slo.id.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 40) || "export"}`);
	const source = {
		type: OPENSLO_SOURCE,
		spec: {
			indicator: slo.indicator,
			...(slo.indicator === "latency" ? { thresholdMs: slo.latencyThresholdMs } : {}),
			...(slo.indicator === "uptime" ? { uptimeMonitorId: slo.uptimeMonitorId } : {}),
		},
	};
	const doc = {
		apiVersion: "openslo/v1",
		kind: "SLO",
		metadata: { name, displayName: slo.name },
		spec: {
			...(slo.description ? { description: slo.description } : {}),
			service: slo.service,
			budgetingMethod: "Occurrences",
			timeWindow: [{ duration: `${slo.windowDays}d`, isRolling: true }],
			objectives: [{ displayName: slo.name, target: Math.round(slo.target * 1000) / 100_000 }],
			indicator: {
				metadata: { name: `${name.slice(0, 59)}-sli` },
				// Two copies: one object twice would be written as a YAML alias, which import refuses.
				spec: { ratioMetric: { counter: true, good: { metricSource: structuredClone(source) }, total: { metricSource: structuredClone(source) } } },
			},
		},
	};
	return stringify(doc, { aliasDuplicateObjects: false });
}

/** An SLO from an OpenSLO document, or what is wrong with it. */
export function fromOpenSlo(text: unknown): [string | null, SloInput | null] {
	const m = getMessage();
	const bad = (reason: string): [string, null] => [m.SLO_OPENSLO_INVALID(reason), null];
	if (typeof text !== "string" || !text.trim()) return bad(m.SLO_OPENSLO_EMPTY);
	if (Buffer.byteLength(text, "utf8") > OPENSLO_MAX_BYTES) return bad(m.SLO_OPENSLO_TOO_LARGE(OPENSLO_MAX_BYTES / 1024));
	let docs;
	try {
		docs = parseAllDocuments(text, { uniqueKeys: true });
	} catch {
		return bad(m.SLO_OPENSLO_NOT_YAML);
	}
	if (!Array.isArray(docs) || docs.length !== 1) return bad(m.SLO_OPENSLO_ONE_DOCUMENT);
	const [doc] = docs;
	if (doc.errors.length) return bad(m.SLO_OPENSLO_NOT_YAML);
	let root: unknown;
	try {
		root = doc.toJS({ maxAliasCount: 0 });
	} catch {
		return bad(m.SLO_OPENSLO_NOT_YAML);
	}
	if (!isObj(root)) return bad(m.SLO_OPENSLO_NOT_YAML);
	if (root.apiVersion !== "openslo/v1") return bad(m.SLO_OPENSLO_FIELD("apiVersion"));
	if (root.kind !== "SLO") return bad(m.SLO_OPENSLO_FIELD("kind"));
	const meta = root.metadata;
	if (!isObj(meta) || typeof meta.name !== "string" || !NAME.test(meta.name)) return bad(m.SLO_OPENSLO_FIELD("metadata.name"));
	if (meta.displayName !== undefined && typeof meta.displayName !== "string") return bad(m.SLO_OPENSLO_FIELD("metadata.displayName"));
	const spec = root.spec;
	if (!isObj(spec)) return bad(m.SLO_OPENSLO_FIELD("spec"));
	if (spec.description !== undefined && typeof spec.description !== "string") return bad(m.SLO_OPENSLO_FIELD("spec.description"));
	if (typeof spec.service !== "string") return bad(m.SLO_OPENSLO_FIELD("spec.service"));
	if (spec.budgetingMethod !== "Occurrences") return bad(m.SLO_OPENSLO_FIELD("spec.budgetingMethod"));
	if (spec.indicatorRef !== undefined) return bad(m.SLO_OPENSLO_FIELD("spec.indicatorRef"));
	if (spec.alertPolicies !== undefined && !Array.isArray(spec.alertPolicies)) return bad(m.SLO_OPENSLO_FIELD("spec.alertPolicies"));

	const windows = spec.timeWindow;
	if (!Array.isArray(windows) || windows.length !== 1 || !isObj(windows[0])) return bad(m.SLO_OPENSLO_FIELD("spec.timeWindow"));
	const window = windows[0];
	const windowDays = typeof window.duration === "string" ? WINDOWS[window.duration] : undefined;
	if (!windowDays || window.isRolling !== true || window.calendar !== undefined) return bad(m.SLO_OPENSLO_FIELD("spec.timeWindow"));

	const objectives = spec.objectives;
	if (!Array.isArray(objectives) || objectives.length !== 1 || !isObj(objectives[0])) return bad(m.SLO_OPENSLO_FIELD("spec.objectives"));
	const target = objectives[0].target;
	if (typeof target !== "number" || !Number.isFinite(target) || target <= 0 || target >= 1) return bad(m.SLO_OPENSLO_FIELD("spec.objectives[0].target"));

	const indicator = spec.indicator;
	if (!isObj(indicator) || !isObj(indicator.spec)) return bad(m.SLO_OPENSLO_FIELD("spec.indicator"));
	const ratio = indicator.spec.ratioMetric;
	if (!isObj(ratio) || indicator.spec.thresholdMetric !== undefined) return bad(m.SLO_OPENSLO_FIELD("spec.indicator.spec.ratioMetric"));
	if (ratio.counter !== undefined && ratio.counter !== true) return bad(m.SLO_OPENSLO_FIELD("spec.indicator.spec.ratioMetric.counter"));
	if (ratio.bad !== undefined || ratio.raw !== undefined) return bad(m.SLO_OPENSLO_FIELD("spec.indicator.spec.ratioMetric.good"));
	const sourceOf = (side: "good" | "total") => {
		const part = ratio[side];
		const source = isObj(part) ? part.metricSource : null;
		return isObj(source) && source.type === OPENSLO_SOURCE && isObj(source.spec) ? source.spec : null;
	};
	const good = sourceOf("good");
	const total = sourceOf("total");
	if (!good) return bad(m.SLO_OPENSLO_FIELD("spec.indicator.spec.ratioMetric.good.metricSource"));
	if (!total || (total.indicator !== undefined && total.indicator !== good.indicator)) return bad(m.SLO_OPENSLO_FIELD("spec.indicator.spec.ratioMetric.total.metricSource"));
	const allowed = new Set(["indicator", "thresholdMs", "uptimeMonitorId"]);
	if (Object.keys(good).some((k) => !allowed.has(k))) return bad(m.SLO_OPENSLO_FIELD("spec.indicator.spec.ratioMetric.good.metricSource.spec"));

	const [err, input] = parseSloInput({
		name: typeof meta.displayName === "string" && meta.displayName.trim() ? meta.displayName : meta.name,
		description: spec.description ?? "",
		service: spec.service,
		indicator: good.indicator,
		latencyThresholdMs: good.thresholdMs,
		uptimeMonitorId: good.uptimeMonitorId,
		target: Math.round(target * 100 * 1000) / 1000,
		windowDays,
	});
	return err || !input ? bad(err || m.SLO_INVALID_BODY) : [null, input];
}
