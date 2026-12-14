import type { PlannedStep, PlanIds } from "../plan";
import { methodAllowed, pathAllowed, type RedTeamScope } from "../scope";
import { newCanary, newTraceId } from "../signing";
import { NEUTRALIZER_VERSION, neutralize, type NeutralizeClass, type UnsafeReason } from "./neutralize";
import type { SampleKind, SampleProblem, SampleSource } from "./samples";
import type { WireRequest } from "./wire";

// SHIELD: virtual patching — a verification run's plan. For each protection
// (one CVE's patch on one app, at Edge or in the SDK) each of its samples is
// neutralized (neutralize.ts), fitted to the run's scope and checked to
// still trigger the patch's rule (rule-match.ts) before it becomes a step:
//
//   - the sample's own path first; when the scope does not allow it, the
//     scope's paths (read-only methods) or test-safe paths (POST), as long as
//     the rule still matches there (a rule anchored on the path will not);
//   - a POST that lost its body (a compressed body is never sent) goes as a
//     GET first, which changes no state;
//   - every step stays inside the scope's methods, paths and request cap.
//
// A sample that cannot be made safe, no longer matches, or does not fit the
// scope is skipped with its reason and is never sent. The plan records each
// sample's outcome, so the verdict can say what was proven and what was not.
//
// Pure.

export const CVE_VALIDATION = "cve-validation";
export const CVE_LAYERS = ["edge", "sdk"] as const;
export type CveLayer = (typeof CVE_LAYERS)[number];

export type SampleSkip = SampleProblem | UnsafeReason | "rule_unsupported" | "sample_does_not_match" | "no_longer_matches" | "out_of_scope" | "request_cap";

export type CveProtection = { advisory: string; asset: string; layer: CveLayer; ruleHash: string; ruleKeys: string[]; sources: SampleSource[] };

export type SamplePlan = {
	id: string;
	kind: SampleKind;
	stepId: string | null;
	skipped: SampleSkip | null;
	classes: NeutralizeClass[];
	/** The rule keys this step is expected to be recorded under. */
	expects: string[];
};

export type CveProtectionPlan = { advisory: string; asset: string; layer: CveLayer; ruleHash: string; ruleKeys: string[]; samples: SamplePlan[] };

export type CveStep = PlannedStep & { headers: Record<string, string>; body: string; safety: string };

const RANDOM_IDS: PlanIds = { canary: newCanary, traceId: newTraceId };

/** Replaces the {canary} placeholder a guard sample may carry. */
function withCanary(r: WireRequest, canary: string): WireRequest {
	const f = (s: string) => s.split("{canary}").join(canary);
	return {
		method: r.method,
		path: f(r.path),
		query: Object.fromEntries(Object.entries(r.query).map(([k, v]) => [f(k), f(v)])),
		headers: Object.fromEntries(Object.entries(r.headers).map(([k, v]) => [k, f(v)])),
		body: f(r.body),
	};
}

type Fit = { request: WireRequest; expects: string[] } | { skipped: SampleSkip };

/** The neutralized request placed in the scope where the rule still matches it. */
export function fitToScope(scope: RedTeamScope, safe: WireRequest, match: SampleSource["match"]): Fit {
	const methods = safe.method === "POST" && !safe.body ? ["GET", "POST"] : [safe.method];
	let allowedSomewhere = false;
	for (const method of methods) {
		const bases = method === "POST" ? scope.testSafePaths : scope.paths;
		const paths = Array.from(new Set([safe.path, ...bases.filter((p) => pathAllowed(scope, p))]));
		for (const path of paths) {
			if (!methodAllowed(scope, method, path)) continue;
			allowedSomewhere = true;
			const request = { ...safe, method, path };
			const expects = match(request);
			if (expects === "unsupported") return { skipped: "rule_unsupported" };
			if (expects.length) return { request, expects };
		}
	}
	return { skipped: allowedSomewhere ? "no_longer_matches" : "out_of_scope" };
}

/**
 * The steps of a verification run and what became of each sample. Step ids
 * are `<n>` after `offset`, cut at the scope's request cap.
 */
export function buildCvePlan(scope: RedTeamScope, protections: CveProtection[], ids: PlanIds = RANDOM_IDS, offset = 0): { steps: CveStep[]; protections: CveProtectionPlan[] } {
	const steps: CveStep[] = [];
	const plans: CveProtectionPlan[] = [];
	for (const p of protections) {
		const samples: SamplePlan[] = [];
		for (const source of p.sources) {
			const skip = (skipped: SampleSkip, classes: NeutralizeClass[] = []) => samples.push({ id: source.id, kind: source.kind, stepId: null, skipped, classes, expects: [] });
			if (!source.sample) {
				skip(source.problem ?? "no_sample");
				continue;
			}
			const canary = ids.canary();
			const original = withCanary(source.sample, canary);
			const before = source.match(original);
			if (before === "unsupported") {
				skip("rule_unsupported");
				continue;
			}
			if (!before.length) {
				skip("sample_does_not_match");
				continue;
			}
			const safe = neutralize(original, canary);
			if (!safe.ok) {
				skip(safe.reason);
				continue;
			}
			const fit = fitToScope(scope, safe.request, source.match);
			if ("skipped" in fit) {
				skip(fit.skipped, safe.classes);
				continue;
			}
			if (offset + steps.length >= scope.maxRequests) {
				skip("request_cap", safe.classes);
				continue;
			}
			const id = String(offset + steps.length + 1);
			const r = fit.request;
			steps.push({
				id,
				scenarioId: CVE_VALIDATION,
				payloadId: source.id,
				method: r.method as CveStep["method"],
				path: r.path,
				query: r.query,
				json: null,
				account: null,
				bearer: false,
				canary,
				traceId: ids.traceId(),
				headers: r.headers,
				body: r.body,
				safety: NEUTRALIZER_VERSION,
			});
			samples.push({ id: source.id, kind: source.kind, stepId: id, skipped: null, classes: safe.classes, expects: fit.expects });
		}
		plans.push({ advisory: p.advisory, asset: p.asset, layer: p.layer, ruleHash: p.ruleHash, ruleKeys: p.ruleKeys, samples });
	}
	return { steps, protections: plans };
}
