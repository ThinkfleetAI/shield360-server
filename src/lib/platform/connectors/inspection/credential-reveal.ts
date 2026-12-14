import prisma from "@/lib/prisma";
import { MAX_CREDENTIAL_LENGTH, revealCapturedCredential } from "@/lib/platform/capture/credentials";
import { storesCredentials, type ContentCaptureSettings } from "@/lib/platform/capture/model";
import { CREDENTIAL_KINDS } from "@/lib/platform/capture/redact";
import { fingerprintValue, tokenFor } from "@/lib/platform/retention/sensitive";
import { findRevealable, hashOf, readSpanField, type RevealTarget } from "./reveal";
import { isCredentialEntity } from "./types";

// SHIELD: credential findings — the credential behind a Sensitive data finding.
//
// A credential is never revealed from the text it was found in. It is shown
// only from Shield360's credential store (CapturedCredential, encrypted),
// where the environment chose "Store credentials", through the same reveal
// as Edge captures (revealCapturedCredential). A finding is matched to a
// stored row by the environment, the kind and the keyed fingerprint:
//   - the text holds the credential's token, `[kind:fp_xxxxxxxx]` (a guard
//     replaced the value): the token names the kind and the fingerprint's
//     first eight hex characters, which must name exactly one row; or
//   - the text holds the value: it is fingerprinted with the environment's
//     key for each credential kind, as the guards do, and looked up. The value
//     is used only for that and never leaves this module.
// The span text is checked against the finding's hash first, so a span that
// changed matches nothing.

const DAY_MS = 86_400_000;
const TOKEN = /\[([a-z0-9][a-z0-9_]{0,40}):fp_([0-9a-f]{8})\]/g;

export type CredentialMatch = { ref: string; kind: string; token: string };

export type CredentialMatchOutcome =
	| { ok: true; match: CredentialMatch }
	| { ok: false; reason: "not_found" | "not_credential" | "not_kept" | "gone" | "not_captured" };

type Row = { id: string; kind: string; fingerprint: string };

const one = (rows: Row[]): CredentialMatch | null =>
	rows.length === 1 ? { ref: rows[0].id, kind: rows[0].kind, token: tokenFor(rows[0].kind, rows[0].fingerprint) } : null;

async function byToken(tenantId: string, value: string, since: Date): Promise<CredentialMatch | null | undefined> {
	const tokens = Array.from(value.matchAll(TOKEN)).map((m) => ({ kind: m[1], fp: m[2] }));
	if (!tokens.length) return undefined;
	const distinct = Array.from(new Map(tokens.map((t) => [`${t.kind}:${t.fp}`, t])).values());
	// One token, one credential: text naming several is not one finding's value.
	if (distinct.length !== 1) return null;
	const rows = await prisma.capturedCredential.findMany({
		where: { databaseConfigId: tenantId, kind: distinct[0].kind, fingerprint: { startsWith: distinct[0].fp }, lastSeenAt: { gte: since } },
		select: { id: true, kind: true, fingerprint: true },
		take: 2,
	});
	return one(rows);
}

async function byValue(tenantId: string, value: string, since: Date, key: string): Promise<CredentialMatch | null> {
	if (!key) return null;
	const kept = value.slice(0, MAX_CREDENTIAL_LENGTH);
	const pairs = CREDENTIAL_KINDS.map((kind) => ({ kind, fingerprint: fingerprintValue(key, kind, kept) })).filter((p) => p.fingerprint);
	if (!pairs.length) return null;
	const rows = await prisma.capturedCredential.findMany({
		where: { databaseConfigId: tenantId, lastSeenAt: { gte: since }, OR: pairs },
		select: { id: true, kind: true, fingerprint: true },
		take: 2,
	});
	return one(rows);
}

/**
 * The stored credential a finding names, in this environment, or why there is
 * none. `fingerprintKey` reads the environment's guard fingerprint key.
 */
export async function matchFindingCredential(
	tenantId: string,
	target: RevealTarget,
	settings: ContentCaptureSettings,
	fingerprintKey: (tenantId: string) => Promise<string>,
	now = new Date()
): Promise<CredentialMatchOutcome> {
	const finding = await findRevealable(tenantId, target);
	if (!finding) return { ok: false, reason: "not_found" };
	if (!isCredentialEntity(finding.entity)) return { ok: false, reason: "not_credential" };
	if (!storesCredentials(settings)) return { ok: false, reason: "not_kept" };
	if (finding.length <= 0 || finding.length > MAX_CREDENTIAL_LENGTH) return { ok: false, reason: "gone" };
	const text = await readSpanField(tenantId, target.subjectId, target.field);
	const value = text ? text.slice(target.start, target.start + finding.length) : "";
	if (!value || hashOf(finding.entity, value) !== target.matchHash) return { ok: false, reason: "gone" };

	const since = new Date(now.getTime() - settings.credentialDays * DAY_MS);
	const tokenMatch = await byToken(tenantId, value, since);
	const match = tokenMatch === undefined ? await byValue(tenantId, value, since, await fingerprintKey(tenantId).catch(() => "")) : tokenMatch;
	return match ? { ok: true, match } : { ok: false, reason: "not_captured" };
}

export type FindingCredentialReveal =
	| { ok: true; kind: string; token: string; value: string }
	| { ok: false; reason: "not_found" | "not_credential" | "not_kept" | "gone" | "not_captured" | "unreadable" };

/** The value of the stored credential a finding names, through the credential store's own reveal. */
export async function revealFindingCredential(
	tenantId: string,
	target: RevealTarget,
	settings: ContentCaptureSettings,
	fingerprintKey: (tenantId: string) => Promise<string>,
	now = new Date()
): Promise<FindingCredentialReveal> {
	const matched = await matchFindingCredential(tenantId, target, settings, fingerprintKey, now);
	if (!matched.ok) return matched;
	const outcome = await revealCapturedCredential(tenantId, matched.match.ref, settings, now);
	if (!outcome.ok) return { ok: false, reason: outcome.reason === "not_found" ? "not_captured" : outcome.reason };
	return outcome;
}
