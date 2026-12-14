import { createPublicKey, randomBytes, verify as verifySignature, type KeyObject } from "node:crypto";
import { LICENSE_PUBLIC_KEYS } from "@/lib/licensing/keys";
import { loadSigningKey, signPayload, type IssuedPayload, type SigningKeyProblem } from "@/lib/licensing/issue";
import { constantTimeEqual, LICENSE_PREFIX, MAX_LICENSE_LENGTH } from "@/lib/licensing/verify";
import { agentFeaturesFor, catalogueOrder } from "@/lib/licensing/agent-features";
import { isModuleId, type ModuleId } from "@/lib/modules/catalog";

// SHIELD: open-core agents — the agent entitlement: what the hosted SaaS
// tells one enrolled agent (collector, AI proxy, Edge) it may run of the
// commercial build's licensed features.
//
// The licence envelope and key, nothing new: S360L1.<payload>.<signature>,
// signed with SHIELD360_LICENSE_SIGNING_KEY (issue.ts) over "S360L1." + the
// payload segment. The payload is `v: 3, kind: "agent"`, which verify.ts
// refuses (unsupported_version), so an entitlement can never stand in for a
// deployment's licence. The commercial agents verify it with the public keys
// built into them (cli/ee/licensing), so a server that is not ours cannot
// unlock anything.
//
//   { v: 3, kind: "agent", kid, licenseId: "ent_…", customer: { name, id },
//     project, environment, device, deviceKind, seats?, features, modules,
//     issuedAt, notBefore, expiresAt, graceDays }
//
// customer.id is the organisation; project, environment (database config)
// and device scope it. Short-lived (14 days, 7 days' grace) instead of online
// revocation: an organisation that stops paying stops getting new ones.

export const AGENT_ENTITLEMENT_VERSION = 3;
export const AGENT_ENTITLEMENT_DAYS = 14;
export const AGENT_ENTITLEMENT_GRACE_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const SCOPE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const DEVICE_KIND = /^[a-z]{1,32}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export type AgentEntitlementInput = {
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	deviceId: string;
	deviceKind: string;
	modules: readonly ModuleId[];
};

/** The payload exactly as it is signed (key order included). */
export type AgentEntitlementPayload = {
	v: 3;
	kind: "agent";
	kid: string;
	licenseId: string;
	customer: { name: string; id: string };
	project: string;
	environment: string;
	device: string;
	deviceKind: string;
	features: string[];
	modules: ModuleId[];
	issuedAt: string;
	notBefore: string;
	expiresAt: string;
	graceDays: number;
};

export const newEntitlementId = () => `ent_${randomBytes(8).toString("hex")}`;

/** Whether an input's identifiers are fit to sign. */
export function validEntitlementInput(input: AgentEntitlementInput): boolean {
	return (
		[input.organisationId, input.projectId, input.databaseConfigId, input.deviceId].every((id) => typeof id === "string" && SCOPE_ID.test(id)) &&
		DEVICE_KIND.test(input.deviceKind) &&
		input.modules.every(isModuleId)
	);
}

export function buildAgentEntitlement(input: AgentEntitlementInput, kid: string, id: string, now: Date): AgentEntitlementPayload {
	const modules = catalogueOrder(input.modules);
	return {
		v: 3,
		kind: "agent",
		kid,
		licenseId: id,
		// The organisation's id as its name too: the agent needs no more.
		customer: { name: input.organisationId, id: input.organisationId },
		project: input.projectId,
		environment: input.databaseConfigId,
		device: input.deviceId,
		deviceKind: input.deviceKind,
		features: agentFeaturesFor(modules),
		modules,
		issuedAt: now.toISOString(),
		notBefore: now.toISOString(),
		expiresAt: new Date(now.getTime() + AGENT_ENTITLEMENT_DAYS * DAY_MS).toISOString(),
		graceDays: AGENT_ENTITLEMENT_GRACE_DAYS,
	};
}

/** Signs a payload with a key: the same envelope as a licence. */
export function signAgentEntitlement(payload: AgentEntitlementPayload, key: KeyObject): string {
	return signPayload(payload as unknown as IssuedPayload, key);
}

export type AgentEntitlementIssue =
	| { ok: true; token: string; payload: AgentEntitlementPayload }
	| { ok: false; problem: SigningKeyProblem | "invalid_input" };

/** Signs an entitlement with the configured licence signing key. Never throws, never returns the key. */
export function issueAgentEntitlement(
	input: AgentEntitlementInput,
	options: { env?: Record<string, string | undefined>; keys?: Readonly<Record<string, string>>; now?: Date; id?: string } = {}
): AgentEntitlementIssue {
	if (!validEntitlementInput(input)) return { ok: false, problem: "invalid_input" };
	const signing = loadSigningKey(options.env, options.keys);
	if (!signing.ok) return { ok: false, problem: signing.problem };
	const payload = buildAgentEntitlement(input, signing.kid, options.id ?? newEntitlementId(), options.now ?? new Date());
	return { ok: true, token: signAgentEntitlement(payload, signing.key), payload };
}

export type AgentEntitlementVerification =
	| { ok: true; payload: AgentEntitlementPayload }
	| { ok: false; reason: "malformed" | "unsupported_version" | "unknown_key" | "bad_signature" | "device_mismatch" | "expired" };

/**
 * Verifies an agent entitlement as the commercial agents do (the Go port in
 * cli/ee/licensing is the one that matters; this one is for the server's own
 * tests and support tools). Past expiry plus grace is `expired`.
 */
export function verifyAgentEntitlement(
	token: unknown,
	options: { keys?: Readonly<Record<string, string>>; now?: number; device?: string } = {}
): AgentEntitlementVerification {
	const keys = options.keys ?? LICENSE_PUBLIC_KEYS;
	if (typeof token !== "string" || !token.trim() || token.length > MAX_LICENSE_LENGTH) return { ok: false, reason: "malformed" };
	const parts = token.trim().split(".");
	if (parts.length !== 3 || parts[0] !== LICENSE_PREFIX) return { ok: false, reason: "malformed" };
	const [, segment, sigSegment] = parts;
	const bytes = Buffer.from(segment, "base64url");
	const signature = Buffer.from(sigSegment, "base64url");
	if (bytes.toString("base64url") !== segment || signature.toString("base64url") !== sigSegment || signature.length !== 64) {
		return { ok: false, reason: "malformed" };
	}
	let raw: Record<string, unknown>;
	try {
		raw = JSON.parse(bytes.toString("utf8"));
	} catch {
		return { ok: false, reason: "malformed" };
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, reason: "malformed" };
	if (raw.v !== AGENT_ENTITLEMENT_VERSION || raw.kind !== "agent") return { ok: false, reason: "unsupported_version" };
	if (typeof raw.kid !== "string" || !Object.prototype.hasOwnProperty.call(keys, raw.kid)) return { ok: false, reason: "unknown_key" };
	let signed = false;
	try {
		const publicKey = createPublicKey({ key: Buffer.from(keys[raw.kid], "base64"), format: "der", type: "spki" });
		signed = publicKey.asymmetricKeyType === "ed25519" && verifySignature(null, Buffer.from(`${LICENSE_PREFIX}.${segment}`, "ascii"), publicKey, signature);
	} catch {
		signed = false;
	}
	if (!signed) return { ok: false, reason: "bad_signature" };
	const p = raw as unknown as AgentEntitlementPayload;
	const customer = p.customer as unknown as Record<string, unknown> | undefined;
	if (
		!customer ||
		typeof customer.id !== "string" ||
		!SCOPE_ID.test(customer.id) ||
		!Array.isArray(p.modules) ||
		!p.modules.every(isModuleId) ||
		!Array.isArray(p.features) ||
		typeof p.expiresAt !== "string" ||
		!ISO.test(p.expiresAt) ||
		typeof p.graceDays !== "number"
	) {
		return { ok: false, reason: "malformed" };
	}
	if (options.device && p.device && !constantTimeEqual(p.device, options.device)) return { ok: false, reason: "device_mismatch" };
	const now = options.now ?? Date.now();
	if (now >= Date.parse(p.expiresAt) + p.graceDays * DAY_MS) return { ok: false, reason: "expired" };
	return { ok: true, payload: p };
}
