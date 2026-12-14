import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { NO_STORE, identityCaller } from "@/lib/sso/admin";
import { newVerificationToken, normaliseDomain, txtRecordFor } from "@/lib/sso/domains";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: Organisation → Security — claim an email domain for SAML sign-in.
// It counts once verified by DNS (./[id]/verify). A domain another
// organisation has claimed cannot be claimed again.
//
// POST /api/organisation/sso/domains  { domain }

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody<{ domain?: unknown }>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const c = await identityCaller(request, true);
	if ("denied" in c) return c.denied;
	const domain = normaliseDomain(parsed.data?.domain);
	if (!domain) return Response.json({ err: m.SSO_DOMAIN_INVALID }, { status: 400 });

	const prisma = (await import("@/lib/prisma")).default;
	const existing = await prisma.organisationSsoDomain.findUnique({ where: { domain }, select: { id: true } });
	if (existing) return Response.json({ err: m.SSO_DOMAIN_TAKEN }, { status: 409 });
	const count = await prisma.organisationSsoDomain.count({ where: { organisationId: c.caller.organisationId } });
	if (count >= 50) return Response.json({ err: m.SSO_DOMAIN_LIMIT }, { status: 400 });

	const token = newVerificationToken();
	let row;
	try {
		row = await prisma.organisationSsoDomain.create({
			data: { organisationId: c.caller.organisationId, domain, verificationToken: token, createdByUserId: c.caller.userId },
		});
	} catch {
		return Response.json({ err: m.SSO_DOMAIN_TAKEN }, { status: 409 });
	}
	await recordAuditEvent({ action: "organisation.sso.domain.add", category: "change", targetType: "sso_domain", targetId: row.id, metadata: { domain } });
	return Response.json(
		{ data: { id: row.id, domain, verified: false, txtName: domain, txtValue: txtRecordFor(token), createdAt: row.createdAt.toISOString() } },
		{ status: 201, headers: NO_STORE }
	);
}

// SHIELD: Settings by subscription — needs the plan that includes SSO.
export const POST = withRouteAccess("organisation.members", POSTHandler, { organisationWide: true, feature: "single_sign_on" });
