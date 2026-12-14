import getMessage from "@/constants/messages";
import { resolveActor, writeAuditEvent } from "@/lib/audit/record";
import { withAudit } from "@/lib/audit/route";
import { ISSUED_LICENSE_ID, MAX_REVOKE_REASON, revokeIssuedLicense } from "@/lib/licensing/issued";
import { admitLicenseIssuer, ISSUER_NO_STORE } from "@/lib/licensing/issuer-access";
import { currentRevocationList } from "@/lib/licensing/revocation-list";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: licensing — POST /api/admin/licenses/[id]/revoke { reason }.
//
// Marks an issued licence revoked and re-signs the public revocation list
// (GET /api/licenses/revocations, lib/licensing/revocation-list.ts).
// Verification is offline, so deployments refuse the licence once they have
// that list: baked into a new image, uploaded in Settings → Licence, or
// fetched daily where SHIELD360_LICENSE_REVOCATION_URL is set. Cloud edition,
// platform administrators only.

type Context = { params: { id: string } | Promise<{ id: string }> };

async function handlePost(request: Request, context: Context) {
	const m = getMessage();
	const [refused, user] = await admitLicenseIssuer();
	if (refused) return refused;
	const { id } = await context.params;
	if (typeof id !== "string" || !ISSUED_LICENSE_ID.test(id)) {
		return Response.json({ err: m.LICENSE_ISSUER_INVALID_ID }, { status: 400, headers: ISSUER_NO_STORE });
	}

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.LICENSE_ISSUER_INVALID_JSON }, { status: 400, headers: ISSUER_NO_STORE });
	}
	const raw = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).reason : undefined;
	const reason = typeof raw === "string" ? raw.trim() : "";
	if (!reason || reason.length > MAX_REVOKE_REASON) {
		return Response.json({ err: m.LICENSE_ISSUER_INVALID_REASON }, { status: 400, headers: ISSUER_NO_STORE });
	}

	let outcome: Awaited<ReturnType<typeof revokeIssuedLicense>>;
	try {
		outcome = await revokeIssuedLicense(id, reason, user.id);
	} catch {
		return Response.json({ err: m.LICENSE_ISSUER_SAVE_FAILED }, { status: 500, headers: ISSUER_NO_STORE });
	}
	if (!outcome.ok) {
		return outcome.reason === "not_found"
			? Response.json({ err: m.LICENSE_ISSUER_NOT_FOUND }, { status: 404, headers: ISSUER_NO_STORE })
			: Response.json({ err: m.LICENSE_ISSUER_ALREADY_REVOKED }, { status: 409, headers: ISSUER_NO_STORE });
	}

	// SHIELD: a list that cannot be re-signed now (no signing key) is re-signed on its next read.
	await currentRevocationList().catch(() => undefined);

	const actor = await resolveActor(request).catch(() => null);
	if (actor) {
		await writeAuditEvent(
			{
				category: "change",
				action: "license.revoke",
				outcome: "success",
				targetType: "issued_license",
				targetId: outcome.license.licenseId,
				metadata: { source: "platform_admin", customer: outcome.license.customerName, reason },
			},
			actor,
			request
		).catch(() => undefined);
	}

	return Response.json({ data: outcome.license }, { headers: ISSUER_NO_STORE });
}

export const POST = withResolvedParams(withAudit(handlePost));
