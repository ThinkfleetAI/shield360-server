/**
 * @jest-environment node
 *
 * SHIELD: open-core agents — cross-language test vectors. The server's own
 * signing code (issue.ts, agent-entitlement.ts, revocations.ts, packs.ts)
 * signs every vector with a test key derived from a fixed seed; Ed25519 is
 * deterministic, so the tokens are the same on every run and must equal
 * cli/ee/licensing/testdata/vectors.json byte for byte. The commercial
 * agents' Go verifier (cli/ee/licensing, cli/ee/packs) checks the same file,
 * so a change to the format on either side fails a test on that side.
 *
 * Regenerate after an intended change: UPDATE_VECTORS=1 npx jest agent-vectors
 */

import { createHash, createPrivateKey, createPublicKey, sign } from "crypto";
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { buildPayload, signPayload, type IssueInput, type IssuedPayload } from "@/lib/licensing/issue";
import { verifyLicense } from "@/lib/licensing/verify";
import { buildAgentEntitlement, signAgentEntitlement, verifyAgentEntitlement } from "@/lib/licensing/agent-entitlement";
import { buildRevocationPayload, signRevocationList, verifyRevocationList } from "@/lib/licensing/revocations";
import { buildPackClaims, signPack, verifyPack, type PackVersion } from "@/lib/licensing/packs";

const VECTORS = join(__dirname, "../../../../../../cli/ee/licensing/testdata/vectors.json");

// The test key: never a real one. PKCS#8 DER for an Ed25519 seed is a fixed
// 16-byte header followed by the 32-byte seed.
const seed = createHash("sha256").update("shield360 licensing test vectors (not a real key)").digest();
const key = createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
const KID = "test-vectors";
const SPKI = createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64");
const keys = { [KID]: SPKI };

const NOW = "2026-11-18T12:00:00.000Z";
const now = new Date(NOW);
const DEPLOYMENT = "acme-prod";
const DEVICE = "dev_1";
const REVOKED = "lic_revoked";
const DAY = 24 * 60 * 60 * 1000;

const segment = (value: object) => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
/** Signs any object as an S360L1 token (for payloads the issuer would never build). */
const signRaw = (payload: object) => signPayload(payload as IssuedPayload, key);
const flipSignature = (token: string) => {
	const parts = token.split(".");
	const sig = Buffer.from(parts[2], "base64url");
	sig[0] ^= 1;
	return `${parts[0]}.${parts[1]}.${sig.toString("base64url")}`;
};

const base: IssueInput = {
	kind: "base",
	customerName: "Acme",
	customerId: "acme-001",
	seats: 250,
	modules: [{ id: "compliance" }, { id: "finance", seats: 50, expiresAt: "2027-03-31T23:59:59.000Z" }],
	features: ["edge.decoys", "sso"],
	expiresAt: "2027-09-30T23:59:59.000Z",
	graceDays: 15,
	deploymentId: DEPLOYMENT,
};
const license = (input: Partial<IssueInput>, id: string, at = now) => signPayload(buildPayload({ ...base, ...input }, KID, id, at), key);

const entitlementInput = {
	organisationId: "org_acme",
	projectId: "proj_1",
	databaseConfigId: "db_1",
	deviceId: DEVICE,
	deviceKind: "machine",
	modules: ["security", "developer"] as const,
};
const entitlement = (at: Date, input: Partial<typeof entitlementInput> = {}) =>
	signAgentEntitlement(buildAgentEntitlement({ ...entitlementInput, ...input, modules: [...(input.modules ?? entitlementInput.modules)] }, KID, "ent_0001", at), key);

type LicenseVector = { name: string; token: string; ok: boolean; reason?: string; kind?: string; state?: string; modules?: string[]; features?: string[] };

function licenseVectors(): LicenseVector[] {
	const valid = license({}, "lic_base");
	const agent = entitlement(now);
	const parts = valid.split(".");
	return [
		{ name: "base license", token: valid, ok: true, kind: "base", state: "valid", modules: ["finance", "compliance"], features: ["edge.decoys", "sso"] },
		{ name: "base license, every module", token: license({ modules: undefined, deploymentId: undefined }, "lic_all"), ok: true, kind: "base", state: "valid", modules: ["developer", "observability", "finance", "compliance", "security"] },
		{ name: "base license in its grace", token: license({ expiresAt: "2026-11-10T00:00:00.000Z", notBefore: "2026-01-01T00:00:00.000Z" }, "lic_grace", new Date("2026-01-01T00:00:00.000Z")), ok: true, kind: "base", state: "grace", modules: ["finance", "compliance"] },
		{ name: "add-on license", token: license({ kind: "addon", seats: undefined, modules: [{ id: "security" }], features: [], deploymentId: undefined }, "lic_addon"), ok: true, kind: "addon", state: "valid", modules: ["security"] },
		{ name: "agent entitlement", token: agent, ok: true, kind: "agent", state: "valid", modules: ["developer", "observability", "security"] },
		{ name: "agent entitlement in its grace", token: entitlement(new Date(now.getTime() - 17 * DAY)), ok: true, kind: "agent", state: "grace", modules: ["developer", "observability", "security"] },
		{ name: "agent entitlement past its grace", token: entitlement(new Date(now.getTime() - 22 * DAY)), ok: true, kind: "agent", state: "expired", modules: [] },
		{ name: "agent entitlement for another device", token: entitlement(now, { deviceId: "dev_2" }), ok: false, reason: "device_mismatch" },
		{ name: "not yet valid", token: license({ notBefore: "2026-12-01T00:00:00.000Z" }, "lic_later"), ok: false, reason: "not_yet_valid" },
		{ name: "bound to another deployment", token: license({ deploymentId: "other-prod" }, "lic_other"), ok: false, reason: "deployment_mismatch" },
		{ name: "revoked", token: license({}, REVOKED), ok: false, reason: "revoked" },
		{ name: "bad signature", token: flipSignature(valid), ok: false, reason: "bad_signature" },
		{ name: "payload swapped under a signature", token: `${parts[0]}.${segment({ ...JSON.parse(Buffer.from(parts[1], "base64url").toString()), seats: 9999 })}.${parts[2]}`, ok: false, reason: "bad_signature" },
		{ name: "unknown key", token: signRaw({ ...buildPayload(base, "other-kid", "lic_kid", now) }), ok: false, reason: "unknown_key" },
		{ name: "unsupported version", token: signRaw({ ...buildPayload(base, KID, "lic_v4", now), v: 4 }), ok: false, reason: "unsupported_version" },
		{ name: "v3 that is not an agent entitlement", token: signRaw({ ...buildPayload(base, KID, "lic_v3", now), v: 3 }), ok: false, reason: "unsupported_version" },
		{ name: "signed but malformed (no seats)", token: signRaw({ ...buildPayload(base, KID, "lic_noseats", now), seats: 0 }), ok: false, reason: "malformed" },
		{ name: "signed but malformed (bad date)", token: signRaw({ ...buildPayload(base, KID, "lic_baddate", now), expiresAt: "2027-13-01" }), ok: false, reason: "malformed" },
		{ name: "date-only expiry rolls over as JavaScript does", token: signRaw({ ...buildPayload(base, KID, "lic_rollover", now), expiresAt: "2027-02-30" }), ok: true, kind: "base", state: "valid", modules: ["finance", "compliance"] },
		{ name: "not a license", token: "S360L1.abc", ok: false, reason: "malformed" },
		{ name: "wrong prefix", token: valid.replace(/^S360L1/, "S360R1"), ok: false, reason: "malformed" },
		{ name: "padded base64", token: `${parts[0]}.${parts[1]}=.${parts[2]}`, ok: false, reason: "malformed" },
	];
}

function revocationVectors() {
	const list = signRevocationList(buildRevocationPayload(KID, [REVOKED, "lic_other_revoked"], now, 0), key);
	return [
		{ name: "revocation list", token: list, ok: true, sequence: now.getTime(), revoked: ["lic_other_revoked", REVOKED] },
		{ name: "revocation list, bad signature", token: flipSignature(list), ok: false, reason: "bad_signature" },
		{ name: "revocation list, unknown key", token: signRevocationList(buildRevocationPayload("other-kid", [REVOKED], now, 0), key), ok: false, reason: "unknown_key" },
		{ name: "a license is not a revocation list", token: license({}, "lic_base"), ok: false, reason: "malformed" },
	];
}

const packVersion = (over: Partial<PackVersion> = {}): PackVersion => ({
	version: "2026.11.18",
	sequence: 3,
	sha256: "",
	content: () => ({ rules: [{ id: "r1", pattern: "ignore previous instructions" }] }),
	...over,
});
const pack = (at: Date, over: Partial<PackVersion> = {}, org = "org_acme", name = "injection") => signPack(buildPackClaims(name, packVersion(over), org, at), KID, key);
const packHeader = (header: object, claimsFrom: string) => {
	const [, body] = claimsFrom.split(".");
	const h = Buffer.from(JSON.stringify(header)).toString("base64url");
	return `${h}.${body}.${sign(null, Buffer.from(`${h}.${body}`), key).toString("base64url")}`;
};

function packVectors() {
	const valid = pack(now);
	return [
		{ name: "pack", token: valid, pack: "injection", org: "org_acme", agentVersion: "v1.4.0", ok: true, state: "valid", sequence: 3, version: "2026.11.18" },
		{ name: "pack in its grace", token: pack(new Date(now.getTime() - 16 * DAY)), pack: "injection", org: "org_acme", agentVersion: "v1.4.0", ok: true, state: "grace", sequence: 3, version: "2026.11.18" },
		{ name: "pack past its grace", token: pack(new Date(now.getTime() - 22 * DAY)), pack: "injection", org: "org_acme", agentVersion: "v1.4.0", ok: false, reason: "expired" },
		{ name: "pack for another organization", token: valid, pack: "injection", org: "org_other", agentVersion: "v1.4.0", ok: false, reason: "org_mismatch" },
		{ name: "pack under another name", token: valid, pack: "sequence", org: "org_acme", agentVersion: "v1.4.0", ok: false, reason: "wrong_pack" },
		{ name: "pack needing a newer agent", token: pack(now, { minAgent: "v2.0.0" }), pack: "injection", org: "org_acme", agentVersion: "v1.4.0", ok: false, reason: "agent_too_old" },
		{ name: "pack, development agent", token: pack(now, { minAgent: "v2.0.0" }), pack: "injection", org: "org_acme", agentVersion: "dev", ok: true, state: "valid", sequence: 3, version: "2026.11.18" },
		{ name: "pack, bad signature", token: flipSignature(valid), pack: "injection", org: "org_acme", agentVersion: "v1.4.0", ok: false, reason: "signature" },
		{ name: "pack, unknown key", token: packHeader({ alg: "EdDSA", typ: "shield360-pack+jws", kid: "other-kid" }, valid), pack: "injection", org: "org_acme", agentVersion: "v1.4.0", ok: false, reason: "unknown_key" },
		{ name: "pack, another type (a RASP config)", token: packHeader({ alg: "EdDSA", typ: "shield360-rasp+jws", kid: KID }, valid), pack: "injection", org: "org_acme", agentVersion: "v1.4.0", ok: false, reason: "typ" },
		{ name: "pack, not EdDSA", token: packHeader({ alg: "HS256", typ: "shield360-pack+jws", kid: KID }, valid), pack: "injection", org: "org_acme", agentVersion: "v1.4.0", ok: false, reason: "alg" },
	];
}

function build() {
	return {
		_comment: [
			"Cross-language test vectors for S360L1 licenses and agent entitlements, S360R1 revocation lists and shield360-pack+jws packs.",
			"Generated by src/client/src/__tests__/lib/licensing/agent-vectors.test.ts with a test key derived from a fixed seed (never a real key); checked by that test and by cli/ee/licensing and cli/ee/packs. Do not edit by hand: UPDATE_VECTORS=1 npx jest agent-vectors.",
		],
		keys,
		now: NOW,
		deploymentId: DEPLOYMENT,
		device: DEVICE,
		revoked: [REVOKED],
		licenses: licenseVectors(),
		revocations: revocationVectors(),
		packs: packVectors(),
	};
}

const vectors = build();

it("matches the checked-in vectors byte for byte", () => {
	const text = `${JSON.stringify(vectors, null, 2)}\n`;
	if (process.env.UPDATE_VECTORS === "1") writeFileSync(VECTORS, text);
	expect(readFileSync(VECTORS, "utf8")).toBe(text);
});

it("verify.ts agrees with every license vector it can read, and refuses every agent entitlement", () => {
	const options = { keys, now: now.getTime(), revoked: new Set([REVOKED]), deploymentId: DEPLOYMENT };
	for (const v of vectors.licenses) {
		const r = verifyLicense(v.token, options);
		if (v.kind === "agent" || v.reason === "device_mismatch") {
			expect({ name: v.name, reason: r.ok ? "ok" : r.reason }).toEqual({ name: v.name, reason: "unsupported_version" });
			continue;
		}
		// verify.ts does not judge expiry or device; the vector's state is the Go side's.
		expect({ name: v.name, ok: r.ok, reason: r.ok ? undefined : r.reason }).toEqual({ name: v.name, ok: v.ok, reason: v.reason });
	}
});

it("verifyAgentEntitlement agrees with the agent vectors", () => {
	for (const v of vectors.licenses.filter((x) => x.kind === "agent" || x.reason === "device_mismatch")) {
		const r = verifyAgentEntitlement(v.token, { keys, now: now.getTime(), device: DEVICE });
		const want = v.ok ? (v.state === "expired" ? "expired" : "ok") : v.reason;
		expect({ name: v.name, got: r.ok ? "ok" : r.reason }).toEqual({ name: v.name, got: want });
	}
});

it("verifyRevocationList agrees with the revocation vectors", () => {
	for (const v of vectors.revocations) {
		const r = verifyRevocationList(v.token, { keys });
		expect({ name: v.name, ok: r.ok, reason: r.ok ? undefined : r.reason }).toEqual({ name: v.name, ok: v.ok, reason: v.reason });
	}
});

it("verifyPack accepts the packs it signed and refuses tampered ones", () => {
	for (const v of vectors.packs) {
		const r = verifyPack(v.token, { keys, now: now.getTime() });
		// Grace, organisation, name and agent version are the agent's checks.
		if (["signature", "unknown_key", "typ", "alg"].includes(v.reason ?? "")) expect({ name: v.name, reason: r.ok ? "ok" : r.reason }).toEqual({ name: v.name, reason: v.reason });
		else if (v.state === "valid") expect({ name: v.name, ok: r.ok }).toEqual({ name: v.name, ok: true });
	}
});
