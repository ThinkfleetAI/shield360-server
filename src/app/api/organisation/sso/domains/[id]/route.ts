import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { NO_STORE, identityCaller } from "@/lib/sso/admin";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: Organisation → Security — give up a claimed domain (this
// organisation's own only).
//
// DELETE /api/organisation/sso/domains/{id}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

async function DELETEHandler(request: Request, { params }: { params: { id: string } }) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const c = await identityCaller(request, true);
	if ("denied" in c) return c.denied;
	if (!ID.test(params.id)) return Response.json({ err: m.SSO_DOMAIN_NOT_FOUND }, { status: 400 });
	const prisma = (await import("@/lib/prisma")).default;
	const row = await prisma.organisationSsoDomain.findFirst({ where: { id: params.id, organisationId: c.caller.organisationId } });
	if (!row) return Response.json({ err: m.SSO_DOMAIN_NOT_FOUND }, { status: 404 });
	await prisma.organisationSsoDomain.delete({ where: { id: row.id } });
	await recordAuditEvent({ action: "organisation.sso.domain.remove", category: "change", targetType: "sso_domain", targetId: row.id, metadata: { domain: row.domain } });
	return Response.json({ data: { id: row.id } }, { headers: NO_STORE });
}

export const DELETE = withResolvedParams(withRouteAccess("organisation.members", DELETEHandler, { organisationWide: true }));
