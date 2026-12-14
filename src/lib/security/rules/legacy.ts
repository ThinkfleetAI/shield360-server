import getMessage from "@/constants/messages";
import type { EdgeGeoRule, EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
import type { RaspCustomRule } from "@/lib/security/rasp/custom-rules";
import { RULE_ID, emptyTarget, type SecurityRule } from "./model";

// SHIELD: security rules engine — the old custom rules as rules of the one
// engine. Before it, two other stores held rules: RASP's own custom rules
// (the SDK expression language, per environment, scoped to apps) and the WAF
// settings' lists (allow and deny lists, country rules, CRS exclusions,
// browser check paths). Each becomes an engine rule that compiles to exactly
// what it did:
//
//   RASP custom rule   a `rasp_expression` rule, enforced in RASP, with the
//                      same id (the SDKs keep reporting custom.<id>), name,
//                      expression, action, apps and on/off
//   WAF settings list  an `edge_entry` rule per list (country rules split into
//                      runs of one action, in order), sent as it was
//
// They go after the rules already in the set, which is where they were
// evaluated before: compiled rules first, the old ones after. Pure: import.ts
// reads and writes.

/** Whether the WAF settings still hold rules of their own. */
export function hasEdgeRules(waf: EdgeWafSettings): boolean {
	return !!(waf.access.allow.length || waf.access.deny.length || waf.geo.rules?.length || waf.exclusions.length || Object.values(waf.bots.challengePaths).some((p) => p.length));
}

/** The WAF settings with their rules taken out (they are the engine's now). Country rules that were set stay set, as an empty list. */
export function wafWithoutRules(waf: EdgeWafSettings): EdgeWafSettings {
	return {
		...waf,
		access: { ...waf.access, allow: [], deny: [] },
		exclusions: [],
		bots: { ...waf.bots, challengePaths: {} },
		geo: { ...waf.geo, rules: waf.geo.rules === null ? null : [] },
	};
}

/** A free engine rule id from a wanted one. */
function freeId(wanted: string, taken: Set<string>): string {
	let base = wanted.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, 28) || "rule";
	if (!RULE_ID.test(base)) base = "rule";
	let id = base;
	for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
	taken.add(id);
	return id;
}

const stamp = { changedAt: null, changedByUserId: null };

/** Country rules split into runs that share one action, in order. */
function geoRuns(rules: EdgeGeoRule[]): EdgeGeoRule[][] {
	const runs: EdgeGeoRule[][] = [];
	for (const r of rules) {
		const last = runs[runs.length - 1];
		if (last && last[0].action === r.action) last.push(r);
		else runs.push([r]);
	}
	return runs;
}

/**
 * The engine rules that do what the old custom rules did, in order: RASP's,
 * then the WAF settings' lists. `taken`: ids already in the set.
 */
export function importedRules(legacy: { rasp: RaspCustomRule[]; waf: EdgeWafSettings | null }, taken: Set<string>): SecurityRule[] {
	const m = getMessage();
	const out: SecurityRule[] = [];
	for (const r of legacy.rasp) {
		out.push({
			id: freeId(r.id, taken),
			name: r.name,
			enabled: r.enabled,
			threat: { kind: "rasp_expression", expression: r.expression, raspId: r.id },
			source: { kind: "any" },
			target: { ...emptyTarget(), apps: [...r.apps] },
			action: { type: r.action },
			enforcedAt: "rasp",
			note: "",
			...stamp,
		});
	}
	const waf = legacy.waf;
	if (!waf) return out;
	const edge = (wanted: string, name: string, entry: Extract<SecurityRule["threat"], { kind: "edge_entry" }>["entry"], action: SecurityRule["action"]["type"]) =>
		out.push({ id: freeId(wanted, taken), name, enabled: true, threat: { kind: "edge_entry", entry }, source: { kind: "any" }, target: emptyTarget(), action: { type: action }, enforcedAt: "edge", note: "", ...stamp });
	if (waf.access.deny.length) edge("edge-deny-list", m.SR_IMPORTED_NAMES.deny, { type: "access", list: "deny", cidrs: [...waf.access.deny] }, "block");
	if (waf.access.allow.length) edge("edge-allow-list", m.SR_IMPORTED_NAMES.allow, { type: "access", list: "allow", cidrs: [...waf.access.allow] }, "allow");
	for (const run of geoRuns(waf.geo.rules ?? [])) edge("edge-country-rules", m.SR_IMPORTED_NAMES.geo, { type: "geo", rules: run }, run[0].action);
	if (waf.exclusions.length) edge("edge-exclusions", m.SR_IMPORTED_NAMES.exclusions, { type: "exclusions", exclusions: waf.exclusions.map((e) => ({ ...e })) }, "disable");
	const paths = Object.fromEntries(Object.entries(waf.bots.challengePaths).filter(([, p]) => p.length));
	if (Object.keys(paths).length) edge("edge-browser-check", m.SR_IMPORTED_NAMES.challenge_paths, { type: "challenge_paths", paths }, "challenge");
	return out;
}

/**
 * The engine's RASP expression rules in the shape the old custom rules had
 * (the reads kept for compatibility: the old rules route, the alert filter,
 * learning mode). Ids are the ones the SDKs report.
 */
export function expressionRulesAsCustom(rules: SecurityRule[]): RaspCustomRule[] {
	return rules.flatMap((r) =>
		r.threat.kind === "rasp_expression"
			? [{ id: r.threat.raspId ?? `s360-${r.id}`, name: r.name, expression: r.threat.expression, action: r.action.type === "block" ? "block" : r.action.type === "alert" ? "alert" : "monitor", enabled: r.enabled, apps: [...r.target.apps] } as RaspCustomRule]
			: []
	);
}

const listsOf = (waf: EdgeWafSettings) =>
	JSON.stringify({ allow: waf.access.allow, deny: waf.access.deny, geo: waf.geo.rules ?? [], exclusions: waf.exclusions, paths: Object.fromEntries(Object.entries(waf.bots.challengePaths).filter(([, p]) => p.length)) });

/** Whether a WAF settings save would change the lists the rule set owns (the settings route refuses it, 409). */
export const changesEngineLists = (stored: EdgeWafSettings, next: EdgeWafSettings) => listsOf(stored) !== listsOf(next);
