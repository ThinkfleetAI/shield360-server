import { AUDITOR_ROLE_KEY } from "@/lib/rbac/catalog";
import { MIDDLEWARE_REQUEST_METHOD_HEADER, MIDDLEWARE_REQUEST_PATH_HEADER } from "@/constants/shield360-context";
import { auditorAccessEnded, auditorMayRequest, auditorMayRequestAfterEnd } from "@/lib/auditor/policy";
import { consoleLog } from "@/utils/log";

// SHIELD: auditor access — enforced on every request.
//
// Who is an Auditor right now: somebody whose current organisation membership
// has the role "auditor". Their membership names one environment and an
// expiry. Everything here reads that membership; nothing reads the request
// body or anything else the caller sends. The path and method come from
// headers the middleware writes after removing any the client sent.
//
// Not imported by getCurrentUser's callers directly: lib/session.ts asks
// refuseAuditorRequest, so every route that resolves the signed-in user is
// covered, including the ones that check no permission.

const db = async () => (await import("@/lib/prisma")).default;

export type AuditorMembership = {
	id: string;
	organisationId: string;
	userId: string;
	accessExpiresAt: Date | null;
	scopeDatabaseConfigId: string | null;
	accessExpiryRecordedAt: Date | null;
	accessLastRecordedAt: Date | null;
	/** The project of the environment, when that environment is still in the organisation. */
	scopeProjectId: string | null;
};

// One lookup per request however many times the session is resolved. Keyed
// on the request's header object, which Next.js keeps for the request.
const perRequest = new WeakMap<object, Map<string, Promise<AuditorMembership | null>>>();

async function requestHeaders(): Promise<Headers | null> {
	try {
		const { headers } = await import("next/headers");
		return (await headers()) as unknown as Headers;
	} catch {
		// Outside a request: scripts, jobs and unit tests.
		return null;
	}
}

async function lookup(userId: string): Promise<AuditorMembership | null> {
	const prisma = await db();
	const membership = await prisma.organisationUser.findFirst({
		where: { userId, isCurrent: true, role: AUDITOR_ROLE_KEY },
		select: {
			id: true,
			organisationId: true,
			userId: true,
			accessExpiresAt: true,
			scopeDatabaseConfigId: true,
			accessExpiryRecordedAt: true,
			accessLastRecordedAt: true,
		},
	});
	if (!membership) return null;
	let scopeProjectId: string | null = null;
	if (membership.scopeDatabaseConfigId) {
		const config = await prisma.databaseConfig.findUnique({
			where: { id: membership.scopeDatabaseConfigId },
			select: { projectId: true, project: { select: { organisationId: true } } },
		});
		// An environment that has gone, or moved out of the organisation, is no scope at all.
		if (config?.projectId && config.project?.organisationId === membership.organisationId) scopeProjectId = config.projectId;
	}
	return {
		...membership,
		scopeDatabaseConfigId: scopeProjectId ? membership.scopeDatabaseConfigId : null,
		scopeProjectId,
	};
}

/** The signed-in user's current membership when it is an Auditor's, else null. */
export async function currentAuditorMembership(userId: string): Promise<AuditorMembership | null> {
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

const startOfUtcDay = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

async function writeAuditorEvent(membership: AuditorMembership, action: string, outcome: "success" | "denied", metadata: Record<string, unknown>) {
	const { writeAuditEvent } = await import("@/lib/audit/record");
	await writeAuditEvent(
		{ category: "access", action, outcome, targetType: "auditor_access", targetId: membership.id, metadata },
		{
			actorType: "user",
			actorId: membership.userId,
			organisationId: membership.organisationId,
			databaseConfigId: membership.scopeDatabaseConfigId ?? undefined,
		}
	);
}

/** Writes the end of an Auditor's access to the audit log, once. */
export async function recordAuditorExpiry(membership: AuditorMembership, now = new Date()): Promise<void> {
	if (membership.accessExpiryRecordedAt) return;
	try {
		const prisma = await db();
		// Only the request that sets the column writes the record.
		const claimed = await prisma.organisationUser.updateMany({
			where: { id: membership.id, accessExpiryRecordedAt: null },
			data: { accessExpiryRecordedAt: now },
		});
		if (!claimed.count) return;
		membership.accessExpiryRecordedAt = now;
		await writeAuditorEvent(membership, "auditor.access.expired", "denied", {
			tenantId: membership.scopeDatabaseConfigId ?? undefined,
			expiresAt: membership.accessExpiresAt?.toISOString(),
		});
	} catch (err) {
		consoleLog(`Auditor expiry not recorded: ${err instanceof Error ? err.message : String(err)}`);
	}
}

/** Writes an Auditor's access to the audit log, at most once per UTC day. */
async function recordAuditorAccess(membership: AuditorMembership, path: string, now = new Date()): Promise<void> {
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
		await writeAuditorEvent(membership, "auditor.access", "success", {
			tenantId: membership.scopeDatabaseConfigId ?? undefined,
			path: path.slice(0, 128),
			expiresAt: membership.accessExpiresAt?.toISOString(),
		});
	} catch (err) {
		consoleLog(`Auditor access not recorded: ${err instanceof Error ? err.message : String(err)}`);
	}
}

/**
 * Whether to treat this request's signed-in user as nobody: true for an
 * Auditor asking for an API route outside what they may read, or for anything
 * but signing out and switching organisation once their access has ended.
 * Pages are shells that load their data from those routes, so they are left
 * alone. Without the middleware's path header an Auditor is refused (fails
 * closed); for everybody else nothing changes. A database fault while looking
 * up the membership lets the request go on to its own checks, which read the
 * same database.
 */
export async function refuseAuditorRequest(userId: string, now = new Date()): Promise<boolean> {
	let membership: AuditorMembership | null;
	try {
		membership = await currentAuditorMembership(userId);
	} catch {
		return false;
	}
	const headers = await requestHeaders();
	const path = headers?.get?.(MIDDLEWARE_REQUEST_PATH_HEADER) || "";
	const method = headers?.get?.(MIDDLEWARE_REQUEST_METHOD_HEADER) || "";
	if (!membership) return refuseNamedOrganisation(userId, path, method);
	const ended = auditorAccessEnded(membership, now);
	if (ended) await recordAuditorExpiry(membership, now);
	if (!path || !method) return true;
	if (!path.startsWith("/api/")) return false;
	if (ended) return !auditorMayRequestAfterEnd(path, method);
	if (!auditorMayRequest(path, method)) return true;
	await recordAuditorAccess(membership, path, now);
	return false;
}

/**
 * An Auditor's environment as the screens list it: what it is called and
 * which project it is in, never where or how it connects, and nothing they
 * may change.
 */
type ConnectionField = "host" | "port" | "username" | "password" | "database" | "query";
export function auditorConfigView<T extends Record<string, unknown>>(
	config: T
): Omit<T, ConnectionField> & {
	host: string;
	port: string;
	username: string;
	password: null;
	database: string;
	query: null;
	permissions: { canEdit: boolean; canDelete: boolean; canShare: boolean };
	isCurrent: boolean;
} {
	return {
		...config,
		host: "",
		port: "",
		username: "",
		password: null,
		database: "",
		query: null,
		permissions: { canEdit: false, canDelete: false, canShare: false },
		isCurrent: true,
	};
}

const NAMED_ORGANISATION =/^\/api\/organisation\/([A-Za-z0-9_-]{1,64})(?:\/|$)/;

/**
 * Somebody working in another organisation who is an Auditor of the one a
 * route names in its path (/api/organisation/<id>/…): those routes check
 * membership, not the current organisation, so they get the Auditor rules for
 * that organisation too — its project list at most, never its members.
 */
async function refuseNamedOrganisation(userId: string, path: string, method: string): Promise<boolean> {
	const named = NAMED_ORGANISATION.exec(path)?.[1];
	if (!named || named === "current" || named === "invitation" || named === "members" || named === "roles") return false;
	try {
		const prisma = await db();
		const auditor = await prisma.organisationUser.findUnique({
			where: { organisationId_userId: { organisationId: named, userId } },
			select: { role: true, accessExpiresAt: true, scopeDatabaseConfigId: true },
		});
		if (auditor?.role !== AUDITOR_ROLE_KEY) return false;
		// Once their access there has ended, nothing of that organisation is theirs.
		if (auditorAccessEnded(auditor)) return true;
	} catch {
		return false;
	}
	return !(/^\/api\/organisation\/[A-Za-z0-9_-]{1,64}\/projects$/.test(path) && ["GET", "HEAD"].includes(method.toUpperCase()));
}

/**
 * SHIELD: the environment an Auditor's session reads, for db-config.ts. Null
 * for anybody who is not an Auditor; `config: null` for an Auditor whose
 * access has ended or whose environment has gone.
 */
export async function auditorDatabaseConfig(userId: string, now = new Date()) {
	const membership = await currentAuditorMembership(userId);
	if (!membership) return null;
	if (auditorAccessEnded(membership, now) || !membership.scopeDatabaseConfigId) return { config: null };
	const prisma = await db();
	const config = await prisma.databaseConfig.findUnique({ where: { id: membership.scopeDatabaseConfigId } });
	return { config: config ?? null };
}
