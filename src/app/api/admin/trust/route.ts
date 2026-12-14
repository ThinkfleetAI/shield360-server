import getMessage from "@/constants/messages";
import { admitLicenseIssuer, ISSUER_NO_STORE } from "@/lib/licensing/issuer-access";
import { trustBotCheck, trustOrgId } from "@/lib/trust/config";
import { configuredTrustHost } from "@/lib/trust/host";
import { NO_CONTROLS, readTrustControls } from "@/lib/trust/controls";
import { listAccessRequests, readCompliance, readPolicies } from "@/lib/trust/store";

export const dynamic = "force-dynamic";

// SHIELD: trust center — GET /api/admin/trust (Settings → Super admin → Trust
// center): the compliance statuses, the policies and their publication, the
// latest access requests, and whether the page is set up (trust organization,
// live controls, Bot Check, host). Never a secret: the Bot Check entry is a
// yes or no. Cloud edition and platform administrators only.

export async function GET() {
	const [refused] = await admitLicenseIssuer();
	if (refused) return refused;
	try {
		const [compliance, policies, requests, controls] = await Promise.all([
			readCompliance(),
			readPolicies(),
			listAccessRequests(),
			readTrustControls().catch(() => NO_CONTROLS),
		]);
		return Response.json(
			{
				data: {
					compliance,
					policies,
					requests,
					setup: {
						trustOrganization: trustOrgId() !== null,
						controls: controls.available,
						controlsAsOf: controls.asOf,
						controlCount: controls.controls.length,
						botCheck: trustBotCheck() !== null,
						host: configuredTrustHost(),
					},
				},
			},
			{ headers: ISSUER_NO_STORE }
		);
	} catch {
		return Response.json({ err: getMessage().TRUST_ADMIN_LOAD_FAILED }, { status: 500, headers: ISSUER_NO_STORE });
	}
}
