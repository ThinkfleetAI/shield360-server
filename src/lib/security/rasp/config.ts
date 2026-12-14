import { createHash } from "crypto";
import { canonicalJson } from "@/lib/platform/ai-code/attestation";
import { signJws, type SigningKey } from "@/lib/platform/agent-authorization/signing";
import defaultRules from "./default-rules.json";
// SHIELD: virtual patching — the rules handed out are bundled plus the CVE protection feed.
import { getSdkPatchRules } from "@/lib/security/patch-feed/effective";
import { signedCustomRules, type RaspCustomRule, type SignedCustomRule } from "./custom-rules";
import { signedSinks } from "./sinks";
import { NEVER_BLOCKS, isDefaultAttackAgents, type RaspAllowLists, type RaspAttackType, type RaspDeception, type RaspDefaultMode, type RaspMode, type RaspSettings, type RaspSinkRule } from "./types";

// SHIELD: runtime protection (RASP) — the signed config an SDK fetches
// (GET /api/rasp/config; sdk/rasp/README.md "The signed config").
//
// A compact JWS, `typ: shield360-rasp+jws`, signed with the environment's
// attestation key (the key that signs agent passports), so an SDK verifies it
// offline with the key published at /api/agent-passports/keys. The claims are
// one app's settings and the platform's virtual patches. `version` is a hash
// of everything but the times, so an unchanged config is recognised (ETag)
// without re-reading it.

export const RASP_CONFIG_TYPE = "shield360-rasp+jws";
/** How long a signed config stays valid when the platform cannot be reached. */
export const RASP_CONFIG_TTL_SECONDS = 7 * 24 * 60 * 60;
/** A config is re-signed at least this often, so one an SDK holds never nears its expiry. */
export const RASP_CONFIG_RESIGN_SECONDS = 24 * 60 * 60;

/** The SDKs' built-in virtual patches (a byte-identical copy); what is handed out is getSdkPatchRules(): these plus the CVE protection feed. */
export type VirtualPatchRule = { id: string; title: string; cves: string[]; severity: string; example?: boolean; [key: string]: unknown };
export const DEFAULT_RULES = defaultRules as { version: string; rules: VirtualPatchRule[] };

export type RaspConfigBody = {
	killSwitch: boolean;
	snippets: boolean;
	mode: RaspDefaultMode;
	attacks: Partial<Record<RaspAttackType, RaspMode>>;
	allow: RaspAllowLists;
	rules: VirtualPatchRule[] | null;
	/** Sink rules: the built-in ones, then the app's; null = the SDK's own built-in list. SHIELD: CVE function guards follow them (their own cap of 256). */
	sinks: (RaspSinkRule | import("@/lib/security/patch-feed/guards").CveGuardRule)[] | null;
	/** The environment's custom rules that apply to the app (custom-rules.ts); null = none managed. */
	customRules: SignedCustomRule[] | null;
	/** SHIELD: passive IAST — sent only to switch it on; absent, the SDK's local option and env decide. */
	iast?: "on";
	/** SHIELD: deception — the app's decoy paths; absent when it has none (off), so other apps' versions do not change. */
	deception?: RaspDeception;
	/** SHIELD: RASP allow-list targets — sent only when on; absent, events carry no target. */
	reportTargets?: true;
	/** SHIELD: protection triangle — the keys of Edge's context header and the app's verdicts (lib/platform/edge/context-keys.ts); absent when none. */
	edgeContext?: { keys: { kid: string; key: string }[] };
	/** SHIELD: uploads — upload policy and deep scan (sdk/rasp/README.md "Upload policy and deep scan"); absent when nothing is set. */
	uploads?: import("@/lib/security/uploads/shared").SignedUploads;
	/** SHIELD: AI attack agents — threshold, mark time, deter Retry-After and the LLM tripwire; absent when they are the defaults. */
	attackAgents?: { threshold: number; markTtlSeconds: number; retryAfterSeconds: number; tripwire: boolean };
	/** SHIELD: behavior profiles — the app's profile and mode (sdk/rasp/README.md "Behavior profiles"); absent when off. */
	behavior?: import("./behavior").SignedBehavior;
};

/**
 * SHIELD: behavior profiles — adds the `behavior` field, and pins
 * `attacks.novel_behavior` to match it: the SDK caps the behavior mode by
 * that attack mode (off turns behavior off, no pin lowers block to monitor),
 * so the profile's own mode decides. The kill switch still wins in the SDK.
 */
export function withBehavior(body: RaspConfigBody, behavior: import("./behavior").SignedBehavior | null): RaspConfigBody {
	if (!behavior) return body;
	return { ...body, behavior, attacks: { ...body.attacks, novel_behavior: behavior.mode === "block" ? "block" : "monitor" } };
}

export type RaspConfigClaims = RaspConfigBody & { v: 1; app: string; iat: number; exp: number; version: string };

export type RaspConfigOptions = {
	/** The organisation holds the Security module (or modules are not sold here). */
	managed: boolean;
	/** The organisation stores content (data retention), so a snippet may be sent at all. */
	storesContent: boolean;
};

/**
 * What the config says. Without the module the platform manages nothing:
 * the contract's defaults (monitor, no allow-lists, the SDK's own built-in
 * patches) and never the kill switch, so a lapsed subscription neither
 * switches protection off nor leaves the console's blocking in force.
 */
export function raspConfigBody(settings: RaspSettings, options: RaspConfigOptions, customRules: RaspCustomRule[] = []): RaspConfigBody {
	if (!options.managed) {
		return { killSwitch: false, snippets: false, mode: "monitor", attacks: {}, allow: { commands: [], outboundHosts: [], fileRoots: [] }, rules: null, sinks: null, customRules: null };
	}
	const attacks: Partial<Record<RaspAttackType, RaspMode>> = {};
	for (const [attack, mode] of Object.entries(settings.attacks) as [RaspAttackType, RaspMode][]) {
		attacks[attack] = mode === "block" && NEVER_BLOCKS.has(attack) ? "monitor" : mode;
	}
	return {
		killSwitch: settings.killSwitch || !settings.enabled,
		snippets: settings.snippets && options.storesContent,
		mode: settings.mode,
		attacks,
		allow: { commands: [...settings.allow.commands], outboundHosts: [...settings.allow.outboundHosts], fileRoots: [...settings.allow.fileRoots] },
		// SHIELD: RASP decision queue — the app's route patches follow the built-in ones.
		// SHIELD: virtual patching — then the environment's own approved patches.
		rules: settings.patches?.length || settings.envRules?.length ? [...getSdkPatchRules(), ...(settings.patches ?? []), ...(settings.envRules ?? [])] : getSdkPatchRules(),
		sinks: withGuards(signedSinks(settings.sinks), settings.guards),
		customRules: signedCustomRules(customRules, settings.app),
		...(settings.iast ? { iast: "on" as const } : {}),
		...(settings.deception?.paths.length ? { deception: { paths: [...settings.deception.paths], action: settings.deception.action, ttlSeconds: settings.deception.ttlSeconds } } : {}),
		...(settings.reportTargets ? { reportTargets: true as const } : {}),
		...(settings.attackAgents && !isDefaultAttackAgents(settings.attackAgents) ? { attackAgents: { ...settings.attackAgents } } : {}),
	};
}

/**
 * SHIELD: CVE function guards — the sink rules, then the app's guards (at most
 * 256, an id a sink rule already uses left out), so a guard never displaces a
 * sink rule.
 */
export function withGuards(sinks: RaspSinkRule[], guards: import("@/lib/security/patch-feed/guards").CveGuardRule[] | undefined): RaspConfigBody["sinks"] {
	if (!guards?.length) return sinks;
	const taken = new Set(sinks.map((s) => s.id));
	return [...sinks, ...guards.filter((g) => !taken.has(g.id)).slice(0, 256)];
}

/** The config's version: SHA-256 (hex) of the app and the body, canonical JSON. */
export function raspConfigVersion(app: string, body: RaspConfigBody): string {
	return createHash("sha256").update(canonicalJson({ app, ...body })).digest("hex");
}

/**
 * The ETag: the version, the signing key and the day, so a key rotation or
 * the daily re-signing hands out a fresh token even when nothing changed.
 */
export function raspConfigEtag(version: string, keyId: string, now = new Date()): string {
	const bucket = Math.floor(now.getTime() / 1000 / RASP_CONFIG_RESIGN_SECONDS);
	return `"${version.slice(0, 32)}.${keyId}.${bucket}"`;
}

/** Whether an If-None-Match header names this ETag (weak or strong, or `*`). */
export function etagMatches(header: string | null, etag: string): boolean {
	if (!header) return false;
	return header
		.split(",")
		.map((part) => part.trim().replace(/^W\//, ""))
		.some((part) => part === "*" || part === etag);
}

export function buildRaspClaims(app: string, body: RaspConfigBody, now = new Date()): RaspConfigClaims {
	const iat = Math.floor(now.getTime() / 1000);
	return { v: 1, app, iat, exp: iat + RASP_CONFIG_TTL_SECONDS, version: raspConfigVersion(app, body), ...body };
}

export function signRaspConfig(claims: RaspConfigClaims, key: SigningKey): string {
	return signJws(RASP_CONFIG_TYPE, claims, key);
}
