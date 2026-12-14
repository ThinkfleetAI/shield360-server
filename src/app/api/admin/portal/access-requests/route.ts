import getMessage from "@/constants/messages";
import { admitLicenseIssuer } from "@/lib/licensing/issuer-access";
import { listAccessRequests } from "@/lib/portal/access-requests";
import { portalError, portalJson } from "@/lib/portal/http";

export const dynamic = "force-dynamic";

// SHIELD: customer portal, super admin side (Settings → Super admin → Portal
// customers → Access requests).
// GET /api/admin/portal/access-requests?status=pending|all
// Cloud edition, platform administrators only (admitLicenseIssuer): an
// organisation owner with "*" gets a 403.

export async function GET(request: Request) {
	const [refused] = await admitLicenseIssuer();
	if (refused) return refused;
	const m = getMessage();
	const status = new URL(request.url).searchParams.get("status") || "pending";
	if (status !== "pending" && status !== "all") return portalError(m.PORTAL_ADMIN_REQUEST_INVALID_FILTER, 400);
	try {
		return portalJson({ data: await listAccessRequests(status) });
	} catch {
		return portalError(m.PORTAL_LOAD_FAILED, 500);
	}
}
