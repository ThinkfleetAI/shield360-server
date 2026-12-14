import getMessage from "@/constants/messages";
import { listRevokedLicenseIds } from "@/lib/licensing/issued";
import { admitLicenseIssuer, ISSUER_NO_STORE } from "@/lib/licensing/issuer-access";
import { currentRevocationList } from "@/lib/licensing/revocation-list";

export const dynamic = "force-dynamic";

// SHIELD: licensing — GET /api/admin/licenses/revoked: the licence ids revoked
// in the issuer and the signed revocation list deployments use (also public at
// /api/licenses/revocations), for the issuer page to show and download. The
// ids can still go into REVOKED_LICENSE_IDS (lib/licensing/keys.ts) to build
// them into a release. Cloud edition, platform administrators only.

export async function GET() {
	const [refused] = await admitLicenseIssuer();
	if (refused) return refused;
	try {
		const revoked = await listRevokedLicenseIds();
		const signed = await currentRevocationList().catch(() => null);
		return Response.json(
			{
				data: {
					revoked,
					licenseIds: revoked.map((entry) => entry.licenseId),
					signedList: signed?.ok ? signed.list : null,
					publicPath: "/api/licenses/revocations",
				},
			},
			{ headers: ISSUER_NO_STORE }
		);
	} catch {
		return Response.json({ err: getMessage().LICENSE_ISSUER_LOAD_FAILED }, { status: 500, headers: ISSUER_NO_STORE });
	}
}
