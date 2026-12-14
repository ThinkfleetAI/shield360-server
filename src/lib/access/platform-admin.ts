import { isCloudEdition } from "@/lib/edition";
import { getCurrentUser } from "@/lib/session";
import getMessage from "@/constants/messages";

// Who may change the platform's own data store.
//
// In the cloud edition the ClickHouse behind a project is Shield360's: the
// platform provisions it, backs it up and points telemetry at it. A customer
// editing its host or deleting it is not configuration, it is an outage. So
// in that edition the data-store routes refuse everyone but a platform
// administrator. An installed deployment owns its ClickHouse and keeps the
// controls.
//
// SHIELD: security — a platform administrator is named by immutable user id
// in SHIELD360_PLATFORM_ADMIN_USER_IDS. An email is not an identity: SCIM,
// SAML and federated sign-in can all put an address on an account, so naming
// administrators by email lets whoever controls that address's account
// become one. While only the deprecated SHIELD360_PLATFORM_ADMINS (emails) is
// set it still counts, but only for an account whose email a sign-in
// provider has verified (users.email_verified) and that no SCIM provider
// points at. Once user ids are set, emails grant nothing; the address list
// then only says which staff are emailed about support tickets.
//
// This is the server's rule. The connectors page hides the rows too, but
// that is presentation; a request that arrives anyway is refused here.

type Env = Record<string, string | undefined>;

export type PlatformAdminCandidate = { id: string; email?: string | null } | null | undefined;

function list(raw: string | undefined, normalise: (value: string) => string): Set<string> {
	return new Set(
		(raw || "")
			.split(",")
			.map((value) => normalise(value.trim()))
			.filter(Boolean)
	);
}

/** True when this deployment runs the data store on the customer's behalf. */
export function managedDataStore(): boolean {
	return isCloudEdition();
}

/** The administrators' user ids, from SHIELD360_PLATFORM_ADMIN_USER_IDS (comma-separated). */
export function platformAdminUserIds(env: Env = process.env): Set<string> {
	return list(env.SHIELD360_PLATFORM_ADMIN_USER_IDS, (id) => id);
}

/**
 * The staff addresses in SHIELD360_PLATFORM_ADMINS (comma-separated emails):
 * who is emailed about support tickets and access requests. Not, by itself,
 * who is an administrator; see isPlatformAdminUser.
 */
export function platformAdmins(env: Env = process.env): Set<string> {
	return list(env.SHIELD360_PLATFORM_ADMINS, (email) => email.toLowerCase());
}

/** Whether any platform administrator is configured at all. */
export function platformAdminsConfigured(env: Env = process.env): boolean {
	return platformAdminUserIds(env).size > 0 || platformAdmins(env).size > 0;
}

let warnedEmailFallback = false;

/** Whether an account named only by email may stand in for a platform administrator. */
async function trustedForEmailFallback(userId: string): Promise<boolean> {
	const { default: prisma } = await import("@/lib/prisma");
	const user = await prisma.user.findUnique({
		where: { id: userId },
		select: { emailVerified: true, _count: { select: { scimUsers: true } } },
	});
	return Boolean(user?.emailVerified) && user!._count.scimUsers === 0;
}

/** Whether this user is a platform administrator. */
export async function isPlatformAdminUser(user: PlatformAdminCandidate, env: Env = process.env): Promise<boolean> {
	if (!user?.id) return false;
	const ids = platformAdminUserIds(env);
	if (ids.size > 0) return ids.has(user.id);

	const email = user.email?.trim().toLowerCase();
	if (!email || !platformAdmins(env).has(email)) return false;
	if (!warnedEmailFallback) {
		warnedEmailFallback = true;
		console.warn(
			"SHIELD360_PLATFORM_ADMINS (emails) is deprecated for granting platform administrator access. Set SHIELD360_PLATFORM_ADMIN_USER_IDS to the administrators' user ids."
		);
	}
	return trustedForEmailFallback(user.id).catch(() => false);
}

/**
 * The refusal a data-store change gets in the cloud, or null when it may go
 * ahead. Null everywhere outside the cloud, and for a platform administrator.
 */
export async function refuseManagedDataStoreChange(): Promise<Response | null> {
	if (!managedDataStore()) return null;
	const user = await getCurrentUser().catch(() => null);
	if (await isPlatformAdminUser(user)) return null;
	return Response.json({ err: getMessage().DATA_STORE_MANAGED_REFUSED }, { status: 403 });
}

/** Whether the caller may see the data store's controls at all. */
export async function canManageDataStore(): Promise<boolean> {
	if (!managedDataStore()) return true;
	const user = await getCurrentUser().catch(() => null);
	return isPlatformAdminUser(user);
}
