import prisma from "@/lib/prisma";
import { encryptValue, decryptValue, isEncrypted } from "@/utils/crypto";
import { type ContentCaptureSettings, storesCredentials } from "@/lib/platform/capture/model";
import type { CredentialHit, CredentialSink } from "@/lib/platform/capture/redact";
import { fingerprintValue, maskValue, tokenFor } from "@/lib/platform/retention/sensitive";

// SHIELD: content capture — Shield360's credential store.
//
// A credential found in captured contents is kept here only where the
// organization chose "Store credentials", and only here: the contents keep
// `[kind:fp_xxxxxxxx]` and a reference to the row. Each value is encrypted
// with the platform's secret encryption (utils/crypto, enc:v1, as
// ExternalSecretStore credentials are) and the row is keyed by the
// environment, the kind and the keyed fingerprint every guard makes
// (retention/sensitive.ts fingerprintValue), so one token is one row however
// many requests carried it. Fingerprints are keyed per environment: the same
// secret seen in two environments is two unrelated rows, and a reference is
// only ever resolved inside the environment it was made in.
//
// The value is never logged, never in an error, never in an audit record,
// and leaves this module only through revealCapturedCredential.

/** Longest credential kept; anything longer is cut (a private key fits). */
export const MAX_CREDENTIAL_LENGTH = 8192;

/**
 * Prepended before encryption, so a captured value that happens to look like
 * ciphertext (`enc:v1:…`) is still encrypted rather than passed through.
 */
const PLAIN_PREFIX = "c1:";

export type CredentialRef = { token: string; ref: string; kind: string };

/** How long a seen credential's row is not touched again (its last-seen time is a day-granular period). */
const REFRESH_MS = 10 * 60_000;
const seen = new Map<string, { id: string; at: number }>();

/** For tests. */
export function resetCredentialCache() {
	seen.clear();
}

type Pending = { kind: string; fingerprint: string; value: string; source: string; token: string };

/**
 * Collects the credentials of one ingest batch for one tenant. `sink` is
 * handed to redaction; `flush` writes the store rows (one per distinct
 * credential) and returns the references for each token.
 *
 * mode "store": the credential goes to the store and its token stays.
 * mode "scrub": nothing is stored; the token is what every other store keeps
 * (`[kind:fp_…]` when sensitive values are stored, `[kind]` otherwise).
 */
export class CredentialCollector {
	private pending = new Map<string, Pending>();
	readonly sink: CredentialSink;

	constructor(
		private readonly tenantId: string,
		private readonly mode: "store" | "scrub",
		/** The tenant's fingerprint key: required to store; for scrubbing, only when sensitive values are kept. */
		private readonly key: string
	) {
		this.sink = (hit: CredentialHit) => this.take(hit);
	}

	private take(hit: CredentialHit): string {
		const value = String(hit.value ?? "").slice(0, MAX_CREDENTIAL_LENGTH);
		if (this.mode === "scrub" || !this.key) return maskValue(hit.kind, value, { key: this.key || null });
		const fingerprint = fingerprintValue(this.key, hit.kind, value);
		const token = tokenFor(hit.kind, fingerprint);
		const id = `${hit.kind}:${fingerprint}`;
		if (!this.pending.has(id)) this.pending.set(id, { kind: hit.kind, fingerprint, value, source: hit.source.slice(0, 80), token });
		return token;
	}

	/** Did the batch find any credential to store? */
	get size() {
		return this.pending.size;
	}

	/** Writes the rows and returns token → reference. Values are encrypted before they leave this process. */
	async flush(now = new Date()): Promise<Map<string, CredentialRef>> {
		const refs = new Map<string, CredentialRef>();
		for (const p of Array.from(this.pending.values())) {
			const cacheKey = `${this.tenantId}:${p.kind}:${p.fingerprint}`;
			const hit = seen.get(cacheKey);
			let id = hit && now.getTime() - hit.at < REFRESH_MS ? hit.id : "";
			if (!id) {
				const row = await prisma.capturedCredential.upsert({
					where: { databaseConfigId_kind_fingerprint: { databaseConfigId: this.tenantId, kind: p.kind, fingerprint: p.fingerprint } },
					create: { databaseConfigId: this.tenantId, kind: p.kind, fingerprint: p.fingerprint, value: encryptValue(PLAIN_PREFIX + p.value), source: p.source, firstSeenAt: now, lastSeenAt: now },
					update: { lastSeenAt: now, source: p.source, seenCount: { increment: 1 } },
					select: { id: true },
				});
				id = row.id;
				if (seen.size > 20_000) seen.clear();
				seen.set(cacheKey, { id, at: now.getTime() });
			}
			refs.set(p.token, { token: p.token, ref: id, kind: p.kind });
		}
		this.pending.clear();
		return refs;
	}
}

const REF = /^[a-z0-9]{8,64}$/i;
export const isCredentialRef = (v: unknown): v is string => typeof v === "string" && REF.test(v);

export type RevealOutcome =
	| { ok: true; kind: string; token: string; value: string }
	| { ok: false; reason: "not_found" | "not_kept" | "unreadable" };

const DAY_MS = 86_400_000;

/**
 * The value behind one reference, in the environment it was made in, while
 * the environment still keeps credentials and the row is within its period.
 * A reference from another environment never resolves (it is looked up with
 * the environment), and neither does an expired one.
 */
export async function revealCapturedCredential(tenantId: string, ref: string, settings: ContentCaptureSettings, now = new Date()): Promise<RevealOutcome> {
	if (!storesCredentials(settings)) return { ok: false, reason: "not_kept" };
	if (!isCredentialRef(ref)) return { ok: false, reason: "not_found" };
	const row = await prisma.capturedCredential.findFirst({
		where: { id: ref, databaseConfigId: tenantId, lastSeenAt: { gte: new Date(now.getTime() - settings.credentialDays * DAY_MS) } },
		select: { kind: true, fingerprint: true, value: true },
	});
	if (!row) return { ok: false, reason: "not_found" };
	const plain = decryptValue(row.value, { logErrors: false });
	if (!plain || isEncrypted(plain) || !plain.startsWith(PLAIN_PREFIX)) return { ok: false, reason: "unreadable" };
	return { ok: true, kind: row.kind, token: tokenFor(row.kind, row.fingerprint), value: plain.slice(PLAIN_PREFIX.length) };
}

/** Deletes every stored credential of these environments (the switch was turned off). */
export async function deleteCapturedCredentials(databaseConfigIds: string[]): Promise<number> {
	if (!databaseConfigIds.length) return 0;
	const { count } = await prisma.capturedCredential.deleteMany({ where: { databaseConfigId: { in: databaseConfigIds } } });
	return count;
}

export type CredentialPurge = { environments: number; deleted: number };

/**
 * The credential store's retention: per environment holding rows, every row
 * when the environment no longer keeps credentials, else the rows not seen
 * within its period. `policyOf` reads the setting fresh (not from the ingest
 * cache), so a switch turned off is honored on the next run even on a pod
 * that did not make the change.
 */
export async function purgeCapturedCredentials(
	policyOf: (tenantId: string) => Promise<{ settings: ContentCaptureSettings }>,
	now = new Date()
): Promise<CredentialPurge> {
	const groups = await prisma.capturedCredential.groupBy({ by: ["databaseConfigId"], _count: { _all: true } });
	let deleted = 0;
	for (const g of groups) {
		const tenantId = g.databaseConfigId;
		let settings: ContentCaptureSettings | null = null;
		try {
			settings = (await policyOf(tenantId)).settings;
		} catch {
			// Unreadable: leave it for the next run rather than guess.
			continue;
		}
		const where = storesCredentials(settings)
			? { databaseConfigId: tenantId, lastSeenAt: { lt: new Date(now.getTime() - settings.credentialDays * DAY_MS) } }
			: { databaseConfigId: tenantId };
		const { count } = await prisma.capturedCredential.deleteMany({ where });
		deleted += count;
	}
	if (deleted) seen.clear();
	return { environments: groups.length, deleted };
}
