import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, timingSafeEqual, verify } from "node:crypto";

// SHIELD: managed relay — the wire format between a customer install and the
// provider's operator console. Shared by both ends; pure (node:crypto only).
//
// Every message is a signed envelope, the licence's shape (lib/licensing):
//
//   S360R1.<base64url(payload JSON)>.<base64url(Ed25519 signature)>
//
// The signature covers the ASCII bytes "S360R1." + the payload segment as
// sent, so nothing is re-serialised before it is checked. Two kinds ride in it:
//
//   batch     install → console: a redacted summary (redaction.ts), signed
//             with the install's own key, which the console pins at enrolment
//   inbound   console → install: a finding, proposed action, playbook trigger
//             or reply, signed with the console's key, which the install pins
//             from the connection string an admin pasted
//
// Freshness: a batch is refused more than BATCH_MAX_AGE_MS after it was
// issued (or more than CLOCK_SKEW_MS ahead), and an inbound message after its
// own expiry. Replays: the console keeps every batch id and the highest
// sequence number; the install keeps every inbound message id.

export const RELAY_PREFIX = "S360R1";
export const CONNECTION_PREFIX = "S360C1";
export const RELAY_VERSION = 1;
/** A batch is a summary, not raw data: anything this large is not one. */
export const MAX_RELAY_TOKEN_LENGTH = 2 * 1024 * 1024;
export const MAX_INBOUND_TOKEN_LENGTH = 32 * 1024;
export const CLOCK_SKEW_MS = 5 * 60 * 1000;
export const BATCH_MAX_AGE_MS = 15 * 60 * 1000;
/** How long an inbound message stays valid: an action request lapses after 72 hours anyway. */
export const INBOUND_TTL_MS = 72 * 60 * 60 * 1000;
export const MAX_ACKS = 200;
export const MAX_INBOUND_PER_RESPONSE = 50;

export const INBOUND_TYPES = ["finding", "action", "playbook_trigger", "reply"] as const;
export type InboundType = (typeof INBOUND_TYPES)[number];
export const ACK_OUTCOMES = ["applied", "refused"] as const;
export type AckOutcome = (typeof ACK_OUTCOMES)[number];

const B64URL = /^[A-Za-z0-9_-]+$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const CODE = /^[A-Za-z0-9_-]{32,128}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const KEY_TEXT = /^[A-Za-z0-9+/]{40,200}={0,2}$/;

export type KeyPair = { publicKey: string; privateKey: string };

/** A fresh Ed25519 pair: public as base64 SPKI DER, private as base64 PKCS8 DER. */
export function generateRelayKeyPair(): KeyPair {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	return {
		publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
		privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64"),
	};
}

/** The first 16 hex digits of the key's SHA-256: what people compare by eye. */
export function relayKeyFingerprint(publicKey: string): string {
	return createHash("sha256").update(publicKey, "utf8").digest("hex").slice(0, 16);
}

export const isKeyText = (value: unknown): value is string => typeof value === "string" && KEY_TEXT.test(value);

/** A one-time enrolment code: 32 random bytes. */
export const newEnrolCode = () => randomBytes(32).toString("base64url");
export const hashEnrolCode = (code: string) => createHash("sha256").update(code, "utf8").digest("hex");

/** Two strings compared without a timing signal. */
export function constantTimeEqualText(a: string, b: string): boolean {
	const left = Buffer.from(a, "utf8");
	const right = Buffer.from(b, "utf8");
	if (left.length !== right.length) {
		timingSafeEqual(left, left);
		return false;
	}
	return timingSafeEqual(left, right);
}

function decodeSegment(segment: string): Buffer | null {
	if (!segment || !B64URL.test(segment)) return null;
	const bytes = Buffer.from(segment, "base64url");
	if (bytes.length === 0 || bytes.toString("base64url") !== segment) return null;
	return bytes;
}

export function signRelayToken(payload: object, privateKey: string): string {
	const segment = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
	const key = createPrivateKey({ key: Buffer.from(privateKey, "base64"), format: "der", type: "pkcs8" });
	const signature = sign(null, Buffer.from(`${RELAY_PREFIX}.${segment}`, "ascii"), key);
	return `${RELAY_PREFIX}.${segment}.${signature.toString("base64url")}`;
}

export type DecodedRelayToken = { raw: unknown; payloadSegment: string; signature: Buffer };

/**
 * The token's parts, NOT verified: only to find which customer it names (and
 * the key it offers) before the signature is checked against the right key.
 */
export function decodeRelayToken(token: unknown, maxLength = MAX_RELAY_TOKEN_LENGTH): DecodedRelayToken | null {
	if (typeof token !== "string") return null;
	const text = token.trim();
	if (!text || text.length > maxLength) return null;
	const parts = text.split(".");
	if (parts.length !== 3 || parts[0] !== RELAY_PREFIX) return null;
	const payload = decodeSegment(parts[1]);
	const signature = decodeSegment(parts[2]);
	if (!payload || !signature || signature.length !== 64) return null;
	try {
		return { raw: JSON.parse(payload.toString("utf8")), payloadSegment: parts[1], signature };
	} catch {
		return null;
	}
}

/** Whether the decoded token was signed by `publicKey` (base64 SPKI DER, Ed25519). Never throws. */
export function verifyRelaySignature(decoded: DecodedRelayToken, publicKey: string): boolean {
	if (!isKeyText(publicKey)) return false;
	try {
		const key = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
		if (key.asymmetricKeyType !== "ed25519") return false;
		return verify(null, Buffer.from(`${RELAY_PREFIX}.${decoded.payloadSegment}`, "ascii"), key, decoded.signature);
	} catch {
		return false;
	}
}

// ------------------------------------------------------------- the batch

export type RelayLicence = { id: string; deploymentId: string | null; expiresAt: string; graceDays: number };

export type RelayAck = { id: string; outcome: AckOutcome; reason?: string; ref?: string };

export type BatchPayload = {
	v: 1;
	kind: "batch";
	customerId: string;
	batchId: string;
	seq: number;
	issuedAt: string;
	/** Until the console has pinned it. */
	publicKey?: string;
	/** The one-time enrolment code, on the first batch only. */
	enrol?: string;
	/** Self-hosted: the licence in force. Null on the hosted service. */
	licence: RelayLicence | null;
	acks: RelayAck[];
	/** The redacted summary (redaction.ts); sections left out are unchanged since the last full batch. */
	summary: Record<string, unknown>;
};

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function parseLicence(value: unknown): RelayLicence | null | undefined {
	if (value === null || value === undefined) return null;
	if (!isObject(value)) return undefined;
	if (typeof value.id !== "string" || !value.id || value.id.length > 128) return undefined;
	if (value.deploymentId !== null && (typeof value.deploymentId !== "string" || value.deploymentId.length > 128)) return undefined;
	if (typeof value.expiresAt !== "string" || !Number.isFinite(Date.parse(value.expiresAt))) return undefined;
	if (typeof value.graceDays !== "number" || !Number.isInteger(value.graceDays) || value.graceDays < 0 || value.graceDays > 365) return undefined;
	return { id: value.id, deploymentId: (value.deploymentId as string | null) ?? null, expiresAt: value.expiresAt, graceDays: value.graceDays };
}

function parseAcks(value: unknown): RelayAck[] | null {
	if (!Array.isArray(value) || value.length > MAX_ACKS) return null;
	const out: RelayAck[] = [];
	for (const item of value) {
		if (!isObject(item) || typeof item.id !== "string" || !ID.test(item.id)) return null;
		if (!(ACK_OUTCOMES as readonly string[]).includes(item.outcome as string)) return null;
		const reason = typeof item.reason === "string" ? item.reason.slice(0, 64) : undefined;
		const ref = typeof item.ref === "string" && ID.test(item.ref) ? item.ref : undefined;
		out.push({ id: item.id, outcome: item.outcome as AckOutcome, ...(reason ? { reason } : {}), ...(ref ? { ref } : {}) });
	}
	return out;
}

/** A batch payload's envelope fields, checked. Null when any is missing or malformed. The summary is checked by the console's reader. */
export function parseBatchPayload(raw: unknown): BatchPayload | null {
	if (!isObject(raw) || raw.v !== RELAY_VERSION || raw.kind !== "batch") return null;
	if (typeof raw.customerId !== "string" || !ID.test(raw.customerId)) return null;
	if (typeof raw.batchId !== "string" || !ID.test(raw.batchId)) return null;
	if (typeof raw.seq !== "number" || !Number.isInteger(raw.seq) || raw.seq < 1) return null;
	if (typeof raw.issuedAt !== "string" || !ISO.test(raw.issuedAt)) return null;
	if (raw.publicKey !== undefined && !isKeyText(raw.publicKey)) return null;
	if (raw.enrol !== undefined && (typeof raw.enrol !== "string" || !CODE.test(raw.enrol))) return null;
	const licence = parseLicence(raw.licence);
	if (licence === undefined) return null;
	const acks = parseAcks(raw.acks ?? []);
	if (!acks) return null;
	if (!isObject(raw.summary)) return null;
	return {
		v: 1,
		kind: "batch",
		customerId: raw.customerId,
		batchId: raw.batchId,
		seq: raw.seq,
		issuedAt: raw.issuedAt,
		...(raw.publicKey ? { publicKey: raw.publicKey as string } : {}),
		...(raw.enrol ? { enrol: raw.enrol as string } : {}),
		licence,
		acks,
		summary: raw.summary,
	};
}

export type Freshness = "fresh" | "expired" | "future";

/** Whether a batch issued at `issuedAt` may still be accepted at `now`. */
export function batchFreshness(issuedAt: string, now = new Date()): Freshness {
	const at = Date.parse(issuedAt);
	if (!Number.isFinite(at)) return "expired";
	if (at - now.getTime() > CLOCK_SKEW_MS) return "future";
	if (now.getTime() - at > BATCH_MAX_AGE_MS) return "expired";
	return "fresh";
}

/** Whether a licence a batch carries is still in force (its grace included). */
export function licenceInForce(licence: Pick<RelayLicence, "expiresAt" | "graceDays">, now = new Date()): boolean {
	const expires = Date.parse(licence.expiresAt);
	return Number.isFinite(expires) && expires + licence.graceDays * 86_400_000 > now.getTime();
}

// ------------------------------------------------------------- inbound

export type InboundPayload = {
	v: 1;
	kind: "inbound";
	customerId: string;
	id: string;
	type: InboundType;
	issuedAt: string;
	expiresAt: string;
	/** The provider's staff member who wrote it, as their console knows them. */
	author: string;
	body: Record<string, unknown>;
};

export function parseInboundPayload(raw: unknown): InboundPayload | null {
	if (!isObject(raw) || raw.v !== RELAY_VERSION || raw.kind !== "inbound") return null;
	if (typeof raw.customerId !== "string" || !ID.test(raw.customerId)) return null;
	if (typeof raw.id !== "string" || !ID.test(raw.id)) return null;
	if (!(INBOUND_TYPES as readonly string[]).includes(raw.type as string)) return null;
	if (typeof raw.issuedAt !== "string" || !ISO.test(raw.issuedAt)) return null;
	if (typeof raw.expiresAt !== "string" || !ISO.test(raw.expiresAt)) return null;
	if (typeof raw.author !== "string" || !raw.author.trim() || raw.author.length > 200) return null;
	if (!isObject(raw.body)) return null;
	return { v: 1, kind: "inbound", customerId: raw.customerId, id: raw.id, type: raw.type as InboundType, issuedAt: raw.issuedAt, expiresAt: raw.expiresAt, author: raw.author.trim(), body: raw.body };
}

export type InboundCheck = { ok: true; payload: InboundPayload } | { ok: false; reason: "malformed" | "bad_signature" | "wrong_customer" | "expired" | "future" };

/**
 * An inbound message checked end to end: its shape, the console's signature
 * against the pinned key, that it is for this customer, and that it is in date.
 */
export function verifyInbound(token: unknown, consoleKey: string, customerId: string, now = new Date()): InboundCheck {
	const decoded = decodeRelayToken(token, MAX_INBOUND_TOKEN_LENGTH);
	if (!decoded) return { ok: false, reason: "malformed" };
	if (!verifyRelaySignature(decoded, consoleKey)) return { ok: false, reason: "bad_signature" };
	const payload = parseInboundPayload(decoded.raw);
	if (!payload) return { ok: false, reason: "malformed" };
	if (!constantTimeEqualText(payload.customerId, customerId)) return { ok: false, reason: "wrong_customer" };
	if (Date.parse(payload.issuedAt) - now.getTime() > CLOCK_SKEW_MS) return { ok: false, reason: "future" };
	if (Date.parse(payload.expiresAt) <= now.getTime()) return { ok: false, reason: "expired" };
	return { ok: true, payload };
}

// ------------------------------------------------------------- connecting

/**
 * What an admin pastes to connect: the console's address, this customer's id
 * there, a one-time enrolment code, and the console's public key, which the
 * install pins (so it never has to trust what a network path hands it).
 */
export type ConnectionInfo = { url: string; customerId: string; code: string; consoleKey: string };

/** A console URL: https only (http only to localhost, for testing), no credentials, no query. */
export function consoleUrlOf(value: unknown): URL | null {
	if (typeof value !== "string" || value.length > 512) return null;
	let url: URL;
	try {
		url = new URL(value.trim());
	} catch {
		return null;
	}
	if (url.username || url.password || url.search || url.hash) return null;
	const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
	if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
	return url;
}

export function formatConnection(info: ConnectionInfo): string {
	return `${CONNECTION_PREFIX}.${Buffer.from(JSON.stringify({ v: 1, ...info }), "utf8").toString("base64url")}`;
}

export function parseConnection(value: unknown): ConnectionInfo | null {
	if (typeof value !== "string") return null;
	const text = value.trim();
	if (text.length > 4096 || !text.startsWith(`${CONNECTION_PREFIX}.`)) return null;
	const bytes = decodeSegment(text.slice(CONNECTION_PREFIX.length + 1));
	if (!bytes) return null;
	let raw: unknown;
	try {
		raw = JSON.parse(bytes.toString("utf8"));
	} catch {
		return null;
	}
	if (!isObject(raw) || raw.v !== 1) return null;
	const url = consoleUrlOf(raw.url);
	if (!url) return null;
	if (typeof raw.customerId !== "string" || !ID.test(raw.customerId)) return null;
	if (typeof raw.code !== "string" || !CODE.test(raw.code)) return null;
	if (!isKeyText(raw.consoleKey)) return null;
	return { url: url.toString().replace(/\/+$/, ""), customerId: raw.customerId, code: raw.code, consoleKey: raw.consoleKey };
}

/** The console's ingest address under its base URL. */
export const ingestUrl = (base: string) => `${base.replace(/\/+$/, "")}/api/ops/ingest`;
