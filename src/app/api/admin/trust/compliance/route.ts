import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { admitLicenseIssuer, ISSUER_NO_STORE } from "@/lib/licensing/issuer-access";
import { parseComplianceUpdate } from "@/lib/trust/catalog";
import { clearTrustCenterCache } from "@/lib/trust/public";
import { saveCompliance } from "@/lib/trust/store";

export const dynamic = "force-dynamic";

// SHIELD: trust center — PUT /api/admin/trust/compliance { key, status, note }:
// one compliance item's public status. "achieved" needs a note naming the
// report or certificate. Cloud edition and platform administrators only.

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
	const parsed = parseComplianceUpdate(body);
	if (!parsed.ok) {
		return Response.json({ err: parsed.reason === "note-required" ? m.TRUST_ADMIN_NOTE_REQUIRED : m.TRUST_ADMIN_INVALID }, { status: 400, headers: ISSUER_NO_STORE });
	}
	try {
		await saveCompliance(parsed.value, user.id);
	} catch {
		return Response.json({ err: m.TRUST_ADMIN_SAVE_FAILED }, { status: 500, headers: ISSUER_NO_STORE });
	}
	clearTrustCenterCache();
	return Response.json({ data: { saved: true } }, { headers: ISSUER_NO_STORE });
}

export const PUT = withAudit(handlePut);
