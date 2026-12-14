import { getVerifiedApiKeyDatabaseConfigId } from "@/helpers/server/api-key-binding";
import getMessage from "@/constants/messages";
import { isDatabaseConfigReadOnly, isOrganisationReadOnly } from "@/lib/offboarding/lifecycle";

// A closing organisation is read-only.
//
// Changes made through the app's change routes are refused, except the ones
// somebody leaving still needs: exporting, cancelling the closure, answering
// a person's erasure request, releasing a legal hold (or the hold would keep
// the organisation forever), and switching to another organisation.
// Collectors and API keys are stopped where they authenticate (see
// collector/enrollment.ts and auth/verify-key).

const STILL_ALLOWED = [
	"/api/organisation/closure",
	"/api/organisation/export",
	"/api/organisation/current",
	"/api/visibility/person-data",
	"/api/compliance/legal-holds",
	"/api/user",
	"/api/auth",
];

export function allowedWhileClosing(pathname: string): boolean {
	return STILL_ALLOWED.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/** A 403 when the request would change a closing organisation, else null. Fails open on lookup errors. */
export async function refuseWhenReadOnly(request: Request): Promise<Response | null> {
	try {
		const pathname = new URL(request.url).pathname;
		if (allowedWhileClosing(pathname)) return null;
		// SHIELD: the verified key binding, never the header alone.
		const boundConfig = await getVerifiedApiKeyDatabaseConfigId(request);
		let closing = false;
		if (boundConfig) {
			closing = await isDatabaseConfigReadOnly(boundConfig);
		} else {
			const { getCurrentUser } = await import("@/lib/session");
			const user = await getCurrentUser().catch(() => null);
			if (!user?.id) return null;
			const prisma = (await import("@/lib/prisma")).default;
			const membership = await prisma.organisationUser.findFirst({
				where: { userId: user.id, isCurrent: true },
				select: { organisationId: true },
			});
			closing = await isOrganisationReadOnly(membership?.organisationId);
		}
		return closing ? Response.json({ err: getMessage().OFFBOARDING_READ_ONLY }, { status: 403 }) : null;
	} catch {
		return null;
	}
}
