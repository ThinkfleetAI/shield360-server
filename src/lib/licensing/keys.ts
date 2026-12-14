// SHIELD: licensing — the public keys a licence may be signed with.
//
// Each entry is a key id (`kid`) and the Ed25519 public key for it, as
// base64 SubjectPublicKeyInfo DER. A licence names its `kid`; a licence
// naming a kid that is not listed here is refused.
//
// Rotating: generate a new keypair with the issuing tool, add its public key
// here under a new kid, release, and only then start issuing with it. Keep the
// old kid listed for as long as licences signed with it are still in force.
// The private keys are never in this repository (tools/licensing/README.md).
//
// Keep each entry on one line, `"kid": "base64",`: tools/licensing/issue.mjs
// reads this file with a regular expression to inspect licences.

export const LICENSE_PUBLIC_KEYS: Readonly<Record<string, string>> = Object.freeze({
	"2026-09": "MCowBQYDK2VwAyEAGOsh/AvR6CPa0t9YrK1mKs1x5kzr8dGf7RR+lyds++4=",
});

/**
 * Licence ids withdrawn before their expiry (a refund, a leaked file).
 * Built into the release. Revocations made since reach deployments through the
 * signed revocation list (revocations.ts), which is merged with this set.
 */
export const REVOKED_LICENSE_IDS: ReadonlySet<string> = new Set<string>([]);
