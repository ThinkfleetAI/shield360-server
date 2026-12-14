import type { EdgeRulePack } from "@/lib/platform/edge/waf-settings";
import type { PatchFeedSample, SdkPatchRule } from "@/lib/security/patch-feed/types";
import { packMatches, sdkRuleMatches } from "./rule-match";
import { wireOf, type WireRequest } from "./wire";

// SHIELD: virtual patching — a patch's own attack samples, the requests a
// verification run sends (after the neutralizer):
//
//   Edge packs        each pack's `hits`, the requests its release tests prove
//                     it matches (rule-packs.json, or the feed's)
//   SDK patch rules   the rule's own `samples` when it has them, otherwise one
//                     request built from its conditions: the method it names,
//                     a header it needs present or equal to a value, the
//                     safest of the values it looks for in the query, cookie,
//                     body or whole request (a value without a $ reference, a
//                     prototype or constructor key). A `regex` condition has
//                     no request to build, so such a rule needs samples
//   function guards   a sink rule (sdk/rasp/README.md "Sink rules") that names
//                     the CVE in `cves` and carries `samples`: a request that
//                     puts the canary ({canary}) into the guarded parameter.
//                     Whether the app routes that parameter to the guarded
//                     function cannot be known here, so a guard sample that is
//                     not recorded is inconclusive, never a failure
//
// Each source says which rule keys it triggers: the pack's rule ids (as Edge
// names them in its WAF events), the SDK rule id, or the guard's sink
// `rule:<id>`. Pure.

export type SampleKind = "edge_hit" | "sdk_rule" | "sdk_sample" | "guard_sample";
export type SampleProblem = "no_sample" | "regex_condition" | "unsupported_condition" | "bad_sample";

export type SampleSource = {
	/** Stable within a protection: `edge:<pack>.<n>`, `sdk:<rule>`, `sdk:<rule>.<n>`, `guard:<rule>.<n>`. */
	id: string;
	kind: SampleKind;
	sample: WireRequest | null;
	problem?: SampleProblem;
	/** The rule keys a request triggers, [] for none, "unsupported" when it cannot be judged here. */
	match: (r: WireRequest) => string[] | "unsupported";
};

/** A sink rule as the catalog may carry it: `cves` and request `samples` are optional, read defensively. */
export type GuardRule = { id: string; cves?: unknown; samples?: unknown };

const isSample = (v: unknown): v is PatchFeedSample => !!v && typeof v === "object" && typeof (v as PatchFeedSample).path === "string";
const samplesOf = (v: unknown): PatchFeedSample[] => (Array.isArray(v) ? v.filter(isSample).slice(0, 10) : []);

export function edgeSources(pack: EdgeRulePack, hits: PatchFeedSample[]): SampleSource[] {
	const match = (r: WireRequest) => {
		const ids = packMatches(pack.rules, r);
		return ids === "unsupported" ? ids : ids.map(String);
	};
	const list = samplesOf(hits);
	if (!list.length) return [{ id: `edge:${pack.id}`, kind: "edge_hit", sample: null, problem: "no_sample", match }];
	return list.map((s, i) => {
		const sample = wireOf(s);
		return { id: `edge:${pack.id}.${i + 1}`, kind: "edge_hit", sample, ...(sample ? {} : { problem: "bad_sample" as const }), match };
	});
}

const RISKY_VALUE = /\$|constructor|__proto__|prototype/i;
const safest = (values: string[]) => values.find((v) => !RISKY_VALUE.test(v)) ?? values[0];

/** One request built from an SDK rule's conditions, or why there is none. */
export function synthesizeSdkSample(rule: { match?: unknown; [key: string]: unknown }): { sample: WireRequest } | { problem: SampleProblem } {
	const match = Array.isArray(rule.match) ? (rule.match as Record<string, unknown>[]) : [];
	if (!match.length) return { problem: "unsupported_condition" };
	const r: WireRequest = { method: "GET", path: "/", query: {}, headers: {}, body: "" };
	let method: string | null = null;
	const body: string[] = [];
	for (const c of match) {
		const target = typeof c.target === "string" ? c.target : "";
		const values = Array.isArray(c.values) ? c.values.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 512) : [];
		const op = c.op;
		if (op === "regex") return { problem: "regex_condition" };
		if (op !== "present" && op !== "equals" && op !== "contains_any") return { problem: "unsupported_condition" };
		if (op !== "present" && !values.length) return { problem: "unsupported_condition" };
		const v = op === "present" ? "1" : safest(values);
		if (target === "method") {
			if (op === "present") continue;
			method = v.toUpperCase();
		} else if (target === "path") {
			if (op === "present") continue;
			if (op === "equals" && !v.startsWith("/")) return { problem: "unsupported_condition" };
			r.path = v.startsWith("/") ? v : `/s360/${v}`;
			if (!/^\/[A-Za-z0-9._~!$&()+,;=:@%/-]*$/.test(r.path)) return { problem: "unsupported_condition" };
		} else if (target === "query") {
			if (op === "equals") return { problem: "unsupported_condition" };
			r.query.s360v = v;
		} else if (target === "cookie") {
			r.headers.Cookie = op === "equals" ? v : `s360=${v}`;
		} else if (target === "body") {
			if (op === "equals" && match.filter((x) => x.target === "body").length > 1) return { problem: "unsupported_condition" };
			body.push(v);
		} else if (target === "request") {
			if (op === "equals") return { problem: "unsupported_condition" };
			// The whole request includes the raw cookie, which the runner sends as is (a query value is URL-encoded): no body, no state change.
			r.headers.Cookie = r.headers.Cookie ? `${r.headers.Cookie}; s360r=${v}` : `s360r=${v}`;
		} else if (/^header:[a-z0-9-]{1,64}$/.test(target)) {
			r.headers[target.slice(7)] = v;
		} else return { problem: "unsupported_condition" };
	}
	if (body.length) {
		r.body = body.join(" ");
		if (!Object.keys(r.headers).some((k) => k.toLowerCase() === "content-type")) r.headers["content-type"] = "text/plain";
		method = method ?? "POST";
	}
	r.method = method ?? "GET";
	return { sample: r };
}

export function sdkSources(rule: SdkPatchRule): SampleSource[] {
	const match = (r: WireRequest) => {
		const m = sdkRuleMatches(rule.match, r);
		return m === "unsupported" ? m : m ? [rule.id] : [];
	};
	const own = samplesOf(rule.samples);
	if (own.length) {
		return own.map((s, i) => {
			const sample = wireOf(s);
			return { id: `sdk:${rule.id}.${i + 1}`, kind: "sdk_sample", sample, ...(sample ? {} : { problem: "bad_sample" as const }), match };
		});
	}
	const built = synthesizeSdkSample(rule);
	return [{ id: `sdk:${rule.id}`, kind: "sdk_rule", sample: "sample" in built ? built.sample : null, ...("problem" in built ? { problem: built.problem } : {}), match }];
}

/** The sink rules that guard a function for this advisory (`cves` names it or an alias). */
export function guardsFor(ids: string[], rules: GuardRule[]): GuardRule[] {
	const want = new Set(ids.map((x) => x.toUpperCase()));
	return rules.filter((r) => Array.isArray(r.cves) && r.cves.some((c) => typeof c === "string" && want.has(c.toUpperCase())));
}

export function guardSources(rule: GuardRule): SampleSource[] {
	// Static matching is not possible for a function guard: the key it reports is all that can be named.
	const match = () => [`rule:${rule.id}`];
	const own = samplesOf(rule.samples);
	if (!own.length) return [{ id: `guard:${rule.id}`, kind: "guard_sample", sample: null, problem: "no_sample", match }];
	return own.map((s, i) => {
		const sample = wireOf(s);
		return { id: `guard:${rule.id}.${i + 1}`, kind: "guard_sample", sample, ...(sample ? {} : { problem: "bad_sample" as const }), match };
	});
}
