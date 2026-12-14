import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { refuseUnlessLicenseAdmin } from "@/lib/licensing/admin-access";
import { MAX_REVOCATION_LIST_LENGTH, verifyRevocationList } from "@/lib/licensing/revocations";
import { clearLicenseStatusCache, getLicenseStatus, licenseRequired } from "@/lib/licensing/status";
import { invalidateEntitlements } from "@/lib/modules/entitlements";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

// SHIELD: licensing — PUT /api/license/revocations { list: "S360R1.…" }.
//
// Adds a signed licence revocation list (Settings → Licence → Revocation
// list) on a self-hosted install, for installs that never fetch it
// themselves. Same people as changing the licence (lib/licensing/admin-access).
// The list must verify against this release's keys and be newer (a higher
// sequence) than the list in force; older lists are refused so a revoked
// licence cannot be brought back by replaying one. GET /api/license reports
// the list in force.
//
// Not wrapped in withAudit: a revocation list only refuses more licences, so
// it must work while the deployment is read-only. It records its own event.

async function handlePut(request: Request) {
	const m = getMessage();
	if (!licenseRequired()) return Response.json({ err: m.LICENSE_NOT_REQUIRED_REFUSED }, { status: 409 });
	const refused = await refuseUnlessLicenseAdmin(request);
	if (refused) {
		await recordAuditEvent({
			action: "license.revocations.update",
			targetType: "license",
			metadata: { outcome: "denied", status: refused.status },
		}).catch(() => undefined);
		return refused;
	}

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.LICENSE_REVOCATIONS_INVALID_JSON }, { status: 400 });
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ err: m.LICENSE_REVOCATIONS_INVALID_JSON }, { status: 400 });
	}
	const token = (body as { list?: unknown }).list;
	if (typeof token !== "string" || !token.trim()) return Response.json({ err: m.LICENSE_REVOCATIONS_MISSING }, { status: 400 });
	if (token.length > MAX_REVOCATION_LIST_LENGTH) {
		return Response.json({ err: m.LICENSE_REVOCATIONS_REJECTED("malformed"), reason: "malformed" }, { status: 400 });
	}

	const verification = verifyRevocationList(token);
	if (!verification.ok) {
		await recordAuditEvent({
			action: "license.revocations.update",
			targetType: "license",
			metadata: { outcome: "error", reason: verification.reason },
		}).catch(() => undefined);
		return Response.json({ err: m.LICENSE_REVOCATIONS_REJECTED(verification.reason), reason: verification.reason }, { status: 400 });
	}
	const { list } = verification;

	const { loadRevocations } = await import("@/lib/licensing/revocation-sources");
	const current = await loadRevocations().catch(() => null);
	const inForce = current?.status.list?.sequence ?? 0;
	if (list.sequence <= inForce) return Response.json({ err: m.LICENSE_REVOCATIONS_OLDER, reason: "older" }, { status: 409 });

	const user = await getCurrentUser().catch(() => null);
	let saved = false;
	try {
		const { saveStoredRevocations } = await import("@/lib/licensing/store");
		saved = await saveStoredRevocations({ token: token.trim(), sequence: list.sequence, source: "upload", updatedByUserId: user?.id ?? null });
	} catch {
		return Response.json({ err: m.LICENSE_REVOCATIONS_SAVE_FAILED }, { status: 500 });
	}
	// Another upload or the online refresh stored a newer list in between.
	if (!saved) return Response.json({ err: m.LICENSE_REVOCATIONS_OLDER, reason: "older" }, { status: 409 });

	clearLicenseStatusCache();
	invalidateEntitlements();
	await recordAuditEvent({
		action: "license.revocations.update",
		targetType: "license",
		targetId: String(list.sequence),
		metadata: { sequence: list.sequence, issuedAt: list.issuedAt, kid: list.kid, count: list.revoked.length },
	}).catch(() => undefined);
	const status = await getLicenseStatus().catch(() => null);
	return Response.json({ data: status ? { ...status, canManage: true } : null });
}

// SHIELD: demo — refused in the read-only demo organisation (lib/demo/read-only.ts).
export const PUT = withDemoReadOnly(handlePut);
