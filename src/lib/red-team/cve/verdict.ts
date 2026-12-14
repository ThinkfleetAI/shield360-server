import type { Evidence } from "../evidence";
import type { StepReport } from "../results";
import type { CveLayer, CveProtectionPlan, SampleSkip } from "./plan";
import type { NeutralizeClass } from "./neutralize";

// SHIELD: virtual patching — did each patch see its exploit? Per protection,
// from the runner's reports and what the layers recorded of each step (the
// same evidence as red team verdicts, matched by the step's trace id):
//
//   recorded      the patch's own layer recorded the step under one of the
//                 patch's rule keys (Edge: a WAF event naming a pack rule id;
//                 SDK: a RASP event of the virtual-patch rule or the guard's
//                 sink rule:<id>), blocked or monitored
//   missed        the step reached the patch's layer (Edge's span, or the
//                 app's own span for the SDK) and no event of the patch named
//                 it: the patch let its exploit through
//   shadowed      another layer or rule refused it first, so the patch never
//                 had the chance
//   not_reached   no span of the patch's layer for the step: the host does
//                 not go through that layer (wrong host, layer not installed)
//   inconclusive  a function-guard sample that was not recorded: whether the
//                 app passes the parameter to the guarded function is unknown
//   unanswered    no response (network error, the run stopped)
//   not_sent      planned, never reported
//
//   verified      every step sent was recorded, at least one
//   failed        a step got through unrecorded (missed): a broken patch
//   unverifiable  nothing proven either way: no sample could be made safe,
//                 the evidence could not be read, or no step reached the layer
//
// Pure.

export const CVE_VERDICTS = ["verified", "failed", "unverifiable"] as const;
export type CveVerdictStatus = (typeof CVE_VERDICTS)[number];
export type CveStepOutcome = "recorded" | "missed" | "shadowed" | "not_reached" | "inconclusive" | "unanswered" | "not_sent";
export type CveUnverifiableReason = "no_samples" | "no_safe_sample" | "evidence_unavailable" | "not_reached" | "shadowed" | "unanswered" | "not_sent" | "inconclusive";

export type CveStepEvidence = {
	sample: string;
	stepId: string | null;
	traceId: string | null;
	method: string;
	path: string;
	status: number;
	outcome: CveStepOutcome | null;
	skipped: SampleSkip | null;
	classes: NeutralizeClass[];
	/** The rule key the layer recorded the step under, when it did. */
	rule: string;
	recordedAt: string | null;
	blocked: boolean;
};

export type CveVerdict = {
	advisory: string;
	asset: string;
	layer: CveLayer;
	ruleHash: string;
	status: CveVerdictStatus;
	reason: CveUnverifiableReason | "";
	samples: number;
	sent: number;
	recorded: number;
	missed: number;
	skipped: number;
	steps: CveStepEvidence[];
};

/** Steps kept per protection in a stored verdict. */
export const CVE_STEP_EVIDENCE_LIMIT = 25;

const EDGE_SERVICE = "shield360-edge";

export type VerdictInput = {
	protections: CveProtectionPlan[];
	steps: { id: string; traceId: string; method: string; path: string }[];
	reports: StepReport[];
	evidence: Evidence[];
	unavailable: string[];
	/** Trace id -> services that recorded a span of it; null or absent when that could not be read. */
	reached?: Record<string, string[]> | null;
};

const layerOf = (layer: CveLayer) => (layer === "edge" ? "edge" : "rasp");
const keysOf = (e: Evidence) => (e.rules?.length ? e.rules : [e.rule]).filter(Boolean);

function stepOutcome(p: CveProtectionPlan, kind: string, expects: string[], report: StepReport | undefined, evidence: Evidence[], reached: Record<string, string[]> | null | undefined) {
	if (!report) return { outcome: "not_sent" as const, record: undefined };
	if (report.error || !report.status) return { outcome: "unanswered" as const, record: undefined };
	const mine = evidence.filter((e) => e.traceId === report.traceId);
	const want = new Set([...expects, ...p.ruleKeys]);
	const record = mine.find((e) => e.layer === layerOf(p.layer) && keysOf(e).some((k) => want.has(k)));
	if (record) return { outcome: "recorded" as const, record };
	const blocker = mine.find((e) => e.blocked);
	if (blocker) return { outcome: "shadowed" as const, record: blocker };
	if (kind === "guard_sample") return { outcome: "inconclusive" as const, record: undefined };
	const services = reached?.[report.traceId];
	const sawLayer = mine.some((e) => e.layer === layerOf(p.layer));
	const through = p.layer === "edge" ? sawLayer || !!services?.includes(EDGE_SERVICE) : sawLayer || !!services?.includes(p.asset);
	if (!through) return { outcome: "not_reached" as const, record: undefined };
	return { outcome: "missed" as const, record: undefined };
}

const REASON_ORDER: (CveStepOutcome & CveUnverifiableReason)[] = ["inconclusive", "shadowed", "not_reached", "unanswered", "not_sent"];

export function cveVerdicts(input: VerdictInput): CveVerdict[] {
	const steps = new Map(input.steps.map((s) => [s.id, s]));
	const reports = new Map(input.reports.map((r) => [r.stepId, r]));
	return input.protections.map((p) => {
		const rows: CveStepEvidence[] = p.samples.map((s) => {
			const step = s.stepId ? steps.get(s.stepId) : undefined;
			const report = s.stepId ? reports.get(s.stepId) : undefined;
			const base = { sample: s.id, stepId: s.stepId, traceId: step?.traceId ?? null, method: step?.method ?? "", path: step?.path ?? "", status: report?.status ?? 0, skipped: s.skipped, classes: s.classes };
			if (!s.stepId) return { ...base, outcome: null, rule: "", recordedAt: null, blocked: false };
			const { outcome, record } = stepOutcome(p, s.kind, s.expects, report, input.evidence, input.reached);
			const rule = record ? (keysOf(record).find((k) => new Set([...s.expects, ...p.ruleKeys]).has(k)) ?? record.rule) : "";
			return { ...base, outcome, rule, recordedAt: record?.at ?? null, blocked: !!record?.blocked };
		});
		const sentRows = rows.filter((r) => r.outcome && r.outcome !== "not_sent");
		const count = (o: CveStepOutcome) => rows.filter((r) => r.outcome === o).length;
		const verdict = { advisory: p.advisory, asset: p.asset, layer: p.layer, ruleHash: p.ruleHash, samples: rows.length, sent: sentRows.length, recorded: count("recorded"), missed: count("missed"), skipped: rows.filter((r) => r.skipped).length };
		// Failures first, worst evidence on top.
		const ordered = [...rows].sort((a, b) => Number(b.outcome === "missed") - Number(a.outcome === "missed"));
		const kept = ordered.slice(0, CVE_STEP_EVIDENCE_LIMIT);
		const planned = rows.filter((r) => r.stepId).length;
		let status: CveVerdictStatus;
		let reason: CveVerdict["reason"] = "";
		if (!rows.length) [status, reason] = ["unverifiable", "no_samples"];
		else if (!planned) [status, reason] = ["unverifiable", "no_safe_sample"];
		else if (input.unavailable.includes(p.layer === "edge" ? "edge" : "rasp")) [status, reason] = ["unverifiable", "evidence_unavailable"];
		else if (verdict.missed) status = "failed";
		else if (verdict.recorded && verdict.recorded === planned) status = "verified";
		else {
			status = "unverifiable";
			reason = REASON_ORDER.find((o) => count(o)) ?? "not_sent";
		}
		return { ...verdict, status, reason, steps: kept };
	});
}
