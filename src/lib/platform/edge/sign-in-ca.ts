// SHIELD: L4 sign-in — what the console tells Edge about the CA that issues
// per-person client certificates (cli/internal/edge/l4/issuer.go): a
// rotation request (an id Edge applies once: a new CA, and every certificate
// issued so far refused) and revoked serials. Sent as the policy's own
// edgeSignInCa key, so an Edge that predates it ignores it. The CA key itself
// never leaves the Edge instance. Pure: client-safe.

/** A certificate's serial as Edge reports it (hex, up to 160 bits). */
export const isSerial = (v: unknown): v is string => typeof v === "string" && /^[0-9a-fA-F]{1,40}$/.test(v);

/** A certificate lives at most Edge's longest grant (12 h): a revocation older than this has nothing left to refuse. */
export const SIGN_IN_REVOKE_KEEP_MS = (12 * 60 + 5) * 60_000;
export const MAX_SIGN_IN_REVOKED = 1000;

export type RevokedSerial = { serial: string; at: string };

/** Stored revocations still worth sending, newest last, at most MAX_SIGN_IN_REVOKED. */
export function liveRevocations(raw: unknown, now: Date): RevokedSerial[] {
	if (!Array.isArray(raw)) return [];
	const out: RevokedSerial[] = [];
	for (const r of raw) {
		if (!r || typeof r !== "object") continue;
		const { serial, at } = r as { serial?: unknown; at?: unknown };
		if (!isSerial(serial) || typeof at !== "string") continue;
		const t = Date.parse(at);
		if (!Number.isFinite(t) || now.getTime() - t > SIGN_IN_REVOKE_KEEP_MS) continue;
		out.push({ serial: serial.toLowerCase(), at });
	}
	return out.slice(-MAX_SIGN_IN_REVOKED);
}

/** The edgeSignInCa section, or undefined when there is nothing to say. */
export function edgeSignInCaPolicy(rotate: string | null, revoked: RevokedSerial[]): { rotate?: string; revoked?: string[] } | undefined {
	const serials = Array.from(new Set(revoked.map((r) => r.serial)));
	if (!rotate && !serials.length) return undefined;
	return { ...(rotate ? { rotate } : {}), ...(serials.length ? { revoked: serials } : {}) };
}
