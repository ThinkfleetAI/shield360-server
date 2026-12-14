import { PROVIDER_ROLE_KEY } from "@/lib/rbac/catalog";
import { MIDDLEWARE_REQUEST_METHOD_HEADER, MIDDLEWARE_REQUEST_PATH_HEADER } from "@/constants/shield360-context";
import { providerGrantEnded, providerMayRequest } from "@/lib/managed/policy";
import { consoleLog } from "@/utils/log";

// SHIELD: managed services — enforced on every request.
//
// Who is a provider's staff member right now: somebody whose current
// organisation membership has the role "provider" and names the grant that
// let them in. Everything here reads that membership and its grant; nothing
// reads what the caller sends. The path and method come from headers the
// middleware writes after removing any the client sent.
//
// lib/session.ts asks refuseProviderRequest, so every route that resolves the
// signed-in user is covered, including the ones that check no permission.

const db = async () => (await import("@/lib/prisma")).default;

export type ProviderMembership = {
	id: string;
	organisationId: string;
	userId: string;
	accessLastRecordedAt: Date | null;
	grant: { id: string; providerKey: string; expiresAt: Date; revokedAt: Date | null } | null;
};

// One lookup per request however many times the session is resolved.
const perRequest = new WeakMap<object, Map<string, Promise<ProviderMembership | null>>>();

async function requestHeaders(): Promise<Headers | null> {
	try {
		const { headers } = await import("next/headers");
		return (await headers()) as unknown as Headers;
	} catch {
		return null;
	}
}

async function lookup(userId: string): Promise<ProviderMembership | null> {
	const prisma = await db();
	const membership = await prisma.organisationUser.findFirst({
		where: { userId, isCurrent: true, role: PROVIDER_ROLE_KEY },
		select: {
			id: true,
			organisationId: true,
			userId: true,
			accessLastRecordedAt: true,
			providerGrant: { select: { id: true, organisationId: true, providerKey: true, expiresAt: true, revokedAt: true } },
		},
	});
	if (!membership) return null;
	const { providerGrant, ...rest } = membership;
	// A grant of another organisation is no grant at all.
	const grant = providerGrant && providerGrant.organisationId === membership.organisationId ? providerGrant : null;
	return {
		...rest,
		grant: grant ? { id: grant.id, providerKey: grant.providerKey, expiresAt: grant.expiresAt, revokedAt: grant.revokedAt } : null,
	};
}

/** The signed-in user's current membership when it is a provider's, else null. */
export async function currentProviderMembership(userId: string): Promise<ProviderMembership | null> {
	const headers = await requestHeaders();
	if (!headers || typeof headers !== "object") return lookup(userId);
	let byUser = perRequest.get(headers);
	if (!byUser) {
		byUser = new Map();
		perRequest.set(headers, byUser);
	}
	let pending = byUser.get(userId);
	if (!pending) {
		pending = lookup(userId);
		byUser.set(userId, pending);
		pending.catch(() => byUser!.delete(userId));
	}
	return pending;
}

export const providerMembershipEnded = (membership: ProviderMembership, now = new Date()) => providerGrantEnded(membership.grant, now);

const startOfUtcDay = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

/** Writes a provider's access to the organisation's audit log, at most once per UTC day. */
async function recordProviderAccess(membership: ProviderMembership, path: string, now = new Date()): Promise<void> {
	const today = startOfUtcDay(now);
	if (membership.accessLastRecordedAt && membership.accessLastRecordedAt >= today) return;
	try {
		const prisma = await db();
		const claimed = await prisma.organisationUser.updateMany({
			where: { id: membership.id, OR: [{ accessLastRecordedAt: null }, { accessLastRecordedAt: { lt: today } }] },
			data: { accessLastRecordedAt: now },
		});
		if (!claimed.count) return;
		membership.accessLastRecordedAt = now;
		const { writeAuditEvent } = await import("@/lib/audit/record");
		await writeAuditEvent(
			{
				category: "access",
				action: "managed.provider.access",
				outcome: "success",
				targetType: "provider_grant",
				targetId: membership.grant?.id,
				metadata: { path: path.slice(0, 128), expiresAt: membership.grant?.expiresAt.toISOString() },
			},
			{
				actorType: "user",
				actorId: membership.userId,
				organisationId: membership.organisationId,
				onBehalfOf: membership.grant ? `provider:${membership.grant.providerKey}` : undefined,
			}
		);
	} catch (err) {
		consoleLog(`Provider access not recorded: ${err instanceof Error ? err.message : String(err)}`);
	}
}

/**
 * Whether to treat this request's signed-in user as nobody: true for a
 * provider's staff member asking for an API route that changes something,
 * hands data out or reveals what screens hide, or for almost anything once
 * their grant has ended (policy.ts: providerMayRequest). Pages are shells
 * that load their data from those routes, so they are left alone. Without
 * the middleware's path header a provider is refused (fails closed); for
 * everybody else nothing changes. A database fault while looking up the
 * membership lets the request go on to its own checks, which read the same
 * database and resolve the same membership to no permissions.
 */
export async function refuseProviderRequest(userId: string, now = new Date()): Promise<boolean> {
	let membership: ProviderMembership | null;
	try {
		membership = await currentProviderMembership(userId);
	} catch {
		return false;
	}
	if (!membership) return false;
	const headers = await requestHeaders();
	const path = headers?.get?.(MIDDLEWARE_REQUEST_PATH_HEADER) || "";
	const method = headers?.get?.(MIDDLEWARE_REQUEST_METHOD_HEADER) || "";
	if (!path || !method) return true;
	if (!path.startsWith("/api/")) return false;
	const ended = providerMembershipEnded(membership, now);
	const { declaredRouteAccess } = await import("@/lib/managed/request");
	const declaredKey = await declaredRouteAccess();
	if (!providerMayRequest({ pathname: path, method, ended, declaredKey })) return true;
	if (!ended) await recordProviderAccess(membership, path, now);
	return false;
}

/** "provider:<key>" for the audit log when the signed-in user is working under a grant, else undefined. */
export async function providerActingFor(userId: string): Promise<string | undefined> {
	const membership = await currentProviderMembership(userId).catch(() => null);
	return membership?.grant ? `provider:${membership.grant.providerKey}` : undefined;
}

/** For db-config.ts: whether the signed-in user's session is a provider's, whose environments carry no connection details. */
export async function isProviderSession(userId: string): Promise<boolean> {
	return !!(await currentProviderMembership(userId).catch(() => null));
}
