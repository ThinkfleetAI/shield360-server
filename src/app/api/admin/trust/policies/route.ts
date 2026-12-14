import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { admitLicenseIssuer, ISSUER_NO_STORE } from "@/lib/licensing/issuer-access";
import { parsePolicyUpdate } from "@/lib/trust/catalog";
import { clearTrustCenterCache } from "@/lib/trust/public";
import { savePolicy } from "@/lib/trust/store";

export const dynamic = "force-dynamic";

// SHIELD: trust center — PUT /api/admin/trust/policies { slug, approved, access }:
// whether a policy is published, and whether anyone may read it ("public") or
// only on request ("request"). Approving a policy whose text still carries the
// draft banner is refused (409): the text served is the text approved.
// Cloud edition and platform administrators only.

async function handlePut(request: Request) {
	const m = getMessage();
	const [refused, user] = await admitLicenseIssuer();
	if (refused) return refused;
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.TRUST_ADMIN_INVALID }, { status: 400, headers: ISSUER_NO_STORE });
	}
	const update = parsePolicyUpdate(body);
	if (!update) return Response.json({ err: m.TRUST_ADMIN_INVALID }, { status: 400, headers: ISSUER_NO_STORE });
	let result;
	try {
		result = await savePolicy(update, user.id);
	} catch {
		return Response.json({ err: m.TRUST_ADMIN_SAVE_FAILED }, { status: 500, headers: ISSUER_NO_STORE });
	}
	if (result === "draft") return Response.json({ err: m.TRUST_ADMIN_POLICY_DRAFT }, { status: 409, headers: ISSUER_NO_STORE });
	clearTrustCenterCache();
	return Response.json({ data: { saved: true } }, { headers: ISSUER_NO_STORE });
}

export const PUT = withAudit(handlePut);
