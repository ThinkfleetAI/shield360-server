import getMessage from "@/constants/messages";
import { withAccessLog } from "@/lib/audit/route";
import { getIssuedLicense, ISSUED_LICENSE_ID } from "@/lib/licensing/issued";
import { admitLicenseIssuer, ISSUER_NO_STORE } from "@/lib/licensing/issuer-access";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: licensing — GET /api/admin/licenses/[id]: one issued licence with
// its licence string, to download again. Cloud edition, platform
// administrators only; every read is recorded in the audit log (without the
// licence string).

type Context = { params: { id: string } | Promise<{ id: string }> };

async function handleGet(_request: Request, context: Context) {
	const m = getMessage();
	const [refused] = await admitLicenseIssuer();
	if (refused) return refused;
	const { id } = await context.params;
	if (typeof id !== "string" || !ISSUED_LICENSE_ID.test(id)) {
		return Response.json({ err: m.LICENSE_ISSUER_INVALID_ID }, { status: 400, headers: ISSUER_NO_STORE });
	}
	try {
		const license = await getIssuedLicense(id);
		if (!license) return Response.json({ err: m.LICENSE_ISSUER_NOT_FOUND }, { status: 404, headers: ISSUER_NO_STORE });
		return Response.json({ data: license }, { headers: ISSUER_NO_STORE });
	} catch {
		return Response.json({ err: m.LICENSE_ISSUER_LOAD_FAILED }, { status: 500, headers: ISSUER_NO_STORE });
	}
}

export const GET = withResolvedParams(withAccessLog("license.read", handleGet, (_body, context: Context) => {
	const params = (context?.params || {}) as { id?: string };
	return { targetType: "issued_license", targetId: typeof params.id === "string" ? params.id : undefined };
}));
