import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { isCloudEdition } from "@/lib/edition";
import { closeOrganisation, organisationLifecycle, reopenOrganisation, RETENTION_DAYS } from "@/lib/offboarding/lifecycle";
import { currentOrganisationMember, currentOrganisationOwner, isOrganisationOwner } from "@/lib/offboarding/ownership";
import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET    /api/organisation/closure — whether the current organisation is closing.
// POST   /api/organisation/closure — close it (owner; typed confirmation).
// DELETE /api/organisation/closure — cancel the closure (owner).
//
// Closing makes the organisation read-only at once and schedules its data for
// deletion 30 days later. A self-hosted owner may ask for the deletion to be
// due at once instead; the cloud always waits the 30 days. A legal hold stops
// the deletion either way.

export async function GET() {
	const m = getMessage();
	const member = await currentOrganisationMember();
	if (!member) return Response.json({ err: m.OFFBOARDING_NO_ORGANISATION }, { status: 403 });
	const lifecycle = await organisationLifecycle(member.organisationId);
	if (!lifecycle) return Response.json({ err: m.OFFBOARDING_NO_ORGANISATION }, { status: 404 });
	return Response.json({
		data: {
			...lifecycle,
			retentionDays: RETENTION_DAYS,
			canManage: await isOrganisationOwner(member.organisationId, member.userId),
			immediateAllowed: !isCloudEdition(),
		},
	});
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const owner = await currentOrganisationOwner();
	if (!owner) return Response.json({ err: m.OFFBOARDING_OWNER_ONLY }, { status: 403 });
	let body: { confirm?: unknown; immediate?: unknown };
	try {
		body = (await request.json()) || {};
	} catch {
		return Response.json({ err: m.OFFBOARDING_INVALID_JSON }, { status: 400 });
	}
	if (typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ err: m.OFFBOARDING_INVALID_JSON }, { status: 400 });
	}
	const org = await prisma.organisation.findUnique({ where: { id: owner.organisationId }, select: { name: true } });
	if (!org) return Response.json({ err: m.OFFBOARDING_NO_ORGANISATION }, { status: 404 });
	if (typeof body.confirm !== "string" || body.confirm.trim() !== org.name.trim()) {
		return Response.json({ err: m.OFFBOARDING_CONFIRM_MISMATCH }, { status: 400 });
	}
	const immediate = body.immediate === true && !isCloudEdition();
	try {
		const { lifecycle } = await closeOrganisation({
			organisationId: owner.organisationId,
			reason: "owner_closed",
			actorUserId: owner.userId,
			immediate,
		});
		if (immediate) {
			// Self-hosted, deletion asked for now: run it now rather than at the
			// next daily run. It still stops for a legal hold.
			const { deleteOrganisationData } = await import("@/lib/offboarding/deletion");
			const outcome = await deleteOrganisationData(owner.organisationId);
			return Response.json({ data: { ...lifecycle, deletion: outcome.status } });
		}
		return Response.json({ data: lifecycle });
	} catch (err) {
		consoleLog(`Organization ${owner.organisationId} not closed: ${err instanceof Error ? err.message : String(err)}`);
		return Response.json({ err: m.OFFBOARDING_CLOSE_FAILED }, { status: 500 });
	}
}

async function DELETEHandler() {
	const m = getMessage();
	const owner = await currentOrganisationOwner();
	if (!owner) return Response.json({ err: m.OFFBOARDING_OWNER_ONLY }, { status: 403 });
	const reopened = await reopenOrganisation(owner.organisationId);
	if (!reopened) return Response.json({ err: m.OFFBOARDING_NOT_CLOSING }, { status: 409 });
	return Response.json({ data: await organisationLifecycle(owner.organisationId) });
}

export const POST = withAudit(POSTHandler);
export const DELETE = withAudit(DELETEHandler);
