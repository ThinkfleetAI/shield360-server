import prisma from "@/lib/prisma";
import { loadSigningKey } from "@/lib/licensing/issue";
import { buildRevocationPayload, signRevocationList, verifyRevocationList } from "@/lib/licensing/revocations";

// SHIELD: licensing — the hosted SaaS's signed revocation list: every licence
// id revoked in Settings → Super admin → Customer licences, signed with the
// licence signing key. Kept in license_revocation_lists and re-signed only
// when the set of revoked ids changes (on each revocation, and on a read that
// finds the stored list out of date, e.g. after the key was first configured).
// Served publicly at GET /api/licenses/revocations. Cloud edition only.

const SINGLETON = "singleton";

export type CurrentRevocationList = { token: string; sequence: number; issuedAt: string; count: number };

export type RevocationListOutcome = { ok: true; list: CurrentRevocationList } | { ok: false; reason: "signing_key" };

type Env = Record<string, string | undefined>;

const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

async function revokedIds(): Promise<string[]> {
	const rows = await prisma.issuedLicense.findMany({ where: { revokedAt: { not: null } }, select: { licenseId: true } });
	return Array.from(new Set(rows.map((row) => row.licenseId))).sort();
}

/**
 * The current signed list, re-signed first when the revoked ids differ from
 * the stored list's. When no signing key is fit to sign, the stored list is
 * returned as it is (still valid, just behind), or a reason when there is none.
 */
export async function currentRevocationList(options: { env?: Env; now?: Date } = {}): Promise<RevocationListOutcome> {
	const ids = await revokedIds();
	const stored = await prisma.licenseRevocationList.findUnique({ where: { id: SINGLETON } });
	const verified = stored ? verifyRevocationList(stored.token) : null;
	if (stored && verified?.ok && sameIds(verified.list.revoked, ids)) {
		return {
			ok: true,
			list: { token: stored.token, sequence: verified.list.sequence, issuedAt: verified.list.issuedAt, count: verified.list.revoked.length },
		};
	}

	const signing = loadSigningKey(options.env);
	if (!signing.ok) {
		if (stored && verified?.ok) {
			return {
				ok: true,
				list: { token: stored.token, sequence: verified.list.sequence, issuedAt: verified.list.issuedAt, count: verified.list.revoked.length },
			};
		}
		return { ok: false, reason: "signing_key" };
	}

	const previous = stored ? Number(stored.sequence) : 0;
	const payload = buildRevocationPayload(signing.kid, ids, options.now ?? new Date(), previous);
	const token = signRevocationList(payload, signing.key);
	const data = { token, sequence: BigInt(payload.sequence), revokedCount: payload.revoked.length, createdAt: new Date(payload.issuedAt) };
	if (!stored) {
		await prisma.licenseRevocationList.create({ data: { id: SINGLETON, ...data } }).catch(() => undefined);
	}
	// Only moves forward: a slower writer with an older sequence changes nothing.
	await prisma.licenseRevocationList.updateMany({ where: { id: SINGLETON, sequence: { lt: BigInt(payload.sequence) } }, data });
	const fresh = await prisma.licenseRevocationList.findUnique({ where: { id: SINGLETON } });
	const winner = fresh ? verifyRevocationList(fresh.token) : null;
	if (fresh && winner?.ok) {
		return {
			ok: true,
			list: { token: fresh.token, sequence: winner.list.sequence, issuedAt: winner.list.issuedAt, count: winner.list.revoked.length },
		};
	}
	return { ok: true, list: { token, sequence: payload.sequence, issuedAt: payload.issuedAt, count: payload.revoked.length } };
}
