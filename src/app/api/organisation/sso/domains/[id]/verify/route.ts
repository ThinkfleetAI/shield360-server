import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { NO_STORE, identityCaller } from "@/lib/sso/admin";
import { domainPublishesToken } from "@/lib/sso/domains";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: Organisation → Security — check a claimed domain's DNS TXT record.
//
// POST /api/organisation/sso/domains/{id}/verify

const ID = /^[A-Za-z0-9_-]{1,64}$/;

async function POSTHandler(request: Request, { params }: { params: { id: string } }) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const c = await identityCaller(request, true);
	if ("denied" in c) return c.denied;
	if (!ID.test(params.id)) return Response.json({ err: m.SSO_DOMAIN_NOT_FOUND }, { status: 400 });
	const prisma = (await import("@/lib/prisma")).default;
	const row = await prisma.organisationSsoDomain.findFirst({ where: { id: params.id, organisationId: c.caller.organisationId } });
	if (!row) return Response.json({ err: m.SSO_DOMAIN_NOT_FOUND }, { status: 404 });
	if (row.verifiedAt) return Response.json({ data: { id: row.id, verified: true } }, { headers: NO_STORE });

	const verified = await domainPublishesToken(row.domain, row.verificationToken);
	if (verified) await prisma.organisationSsoDomain.update({ where: { id: row.id }, data: { verifiedAt: new Date() } });
	await recordAuditEvent({
		action: "organisation.sso.domain.verify",
		category: "change",
		targetType: "sso_domain",
		targetId: row.id,
		metadata: { domain: row.domain, outcome: verified ? "success" : "error" },
	});
	if (!verified) return Response.json({ err: m.SSO_DOMAIN_NOT_VERIFIED }, { status: 400 });
	return Response.json({ data: { id: row.id, verified: true } }, { headers: NO_STORE });
}

// SHIELD: Settings by subscription — needs the plan that includes SSO.
export const POST = withResolvedParams(withRouteAccess("organisation.members", POSTHandler, { organisationWide: true, feature: "single_sign_on" }));
