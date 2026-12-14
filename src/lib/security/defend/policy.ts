import { createHash } from "crypto";
import { canonicalJson } from "@/lib/platform/ai-code/attestation";
import { signJws, type SigningKey } from "@/lib/platform/agent-authorization/signing";
import { compileDefend, defendRulesFor, type DefendCompiledRule } from "@/lib/security/rules/compile";
import type { SecurityRuleSet } from "@/lib/security/rules/model";
import { DEFEND_DEFAULTS, type DefendSettingsView } from "./settings";

// SHIELD: Defend — the signed policy an app's Defend SDK polls
// (GET /api/defend/policy; docs/latest/application-security/defend.mdx).
//
// A compact JWS, `typ: shield360-defend+jws`, signed with the environment's
// attestation key (the key that signs the RASP config and agent passports),
// so the SDK verifies it offline against the key it pinned. The claims are
// one app's compiled rules (rules engine, layer sdk_defend), the access lists
// Edge is sent (response-rule blocks and challenges, the deny and trusted
// lists) with their version, and the trap settings. `version` is a hash of
// everything but the times (ETag). Pure.

export const DEFEND_POLICY_TYPE = "shield360-defend+jws";
export const DEFEND_POLICY_TTL_SECONDS = 7 * 24 * 60 * 60;
/** The lists Defend carries are capped like Edge's. */
export const DEFEND_LIST_MAX = 2000;

export type DefendLists = { deny: string[]; challenge: string[]; allow: string[]; version: string };

export type DefendPolicyBody = {
	killSwitch: boolean;
	rules: Omit<DefendCompiledRule, "apps">[];
	deny: string[];
	challenge: string[];
	allow: string[];
	listsVersion: string;
	traps: { action: "block" | "challenge" | "monitor"; ttlSeconds: number };
	/** SHIELD: Defend traps — the environment's honeypots (Edge → Honeypots): Defend serves and checks the same crumbs. */
	honeypots?: Record<string, unknown>;
	/** SHIELD: protection triangle — the keys Edge signs its context header with, so Defend reads who Edge says the client is. */
	edgeContext?: { keys: { kid: string; key: string }[] };
};

export type DefendPolicyClaims = DefendPolicyBody & { v: 1; app: string; iat: number; exp: number; version: string };

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, DEFEND_LIST_MAX) : []);

/** The deny, challenge and allow lists of an edgeWaf policy section, as Edge reads them. */
export function listsOf(edgeWaf: Record<string, unknown> | undefined, version: string): DefendLists {
	const access = (edgeWaf?.access ?? {}) as { allow?: unknown; deny?: unknown; challenge?: unknown };
	return { deny: strings(access.deny), challenge: strings(access.challenge), allow: strings(access.allow), version };
}

/**
 * What one app's policy says. Without the Security module nothing is managed:
 * no rules, no lists, no kill switch; traps keep the safe default, since a
 * trap hit is the app's own signal.
 */
export function defendPolicyBody(input: { app: string; managed: boolean; set: SecurityRuleSet | null; ourPeople: string[]; lists: DefendLists | null; settings: DefendSettingsView }): DefendPolicyBody {
	// SHIELD: honeypot controls — the owner's rule: a trap hit blocks, always; no setting lowers it.
	const traps = { action: "block" as const, ttlSeconds: input.settings.trapTtlMinutes * 60 };
	if (!input.managed) return { killSwitch: false, rules: [], deny: [], challenge: [], allow: [], listsVersion: "", traps: { action: DEFEND_DEFAULTS.trapAction, ttlSeconds: DEFEND_DEFAULTS.trapTtlMinutes * 60 } };
	const rules = input.set ? defendRulesFor(compileDefend(input.set, { ourPeople: input.ourPeople, installedApps: [] }).rules, input.app) : [];
	return {
		killSwitch: input.settings.killSwitch,
		rules,
		deny: input.lists?.deny ?? [],
		challenge: input.lists?.challenge ?? [],
		allow: input.lists?.allow ?? [],
		listsVersion: input.lists?.version ?? "",
		traps,
	};
}

export function defendPolicyVersion(app: string, body: DefendPolicyBody): string {
	return createHash("sha256").update(canonicalJson({ app, ...body })).digest("hex");
}

export function buildDefendClaims(app: string, body: DefendPolicyBody, now = new Date()): DefendPolicyClaims {
	const iat = Math.floor(now.getTime() / 1000);
	return { v: 1, app, iat, exp: iat + DEFEND_POLICY_TTL_SECONDS, version: defendPolicyVersion(app, body), ...body };
}

export function signDefendPolicy(claims: DefendPolicyClaims, key: SigningKey): string {
	return signJws(DEFEND_POLICY_TYPE, claims, key);
}
