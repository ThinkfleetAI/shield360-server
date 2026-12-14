import { isSignInRule, type SecurityRule, type SecurityRuleSet } from "./model";

// SHIELD: identity-aware access — which Edge instances would not enforce a
// sign-in rule. An Edge from before 1.1, a community build, or a commercial
// build without the licence serves a covered route as it would without the
// rule (old Edge) or refuses it (newer Edge); either way the rule is not in
// force there. Instances report what they enforce in their heartbeat
// (capabilities: auth_proxy). The save is refused until the person
// acknowledges these instances (http.ts), the Rules page and the Security
// command center keep warning, and a heartbeat from such an instance on a
// covered route raises an alert (app/api/edge/heartbeat).
//
// Pure and client-safe.

export const AUTH_PROXY_CAPABILITY = "auth_proxy";

export type CoverageInstance = {
	id: string;
	name: string;
	version: string;
	status: string;
	edition?: string;
	capabilities?: string[];
	routes: { name: string }[];
};

/** Why an instance does not enforce sign-in: Edge before 1.1, the community build, or no licence. */
export type GapReason = "old_version" | "community" | "not_licensed";

export type GapInstance = { id: string; name: string; version: string; reason: GapReason; routes: string[] };
export type SignInGap = { ruleId: string; ruleName: string; instances: GapInstance[] };

/** Rules Edge must enforce for them to mean anything: require sign-in, and blocks by who is signed in. */
export const needsAuthProxy = (r: SecurityRule) => r.enabled && r.enforcedAt !== "rasp" && isSignInRule(r) && (r.action.type === "require_sign_in" || r.action.type === "block");

/** The Edge routes a rule is on; "*" for every route, and for apps whose routes are not known yet (the safe reading). */
export function routesOfRule(r: SecurityRule, appRoutes: Record<string, string[]>): string[] {
	if (!r.target.apps.length) return ["*"];
	const routes = Array.from(new Set(r.target.apps.flatMap((a) => appRoutes[a] ?? [])));
	return routes.length && r.target.apps.every((a) => appRoutes[a]?.length) ? routes : ["*"];
}

export function reasonOf(i: CoverageInstance): GapReason | null {
	if ((i.capabilities ?? []).includes(AUTH_PROXY_CAPABILITY)) return null;
	if (i.edition === "community") return "community";
	if (i.edition === "commercial") return "not_licensed";
	return "old_version";
}

/** Each sign-in rule with the active instances on its routes that would not enforce it. */
export function signInGaps(set: SecurityRuleSet, appRoutes: Record<string, string[]>, instances: readonly CoverageInstance[]): SignInGap[] {
	const lacking = instances.filter((i) => i.status === "active").map((i) => ({ i, reason: reasonOf(i) })).filter((x): x is { i: CoverageInstance; reason: GapReason } => x.reason !== null);
	if (!lacking.length) return [];
	const out: SignInGap[] = [];
	for (const rule of set.rules) {
		if (!needsAuthProxy(rule)) continue;
		const routes = routesOfRule(rule, appRoutes);
		const hit: GapInstance[] = [];
		for (const { i, reason } of lacking) {
			const served = i.routes.map((r) => r.name);
			const on = routes.includes("*") ? served : served.filter((r) => routes.includes(r));
			if (on.length || (routes.includes("*") && !served.length)) hit.push({ id: i.id, name: i.name, version: i.version, reason, routes: on });
		}
		if (hit.length) out.push({ ruleId: rule.id, ruleName: rule.name, instances: hit });
	}
	return out;
}

/** The instances behind every gap, once each. */
export function gapInstances(gaps: readonly SignInGap[]): GapInstance[] {
	const seen = new Map<string, GapInstance>();
	for (const g of gaps) for (const i of g.instances) if (!seen.has(i.id)) seen.set(i.id, i);
	return Array.from(seen.values());
}

/** What an acknowledgement is for: the rules and instances, so a new gap needs a new one. */
export const gapsFingerprint = (gaps: readonly SignInGap[]) =>
	gaps
		.flatMap((g) => g.instances.map((i) => `${g.ruleId}\u0000${i.id}\u0000${i.reason}`))
		.sort()
		.join("\n");
