import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { parseDocumentCreate } from "@/lib/platform/governance/ais-program/input";
import { createDocument } from "@/lib/platform/governance/ais-program/store";
import { AIS_MANAGE_ACCESS, NO_STORE, ROUTE_OPTIONS, actorOf, answer, badRequest, readObjectBody, refused, viewerOf } from "@/lib/platform/governance/ais-program/routes";

export const dynamic = "force-dynamic";

// SHIELD: NAIC AIS Program — POST /api/governance/ais-program/documents
//   { kind, title, version, governs?, reviewFrequencyMonths?, nextReviewOn?, location?, sections?, seriesId? }
// A draft program document; with seriesId, a new version of that document
// (one draft per document at a time). Needs Maintain the Statement of
// Applicability, from the organisation role.

async function POSTHandler(request: Request) {
	const [bad, body] = await readObjectBody(request);
	if (bad) return bad;
	const [invalid, input] = parseDocumentCreate(body);
	if (invalid || !input) return badRequest(invalid || getMessage().MALFORMED_INPUTS);
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("document create", async () => {
		const [refusal, document] = await createDocument(viewer.organisationId, input, actorOf(viewer), new Date());
		if (refusal || !document) return refused(refusal!);
		return Response.json({ data: { document } }, { status: 201, headers: NO_STORE });
	});
}

export const POST = withAudit(withRouteAccess(AIS_MANAGE_ACCESS, POSTHandler, ROUTE_OPTIONS));
