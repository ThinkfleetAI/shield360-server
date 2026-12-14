import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { ediscoveryActor } from "@/lib/platform/compliance/ediscovery/access";
import { createCase, listCases, parseCaseInput } from "@/lib/platform/compliance/ediscovery/cases";
import { SENSITIVE_TYPES } from "@/lib/platform/compliance/ediscovery/criteria";
import { failed, refusal } from "@/lib/platform/compliance/ediscovery/route";
import { searchSources } from "@/lib/platform/compliance/ediscovery/sources";
import prisma from "@/lib/prisma";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: eDiscovery.
//
// GET  /api/compliance/ediscovery — the cases the caller may open in their
//   environment, the sources a search can look in, the sensitive data types it
//   can filter by and, for a manager, the legal holds no case owns yet.
// POST /api/compliance/ediscovery — { name, matter?, description?,
//   customTags?, holdIds? } open a case; the caller becomes its manager.

async function GETHandler(request: Request) {
	const m = getMessage();
	const actor = await ediscoveryActor(request);
	if (!actor) return Response.json({ err: m.EDISCOVERY_FORBIDDEN }, { status: 403 });
	try {
		const cases = await listCases(actor);
		let freeHolds: { id: string; name: string; reference: string | null; status: string }[] = [];
		if (actor.can("ediscovery.manage")) {
			const taken = await prisma.ediscoveryCaseHold.findMany({ where: { organisationId: actor.organisationId }, select: { holdId: true } });
			freeHolds = await prisma.legalHold.findMany({
				where: { databaseConfigId: actor.tenantId, organisationId: actor.organisationId, id: { notIn: taken.map((t) => t.holdId) } },
				select: { id: true, name: true, reference: true, status: true },
				orderBy: { createdAt: "desc" },
			});
		}
		return Response.json({
			data: { cases, sources: searchSources(), sensitiveTypes: SENSITIVE_TYPES, freeHolds, canManage: actor.can("ediscovery.manage") },
		});
	} catch (err) {
		return failed("listing cases", err);
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [inputErr, input] = parseCaseInput(parsed.data);
	if (inputErr || !input) return refusal(inputErr!);
	const actor = await ediscoveryActor(request);
	if (!actor) return Response.json({ err: m.EDISCOVERY_FORBIDDEN }, { status: 403 });
	try {
		const [err, created] = await createCase(actor, input);
		if (err || !created) return refusal(err!);
		return Response.json({ data: created }, { status: 201 });
	} catch (err) {
		return failed("opening a case", err);
	}
}

export const GET = withRouteAccess("ediscovery.view", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("ediscovery.manage", withAudit(POSTHandler), { requireDbConfig: true });
