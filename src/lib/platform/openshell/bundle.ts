import { createHash, createHmac, timingSafeEqual } from "crypto";
import type { DeliveryMode } from "@/lib/platform/openshell/target";
import type { ReportStatus } from "@/lib/platform/openshell/translate";

// SHIELD: OpenShell enforcement — the signed bundle a collector receives.
//
// The policy file travels inside a payload that names where it came from (the
// environment, the enforcement policy versions, the translator) and how to
// deliver it. The payload is signed with HMAC-SHA256, as the policy bundle
// is everywhere else in Shield360, under a key only this collector and the
// server can derive:
//
//     key = HMAC-SHA256(sha256hex(collector token), "shield360/openshell-policy/v1")
//
// The server stores only the token's hash (collector_device.token_hash) and
// the collector holds the token, so a bundle signed for one machine does not
// verify on another, and a policy file changed at rest or in a cache no
// longer matches its signature. The collector verifies the signature, then the
// policy's hash, before it writes or applies anything, and refuses a bundle
// older than the one it last applied. It does not stand in for TLS: whoever
// can read the token can sign. ECDSA P-256 signing, with the public key
// pinned in the collector, is the planned replacement (FORK.md).

export const BUNDLE_KIND = "shield360.openshell.policy";
export const BUNDLE_VERSION = 1;
export const BUNDLE_ALG = "HMAC-SHA256";
const KEY_LABEL = "shield360/openshell-policy/v1";

export type BundleSource = {
	/** The organisation's newest enforcement policy version; null before its first recorded change. */
	organisationVersion: number | null;
	/** This environment's newest overrides version; null when it has none. */
	environmentVersion: number | null;
	/** The hash of the effective settings translated (change-control/hash.ts configHash). */
	settingsHash: string;
	/** Whether changes needed a second person's approval when this was issued. */
	requireApproval: boolean;
};

export type BundlePayload = {
	kind: typeof BUNDLE_KIND;
	v: typeof BUNDLE_VERSION;
	databaseConfigId: string;
	issuedAt: string;
	translatorVersion: string;
	policyHash: string;
	policyYaml: string;
	delivery: { mode: DeliveryMode; sandboxes: string[]; gateway: string };
	source: BundleSource;
	report: Record<ReportStatus, number>;
};

export type SignedBundle = { alg: typeof BUNDLE_ALG; payload: string; signature: string };

export const policyHashOf = (yaml: string) => createHash("sha256").update(yaml, "utf8").digest("hex");

/** The collector's signing key, from its token (what it holds) or the token's hash (what the server stores). */
export function bundleKey(tokenOrHash: { token: string } | { tokenHash: string }): Buffer {
	const tokenHash = "token" in tokenOrHash ? createHash("sha256").update(tokenOrHash.token).digest("hex") : tokenOrHash.tokenHash;
	return createHmac("sha256", Buffer.from(tokenHash, "utf8")).update(KEY_LABEL, "utf8").digest();
}

export function signBundle(payload: BundlePayload, key: Buffer): SignedBundle {
	const text = JSON.stringify(payload);
	return { alg: BUNDLE_ALG, payload: text, signature: createHmac("sha256", key).update(text, "utf8").digest("hex") };
}

export type VerifyFailure = "malformed" | "signature" | "kind" | "policy_hash";

/**
 * Checks a bundle the way the collector does (cli/internal/collector/openshell):
 * the signature over the exact payload text first, then the payload's kind and
 * the policy's hash. Used by the server's own tests and tools.
 */
export function verifyBundle(bundle: unknown, key: Buffer): { ok: true; payload: BundlePayload } | { ok: false; reason: VerifyFailure } {
	if (!bundle || typeof bundle !== "object") return { ok: false, reason: "malformed" };
	const { alg, payload, signature } = bundle as Record<string, unknown>;
	if (alg !== BUNDLE_ALG || typeof payload !== "string" || typeof signature !== "string" || !/^[a-f0-9]{64}$/.test(signature)) return { ok: false, reason: "malformed" };
	const expected = createHmac("sha256", key).update(payload, "utf8").digest();
	if (!timingSafeEqual(expected, Buffer.from(signature, "hex"))) return { ok: false, reason: "signature" };
	let parsed: BundlePayload;
	try {
		parsed = JSON.parse(payload);
	} catch {
		return { ok: false, reason: "malformed" };
	}
	if (parsed?.kind !== BUNDLE_KIND || parsed.v !== BUNDLE_VERSION) return { ok: false, reason: "kind" };
	if (typeof parsed.policyYaml !== "string" || policyHashOf(parsed.policyYaml) !== parsed.policyHash) return { ok: false, reason: "policy_hash" };
	return { ok: true, payload: parsed };
}
