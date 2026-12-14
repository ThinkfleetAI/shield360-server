import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { MAX_LICENSE_LENGTH, verifyLicense } from "@/lib/licensing/verify";
import { clearLicenseStatusCache, getLicenseStatus, licenseRequired } from "@/lib/licensing/status";
import { hasPermission } from "@/lib/rbac/permissions";
// SHIELD: licensing — the admin check moved to lib/licensing/admin-access.ts (shared with the revocation list route).
import { LICENSE_MANAGE_ACCESS, refuseUnlessLicenseAdmin } from "@/lib/licensing/admin-access";
import { getCurrentUser } from "@/lib/session";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { invalidateEntitlements } from "@/lib/modules/entitlements";
import type { LicensePayload, LicenseStatus } from "@/lib/licensing/types";

export const dynamic = "force-dynamic";

// SHIELD: licensing.
//
// GET    /api/license — any signed-in person: whether a licence is required,
//                       its state and days left (for the banner). An
//                       organisation owner also gets the licence summary.
// PUT    /api/license — install a licence: { license: "S360L1.…" }. SHIELD:
//                       product modules — a module (add-on) licence is added
//                       beside the licence instead of replacing it.
// DELETE /api/license — remove the uploaded licence; with ?licenseId=, remove
//                       one uploaded module licence.
//
// Changing the licence needs `billing.manage`: it is the self-hosted
// counterpart of the subscription, and the system roles give it to the owner
// only. Where platform administrators are configured, the caller must also be one of
// those people, because a licence covers the whole deployment and anyone may
// be the owner of an organisation they created themselves.
//
// This route is not wrapped in withAudit: it records its own events (with the
// licence id, customer and expiry, never the licence itself), and it has to
// work while the deployment is read-only.

const MANAGE_PERMISSION = LICENSE_MANAGE_ACCESS;

export async function GET(request: Request) {
	const m = getMessage();
	const user = await getCurrentUser().catch(() => null);
	if (!user) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
	if (!licenseRequired()) {
		return Response.json({ data: { required: false, state: "not_required", daysLeft: null, canManage: false } });
	}
	let status;
	try {
		status = await getLicenseStatus();
	} catch {
		return Response.json({ err: m.LICENSE_LOAD_FAILED }, { status: 500 });
	}
	const canManage = await hasPermission(MANAGE_PERMISSION, request).catch(() => false);
	if (!canManage) {
		return Response.json({
			data: {
				required: status.required,
				state: status.state,
				daysLeft: status.daysLeft,
				seatsExceeded: status.seats.exceeded,
				// SHIELD: a trial and its end date, which everybody may know.
				...(status.license?.trial ? { trial: { expiresAt: status.license.expiresAt } } : {}),
				canManage: false,
			},
		});
	}
	return Response.json({ data: { ...status, canManage: true } });
}

/** SHIELD: product modules — saves a verified module licence beside the base licence. */
async function installAddOn(token: string, payload: LicensePayload, current: LicenseStatus | null) {
	const m = getMessage();
	const base = current?.license;
	if (base?.customer.id && payload.customer.id && base.customer.id !== payload.customer.id) {
		await recordAuditEvent({
			action: "license.addon.update",
			targetType: "license",
			metadata: { outcome: "error", reason: "customer_mismatch", licenseId: payload.licenseId },
		}).catch(() => undefined);
		return Response.json({ err: m.LICENSE_REJECTED("customer_mismatch"), reason: "customer_mismatch" }, { status: 400 });
	}
	const user = await getCurrentUser().catch(() => null);
	try {
		const { saveStoredAddOn } = await import("@/lib/licensing/store");
		await saveStoredAddOn({ token, licenseId: payload.licenseId, uploadedByUserId: user?.id ?? null });
	} catch {
		return Response.json({ err: m.LICENSE_SAVE_FAILED }, { status: 500 });
	}
	clearLicenseStatusCache();
	invalidateEntitlements();
	await recordAuditEvent({
		action: "license.addon.update",
		targetType: "license",
		targetId: payload.licenseId,
		metadata: {
			licenseId: payload.licenseId,
			customer: payload.customer.name,
			expiresAt: payload.expiresAt,
			modules: (payload.modules || []).map((entry) => entry.id),
		},
	}).catch(() => undefined);
	const status = await getLicenseStatus().catch(() => null);
	return Response.json({ data: status ? { ...status, canManage: true } : null });
}

/** SHIELD: product modules — removes one uploaded module licence (DELETE ?licenseId=). */
async function removeAddOn(licenseId: string) {
	const m = getMessage();
	if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(licenseId)) return Response.json({ err: m.LICENSE_ADDON_INVALID_ID }, { status: 400 });
	let removed = false;
	try {
		const { deleteStoredAddOn } = await import("@/lib/licensing/store");
		removed = await deleteStoredAddOn(licenseId);
	} catch {
		return Response.json({ err: m.LICENSE_SAVE_FAILED }, { status: 500 });
	}
	if (!removed) return Response.json({ err: m.LICENSE_ADDON_NOT_FOUND }, { status: 404 });
	clearLicenseStatusCache();
	invalidateEntitlements();
	await recordAuditEvent({ action: "license.addon.delete", targetType: "license", targetId: licenseId, metadata: { licenseId } }).catch(
		() => undefined
	);
	const status = await getLicenseStatus().catch(() => null);
	return Response.json({ data: status ? { ...status, canManage: true } : null });
}

async function auditDenied(action: string, status: number) {
	await recordAuditEvent({ action, targetType: "license", metadata: { outcome: "denied", status } }).catch(() => undefined);
}

async function handlePut(request: Request) {
	const m = getMessage();
	if (!licenseRequired()) return Response.json({ err: m.LICENSE_NOT_REQUIRED_REFUSED }, { status: 409 });
	const refused = await refuseUnlessLicenseAdmin(request);
	if (refused) {
		await auditDenied("license.update", refused.status);
		return refused;
	}

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.LICENSE_INVALID_JSON }, { status: 400 });
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ err: m.LICENSE_INVALID_JSON }, { status: 400 });
	}
	const token = (body as { license?: unknown }).license;
	if (typeof token !== "string" || !token.trim()) {
		return Response.json({ err: m.LICENSE_MISSING_TOKEN }, { status: 400 });
	}
	if (token.length > MAX_LICENSE_LENGTH) {
		return Response.json({ err: m.LICENSE_REJECTED("malformed"), reason: "malformed" }, { status: 400 });
	}

	const current = await getLicenseStatus().catch(() => null);
	// SHIELD: licensing — a licence on the signed revocation list in force is refused here too.
	const { loadRevocations } = await import("@/lib/licensing/revocation-sources");
	const revocation = await loadRevocations().catch(() => null);
	const verification = verifyLicense(token, {
		deploymentId: process.env.SHIELD360_DEPLOYMENT_ID,
		...(revocation ? { revoked: revocation.revoked } : {}),
	});
	// SHIELD: product modules — a module (add-on) licence is added beside the
	// licence, wherever that one comes from; anything else replaces the
	// uploaded licence, as before.
	if (verification.ok && verification.payload.kind === "addon") return installAddOn(token.trim(), verification.payload, current);
	if (current?.managedByDeployment) return Response.json({ err: m.LICENSE_MANAGED_REFUSED }, { status: 409 });

	if (!verification.ok) {
		await recordAuditEvent({
			action: "license.update",
			targetType: "license",
			metadata: { outcome: "error", reason: verification.reason },
		}).catch(() => undefined);
		return Response.json({ err: m.LICENSE_REJECTED(verification.reason), reason: verification.reason }, { status: 400 });
	}

	const { payload } = verification;
	const user = await getCurrentUser().catch(() => null);
	try {
		const { saveStoredLicense } = await import("@/lib/licensing/store");
		await saveStoredLicense({ token: token.trim(), licenseId: payload.licenseId, uploadedByUserId: user?.id ?? null });
	} catch {
		return Response.json({ err: m.LICENSE_SAVE_FAILED }, { status: 500 });
	}
	clearLicenseStatusCache();
	invalidateEntitlements();
	await recordAuditEvent({
		action: "license.update",
		targetType: "license",
		targetId: payload.licenseId,
		metadata: {
			licenseId: payload.licenseId,
			customer: payload.customer.name,
			expiresAt: payload.expiresAt,
		},
	}).catch(() => undefined);
	const status = await getLicenseStatus().catch(() => null);
	return Response.json({ data: status ? { ...status, canManage: true } : null });
}

async function handleDelete(request: Request) {
	const m = getMessage();
	if (!licenseRequired()) return Response.json({ err: m.LICENSE_NOT_REQUIRED_REFUSED }, { status: 409 });
	const refused = await refuseUnlessLicenseAdmin(request);
	if (refused) {
		await auditDenied("license.delete", refused.status);
		return refused;
	}
	// SHIELD: product modules — DELETE ?licenseId=… removes one module licence.
	const addOnId = new URL(request.url).searchParams.get("licenseId");
	if (addOnId !== null) return removeAddOn(addOnId);
	const current = await getLicenseStatus().catch(() => null);
	if (current?.managedByDeployment) return Response.json({ err: m.LICENSE_MANAGED_REFUSED }, { status: 409 });

	let removed = false;
	try {
		const { deleteStoredLicense } = await import("@/lib/licensing/store");
		removed = await deleteStoredLicense();
	} catch {
		return Response.json({ err: m.LICENSE_SAVE_FAILED }, { status: 500 });
	}
	clearLicenseStatusCache();
	invalidateEntitlements();
	if (removed) {
		await recordAuditEvent({
			action: "license.delete",
			targetType: "license",
			targetId: current?.license?.licenseId,
			metadata: current?.license
				? { licenseId: current.license.licenseId, customer: current.license.customer.name, expiresAt: current.license.expiresAt }
				: {},
		}).catch(() => undefined);
	}
	const status = await getLicenseStatus().catch(() => null);
	return Response.json({ data: status ? { ...status, canManage: true } : null });
}

// SHIELD: demo — refused in the read-only demo organisation (lib/demo/read-only.ts).
export const PUT = withDemoReadOnly(handlePut);
export const DELETE = withDemoReadOnly(handleDelete);
