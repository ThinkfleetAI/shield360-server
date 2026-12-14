import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { admitLicenseIssuer, ISSUER_NO_STORE } from "@/lib/licensing/issuer-access";
import { isAccessRequestId, parseAccessRequestReview } from "@/lib/trust/catalog";
import { reviewAccessRequest } from "@/lib/trust/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: trust center — PATCH /api/admin/trust/access-requests/<id> { status }:
// records the decision on a request to read request-only policies (approved,
// declined, or back to pending). The documents themselves are sent by hand.
// Cloud edition and platform administrators only.

async function handlePatch(request: Request, { params }: { params: { id: string } }) {
	const m = getMessage();
	const [refused, user] = await admitLicenseIssuer();
	if (refused) return refused;
	if (!isAccessRequestId(params.id)) return Response.json({ err: m.TRUST_ADMIN_INVALID }, { status: 400, headers: ISSUER_NO_STORE });
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.TRUST_ADMIN_INVALID }, { status: 400, headers: ISSUER_NO_STORE });
	}
	const status = parseAccessRequestReview(body);
	if (!status) return Response.json({ err: m.TRUST_ADMIN_INVALID }, { status: 400, headers: ISSUER_NO_STORE });
	try {
		const found = await reviewAccessRequest(params.id, status, user.id);
		if (!found) return Response.json({ err: m.TRUST_ADMIN_REQUEST_NOT_FOUND }, { status: 404, headers: ISSUER_NO_STORE });
	} catch {
		return Response.json({ err: m.TRUST_ADMIN_SAVE_FAILED }, { status: 500, headers: ISSUER_NO_STORE });
	}
	return Response.json({ data: { saved: true } }, { headers: ISSUER_NO_STORE });
}

export const PATCH = withResolvedParams(withAudit(handlePatch));
