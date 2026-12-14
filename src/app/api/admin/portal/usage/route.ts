import getMessage from "@/constants/messages";
import { admitLicenseIssuer } from "@/lib/licensing/issuer-access";
import { portalError, portalJson } from "@/lib/portal/http";
import { usageOverview } from "@/lib/portal/usage";

export const dynamic = "force-dynamic";

// SHIELD: usage reporting, super admin side — GET /api/admin/portal/usage:
// every customer's registered installs with what their licence covers against
// what they reported, the last report, a true-up flag (a month this quarter
// or last past licensed + 10%) and a stale flag (no report for 35 days).
// Cloud edition, platform administrators only.

export async function GET() {
	const [refused] = await admitLicenseIssuer();
	if (refused) return refused;
	try {
		return portalJson({ data: await usageOverview() });
	} catch {
		return portalError(getMessage().PORTAL_LOAD_FAILED, 500);
	}
}
