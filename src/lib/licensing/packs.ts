import { createHash, createPublicKey, sign, verify as verifySignature, type KeyObject } from "node:crypto";
import { LICENSE_PUBLIC_KEYS } from "@/lib/licensing/keys";
import { AGENT_FEATURES } from "@/lib/licensing/agent-features";
import type { ModuleId } from "@/lib/modules/catalog";
import injectionRules from "@/lib/security/injection/rules.json";
import sequenceDefinitions from "@/lib/security/sequence/sequence.json";

// SHIELD: open-core agents — signed detection packs: the rules the platform
// delivers to the commercial agents of entitled organisations, so detection
// content is never in the open repository or the open binary.
//
// A compact JWS in the SDKs' signed-config form (agent-authorization/
// signing.ts signJws; sdk/go/rasp/config_client.go): header { alg: "EdDSA",
// typ: PACK_JWS_TYPE, kid }, signed over "<header>.<claims>". Signed with the
// licence signing key (issue.ts loadSigningKey), whose public keys are built
// into the agents (cli/ee/licensing/keys.go): packs are ours wherever they are
// served from, including a self-hosted server relaying them.
//
//   claims: { v: 1, pack, version, sequence, org, iat, exp, content }
//
// `sequence` only rises for a pack (agents refuse an older one); `org` binds
// the copy to the organisation it was served to. Not encrypted: integrity and
// expiry come from the signature, confidentiality from serving only entitled
// organisations.

export const PACK_JWS_TYPE = "shield360-pack+jws";
export const PACK_TTL_SECONDS = 14 * 24 * 60 * 60;
export const PACK_NAME = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
export const PACK_VERSION = /^[0-9A-Za-z][0-9A-Za-z._-]{0,31}$/;
export const MAX_PACKS_PER_REQUEST = 16;
const MAX_PACK_JWS = 4 * 1024 * 1024;

export type PackVersion = {
	version: string;
	/** Rises with every version of the pack; never reused. */
	sequence: number;
	/** sha256 of the content's JSON: a content change without a new version fails packs.test.ts. */
	sha256: string;
	content: () => unknown;
	minAgent?: string;
};

export type PackDefinition = {
	/** The licensed agent feature (agent-features.ts) that entitles the pack. */
	feature: string;
	/** Oldest first; the last is the current one. */
	versions: readonly PackVersion[];
};

export const AGENT_PACKS: Readonly<Record<string, PackDefinition>> = Object.freeze({
	// Sequence policies' built-in definitions (lib/security/sequence).
	sequence: {
		feature: "agent.sequence",
		versions: [{ version: "2026.11.18", sequence: 1, sha256: "a0ca1a757367ace0d4cc4b23d6d3aaa695e6c234d9622756e4e1e95d861730b3", content: () => sequenceDefinitions }],
	},
	// Prompt-injection rules (lib/security/injection); newer rules than the
	// open baseline ship here first.
	injection: {
		feature: "agent.injection_packs",
		versions: [{ version: "2026.11.18", sequence: 1, sha256: "9c350b58fbc3bba71bb5982e167322e1db0bbc120f9433694d9d09f8b05463bf", content: () => injectionRules }],
	},
});

export const contentHash = (content: unknown) => createHash("sha256").update(JSON.stringify(content)).digest("hex");

/** The module a pack needs. */
export const packModule = (name: string): ModuleId | null => {
	const def = Object.prototype.hasOwnProperty.call(AGENT_PACKS, name) ? AGENT_PACKS[name] : null;
	return def ? AGENT_FEATURES[def.feature] ?? null : null;
};

export type PackRequest = { name: string; version?: string };

/**
 * `names=sequence,injection@2026.11.18`: each a pack name, optionally with a
 * version. Null when the list is missing, too long, or any entry is malformed.
 */
export function parsePackRequest(value: string | null): PackRequest[] | null {
	if (typeof value !== "string" || !value.trim() || value.length > 2048) return null;
	const entries = value.split(",").map((e) => e.trim());
	if (entries.length > MAX_PACKS_PER_REQUEST) return null;
	const out: PackRequest[] = [];
	const seen = new Set<string>();
	for (const entry of entries) {
		const [name, version, extra] = entry.split("@");
		if (extra !== undefined || !PACK_NAME.test(name ?? "")) return null;
		if (version !== undefined && !PACK_VERSION.test(version)) return null;
		if (seen.has(name)) continue;
		seen.add(name);
		out.push(version === undefined ? { name } : { name, version });
	}
	return out;
}

/** The requested version of a pack (the current one when none is named), or null. */
export function findPack(request: PackRequest): { definition: PackDefinition; version: PackVersion } | null {
	if (!Object.prototype.hasOwnProperty.call(AGENT_PACKS, request.name)) return null;
	const definition = AGENT_PACKS[request.name];
	const version = request.version
		? definition.versions.find((v) => v.version === request.version)
		: definition.versions[definition.versions.length - 1];
	return version ? { definition, version } : null;
}

export type PackClaims = {
	v: 1;
	pack: string;
	version: string;
	sequence: number;
	org: string;
	iat: number;
	exp: number;
	minAgent?: string;
	content: unknown;
};

export function buildPackClaims(name: string, version: PackVersion, organisationId: string, now: Date): PackClaims {
	const iat = Math.floor(now.getTime() / 1000);
	return {
		v: 1,
		pack: name,
		version: version.version,
		sequence: version.sequence,
		org: organisationId,
		iat,
		exp: iat + PACK_TTL_SECONDS,
		...(version.minAgent ? { minAgent: version.minAgent } : {}),
		content: version.content(),
	};
}

const b64url = (value: Buffer | string) => Buffer.from(value).toString("base64url");

/** Signs pack claims under the licence key's kid, in signJws's compact form. */
export function signPack(claims: PackClaims, kid: string, key: KeyObject): string {
	const header = b64url(JSON.stringify({ alg: "EdDSA", typ: PACK_JWS_TYPE, kid }));
	const body = b64url(JSON.stringify(claims));
	return `${header}.${body}.${b64url(sign(null, Buffer.from(`${header}.${body}`), key))}`;
}

export type PackVerification =
	| { ok: true; claims: PackClaims; kid: string }
	| { ok: false; reason: "malformed" | "alg" | "typ" | "unknown_key" | "signature" | "version" | "expired" };

/** Verifies a pack as the agents do (cli/ee/packs is the one that matters). */
export function verifyPack(token: unknown, options: { keys?: Readonly<Record<string, string>>; now?: number } = {}): PackVerification {
	const keys = options.keys ?? LICENSE_PUBLIC_KEYS;
	if (typeof token !== "string" || token.length > MAX_PACK_JWS) return { ok: false, reason: "malformed" };
	const parts = token.split(".");
	if (parts.length !== 3 || !parts.every((p) => /^[A-Za-z0-9_-]+$/.test(p))) return { ok: false, reason: "malformed" };
	let header: Record<string, unknown>;
	let claims: PackClaims;
	try {
		header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
		claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
	} catch {
		return { ok: false, reason: "malformed" };
	}
	if (header?.alg !== "EdDSA") return { ok: false, reason: "alg" };
	if (header.typ !== PACK_JWS_TYPE) return { ok: false, reason: "typ" };
	const kid = header.kid;
	if (typeof kid !== "string" || !Object.prototype.hasOwnProperty.call(keys, kid)) return { ok: false, reason: "unknown_key" };
	let signed = false;
	try {
		const publicKey = createPublicKey({ key: Buffer.from(keys[kid], "base64"), format: "der", type: "spki" });
		signed = verifySignature(null, Buffer.from(`${parts[0]}.${parts[1]}`), publicKey, Buffer.from(parts[2], "base64url"));
	} catch {
		signed = false;
	}
	if (!signed) return { ok: false, reason: "signature" };
	if (!claims || claims.v !== 1) return { ok: false, reason: "version" };
	if (typeof claims.exp !== "number" || (options.now ?? Date.now()) / 1000 >= claims.exp + 60) return { ok: false, reason: "expired" };
	return { ok: true, claims, kid };
}
