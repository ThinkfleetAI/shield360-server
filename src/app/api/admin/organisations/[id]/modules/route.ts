import getMessage from "@/constants/messages";
import { isPlatformAdminUser } from "@/lib/access/platform-admin";
import { resolveActor, writeAuditEvent } from "@/lib/audit/record";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { applyGrantChange, listGrantRows, parseGrantChange } from "@/lib/modules/grants";
import { entitlementsFor, invalidateEntitlements, moduleChannel } from "@/lib/modules/entitlements";
import { getCurrentUser } from "@/lib/session";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: product modules — platform tooling for sales-led deals.
//
// GET /api/admin/organisations/[id]/modules — the organisation's modules now,
//     where each comes from, and every grant row (ended ones included).
// PUT /api/admin/organisations/[id]/modules — replace its manual grants, and
//     optionally end its grandfathered ones (lib/modules/grants.ts).
//
// Hosted SaaS only, and only for a platform administrator
// (SHIELD360_PLATFORM_ADMIN_USER_IDS): an organisation's owner cannot grant
// themselves modules. A self-hosted deployment's modules come from its
// licences, so it answers 409. Every change is recorded in the target
// organisation's audit log, with the administrator as the actor.

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const NO_STORE = { "Cache-Control": "private, no-store" };

type Context = { params: { id: string } | Promise<{ id: string }> };

async function admit(context: Context): Promise<[Response | null, string | null, string | null]> {
	const m = getMessage();
	const user = await getCurrentUser().catch(() => null);
	if (!user) return [Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 }), null, null];
	if (!(await isPlatformAdminUser(user))) return [Response.json({ err: m.MODULE_GRANTS_PLATFORM_ADMIN_ONLY }, { status: 403 }), null, null];
	if (moduleChannel() !== "hosted") return [Response.json({ err: m.MODULE_GRANTS_HOSTED_ONLY }, { status: 409 }), null, null];
	const { id } = await context.params;
	if (typeof id !== "string" || !ID.test(id)) return [Response.json({ err: m.MODULE_GRANTS_INVALID_ORGANISATION }, { status: 400 }), null, null];
	const { default: prisma } = await import("@/lib/prisma");
	const organisation = await prisma.organisation.findUnique({ where: { id }, select: { id: true } });
	if (!organisation) return [Response.json({ err: m.MODULE_GRANTS_INVALID_ORGANISATION }, { status: 404 }), null, null];
	return [null, id, user.id];
}

async function describe(organisationId: string) {
	invalidateEntitlements(organisationId);
	const [entitlements, rows] = await Promise.all([entitlementsFor(organisationId), listGrantRows(organisationId)]);
	return { organisationId, modules: entitlements.modules, known: entitlements.known, grants: entitlements.grants, rows };
}

async function GETRoute(_request: Request, context: Context) {
	const [refused, organisationId] = await admit(context);
	if (refused) return refused;
	return Response.json({ data: await describe(organisationId!) }, { headers: NO_STORE });
}

async function handlePut(request: Request, context: Context) {
	const m = getMessage();
	const [refused, organisationId, userId] = await admit(context);
	if (refused) return refused;

	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.MODULE_GRANTS_INVALID_JSON }, { status: 400 });
	}
	const [error, change] = parseGrantChange(body);
	if (error || !change) return Response.json({ err: error }, { status: 400 });

	const before = await entitlementsFor(organisationId!);
	try {
		await applyGrantChange(organisationId!, change, userId);
	} catch {
		return Response.json({ err: m.MODULE_GRANTS_SAVE_FAILED }, { status: 500 });
	}
	const data = await describe(organisationId!);

	const actor = await resolveActor(request);
	await writeAuditEvent(
		{
			category: "change",
			action: "organisation.modules.update",
			outcome: "success",
			targetType: "organisation",
			targetId: organisationId!,
			metadata: {
				source: "platform_admin",
				before: before.modules,
				after: data.modules,
				manual: change.manual.map((grant) => ({
					module: grant.module,
					seats: grant.seats,
					startsAt: grant.startsAt?.toISOString() ?? null,
					endsAt: grant.endsAt?.toISOString() ?? null,
				})),
				...(change.endGrandfathered !== undefined ? { endGrandfathered: change.endGrandfathered?.toISOString() ?? null } : {}),
			},
		},
		{ ...actor, organisationId: organisationId!, databaseConfigId: undefined },
		request
	).catch(() => undefined);

	return Response.json({ data }, { headers: NO_STORE });
}

export const PUT = withResolvedParams(withLicensedChange(handlePut));

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
