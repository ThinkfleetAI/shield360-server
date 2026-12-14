import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { isExhibitBForm, readExhibitBAnswers, answerStatus } from "@/lib/platform/governance/ais-program";
import { parseAnswer } from "@/lib/platform/governance/ais-program/input";
import { saveAnswer } from "@/lib/platform/governance/ais-program/store";
import {
	AIS_MANAGE_ACCESS,
	AIS_READ_ACCESS,
	NO_STORE,
	ROUTE_OPTIONS,
	actorOf,
	answer,
	badRequest,
	canManage,
	readObjectBody,
	refused,
	viewerOf,
} from "@/lib/platform/governance/ais-program/routes";

export const dynamic = "force-dynamic";

// SHIELD: NAIC AIS Program — Exhibit B (Checklist or Narrative).
//
// GET /api/governance/ais-program/exhibit-b?form=checklist|narrative
//   Every item in the Supplement's order and wording, with its answer and
//   status (answered, partial, missing) and the counts; for a role that may
//   answer, Shield360's suggestion for each item (documents of the right
//   type, evidence pages, and a draft text from the organisation's settings).
// PUT /api/governance/ais-program/exhibit-b
//   { form, itemId, documentRefs: [{ documentId, section?, page? }], evidenceRefs: [{ kind, ref?, label? }], text?, draft? }
//   Replaces the item's answer. Every document and record it points at must
//   be the organisation's own.
//
// Answering needs Maintain the Statement of Applicability, from the
// organisation role. The audit record names the item, never the text.

async function GETHandler(request: Request) {
	const m = getMessage();
	const form = new URL(request.url).searchParams.get("form") || "checklist";
	if (!isExhibitBForm(form)) return badRequest(m.AIS_FIELD_INVALID(m.NAIC_FORM_LABEL));
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("Exhibit B read", async () => {
		const manage = canManage(viewer);
		const view = await readExhibitBAnswers(viewer.organisationId, form, { suggestions: manage });
		return Response.json({ data: { ...view, canManage: manage } }, { headers: NO_STORE });
	});
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const [bad, body] = await readObjectBody(request);
	if (bad) return bad;
	const [invalid, input] = parseAnswer(body);
	if (invalid || !input) return badRequest(invalid || m.MALFORMED_INPUTS);
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("Exhibit B save", async () => {
		const [refusal, saved] = await saveAnswer(viewer.organisationId, input, actorOf(viewer));
		if (refusal || !saved) return refused(refusal!);
		return Response.json({ data: { form: input.form, itemId: input.itemId, answer: saved, status: answerStatus(saved) } }, { headers: NO_STORE });
	});
}

export const GET = withRouteAccess(AIS_READ_ACCESS, GETHandler, ROUTE_OPTIONS);
export const PUT = withAudit(withRouteAccess(AIS_MANAGE_ACCESS, PUTHandler, ROUTE_OPTIONS));
