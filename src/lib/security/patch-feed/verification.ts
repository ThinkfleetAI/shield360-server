import { createHash } from "crypto";
import type { EdgeRulePack } from "@/lib/platform/edge/waf-settings";
import { DEFAULT_SINKS } from "@/lib/security/rasp/sinks";
import type { CveLayer, CveProtection } from "@/lib/red-team/cve/plan";
import { edgeSources, guardSources, guardsFor, sdkSources, type GuardRule } from "@/lib/red-team/cve/samples";
import { getEdgePackSamples, getEdgeRulePacks, getSdkPatchRules } from "./effective";
import type { Exposure } from "./exposure";
import type { SdkPatchRule } from "./types";

// SHIELD: virtual patching — verification: proof that a protection's patch
// sees a safe rendition of its own exploit on this app (a red team
// "cve-validation" run, lib/red-team/cve/*). A verification belongs to one
// app, one advisory and one layer and holds the rule content it proved, as a
// hash. It stops counting when
//
//   - the patch's rules change (the hash of the rule content in force no
//     longer equals the one proven: a pack's SecRules, an SDK rule's
//     conditions, action and runtimes, a function guard), or
//   - VERIFICATION_TTL_DAYS (30) days pass.
//
// Promotion to block needs a current "verified" (promote.ts not_verified).

export const VERIFICATION_TTL_DAYS = 30;
export const VERIFICATION_STATES = ["verified", "failed", "unverified"] as const;
export type VerificationState = (typeof VERIFICATION_STATES)[number];
export type VerificationReason = "" | "never" | "expired" | "rules_changed" | string;

const DAY_MS = 86_400_000;

export type VerificationRow = { advisory: string; asset: string; layer: string; status: string; reason: string; ruleHash: string; runId: string; checkedAt: Date };

export { verificationKey } from "./promote";

/** What a stored verification says now, given the hash of the rules in force. */
export function verificationState(row: Pick<VerificationRow, "status" | "reason" | "ruleHash" | "checkedAt"> | null | undefined, currentHash: string | null, now: Date): { state: VerificationState; reason: VerificationReason } {
	if (!row) return { state: "unverified", reason: "never" };
	if (!currentHash || row.ruleHash !== currentHash) return { state: "unverified", reason: "rules_changed" };
	if (now.getTime() - row.checkedAt.getTime() > VERIFICATION_TTL_DAYS * DAY_MS) return { state: "unverified", reason: "expired" };
	if (row.status === "verified") return { state: "verified", reason: "" };
	if (row.status === "failed") return { state: "failed", reason: "" };
	return { state: "unverified", reason: row.reason || "unverifiable" };
}

const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");

/** The rules a protection proves, by layer, from the catalog in force. */
export type ProtectionRules = { packs: EdgeRulePack[]; sdkRules: SdkPatchRule[]; guards: GuardRule[] };

export function protectionRules(exposure: Pick<Exposure, "advisory" | "aliases" | "protections">, layer: CveLayer, catalog = { packs: getEdgeRulePacks(), sdkRules: getSdkPatchRules(), guards: DEFAULT_SINKS.sinks as unknown as GuardRule[] }): ProtectionRules {
	if (layer === "edge") {
		const ids = new Set(exposure.protections.edge.map((p) => p.id));
		return { packs: catalog.packs.filter((p) => ids.has(p.id)), sdkRules: [], guards: [] };
	}
	const ids = new Set(exposure.protections.sdk.map((r) => r.id));
	return { packs: [], sdkRules: catalog.sdkRules.filter((r) => ids.has(r.id)), guards: guardsFor([exposure.advisory, ...(exposure.aliases ?? [])], catalog.guards) };
}

/** The hash of the rule content a protection enforces; null when there is none. */
export function ruleHashOf(rules: ProtectionRules): string | null {
	const packs = rules.packs.map((p) => ({ id: p.id, rules: p.rules })).sort((a, b) => a.id.localeCompare(b.id));
	const sdk = rules.sdkRules
		.map((r) => ({ id: r.id, match: r.match ?? null, action: r.action ?? null, runtimes: r.runtimes ?? null, runtimeVersions: r.runtimeVersions ?? null }))
		.sort((a, b) => a.id.localeCompare(b.id));
	const guards = rules.guards.map((g) => ({ ...g, samples: undefined })).sort((a, b) => a.id.localeCompare(b.id));
	if (!packs.length && !sdk.length && !guards.length) return null;
	return sha({ v: 1, packs, sdk, guards });
}

/** The rule keys a protection's layer records attempts under. */
export function ruleKeysOf(rules: ProtectionRules): string[] {
	const ids = rules.packs.flatMap((p) => p.rules.map((r) => /(?:^|[,"'\s])id:(\d+)/.exec(r)?.[1]).filter((x): x is string => !!x));
	return Array.from(new Set([...ids, ...rules.sdkRules.map((r) => r.id), ...rules.guards.map((g) => `rule:${g.id}`)]));
}

/** A protection ready to plan: its samples and what proves it. Null when the layer has no patch of its own. */
export function cveProtectionOf(exposure: Pick<Exposure, "advisory" | "aliases" | "protections">, asset: string, layer: CveLayer, rules = protectionRules(exposure, layer), samples = getEdgePackSamples): CveProtection | null {
	const ruleHash = ruleHashOf(rules);
	if (!ruleHash) return null;
	const sources = [...rules.packs.flatMap((p) => edgeSources(p, samples(p.id))), ...rules.sdkRules.flatMap(sdkSources), ...rules.guards.flatMap(guardSources)];
	return { advisory: exposure.advisory, asset, layer, ruleHash, ruleKeys: ruleKeysOf(rules), sources };
}
