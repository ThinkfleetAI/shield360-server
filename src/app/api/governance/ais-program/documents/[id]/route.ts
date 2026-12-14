import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { parseDocumentStep } from "@/lib/platform/governance/ais-program/input";
import { deleteDocument, getDocument, stepDocument } from "@/lib/platform/governance/ais-program/store";
import {
	AIS_MANAGE_ACCESS,
	AIS_READ_ACCESS,
	NO_STORE,
	ROUTE_OPTIONS,
	actorOf,
	answer,
	badRequest,
	notFound,
	readObjectBody,
	refused,
	routeId,
	viewerOf,
} from "@/lib/platform/governance/ais-program/routes";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: NAIC AIS Program — one program document version.
//
// GET    .../documents/<id>   the version with its approval history
// PATCH  .../documents/<id>   { action?: "update", ...fields }      change a draft (or an adopted version's
//                                                                   location, sections and review schedule)
//                             { action: "adopt", adoptedOn, approvedByBody, approvedByName, approvedByCommitteeId?, note? }
//                             { action: "record_review", reviewedOn, note? }
//                             { action: "retire", note? }
// DELETE .../documents/<id>   a draft only
//
// Adopting a version supersedes the version adopted before it. Every step is
// kept in the document's history. Changes need Maintain the Statement of
// Applicability, from the organisation role; only the caller's organisation's
// documents are found.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = await routeId(context);
	if (!id) return badRequest(m.AIS_DOCUMENT_NOT_FOUND);
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("document read", async () => {
		const document = await getDocument(viewer.organisationId, id, new Date());
		return document ? Response.json({ data: { document } }, { headers: NO_STORE }) : notFound(m.AIS_DOCUMENT_NOT_FOUND);
	});
}

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = await routeId(context);
	if (!id) return badRequest(m.AIS_DOCUMENT_NOT_FOUND);
	const [bad, body] = await readObjectBody(request);
	if (bad) return bad;
	const [invalid, step] = parseDocumentStep(body);
	if (invalid || !step) return badRequest(invalid || m.MALFORMED_INPUTS);
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("document change", async () => {
		const [refusal, result] = await stepDocument(viewer.organisationId, id, step, actorOf(viewer), new Date());
		if (refusal || !result) return refused(refusal!);
		if (step.action !== "update") {
			// Kinds, dates and approver type; not titles or names.
			await recordAuditEvent({
				action: `ais_program.document.${step.action}`,
				category: "change",
				targetType: "ais_program_document",
				targetId: id,
				metadata: {
					organisationId: viewer.organisationId,
					kind: result.document.kind,
					status: result.document.status,
					approvedByBody: step.action === "adopt" ? step.approvedByBody : undefined,
					superseded: result.superseded.length,
				},
			}).catch(() => undefined);
		}
		return Response.json({ data: { document: result.document, changed: result.changed, superseded: result.superseded } }, { headers: NO_STORE });
	});
}

async function DELETEHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = await routeId(context);
	if (!id) return badRequest(m.AIS_DOCUMENT_NOT_FOUND);
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("document delete", async () => {
		const refusal = await deleteDocument(viewer.organisationId, id);
		return refusal ? refused(refusal) : Response.json({ data: { deleted: id } }, { headers: NO_STORE });
	});
}

export const GET = withResolvedParams(withRouteAccess(AIS_READ_ACCESS, GETHandler, ROUTE_OPTIONS));
export const PATCH = withResolvedParams(withAudit(withRouteAccess(AIS_MANAGE_ACCESS, PATCHHandler, ROUTE_OPTIONS)));
export const DELETE = withResolvedParams(withAudit(withRouteAccess(AIS_MANAGE_ACCESS, DELETEHandler, ROUTE_OPTIONS)));
