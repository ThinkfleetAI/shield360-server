import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { cleanText } from "@/lib/managed/actions-policy";
import { findingOf, recordFirstResponse } from "@/lib/managed/findings";
import { FINDING_NOTE_MAX } from "@/lib/managed/policy";
import { managedCaller, managedFailure, managedRouteId, providerAuthorOf } from "@/lib/managed/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { withResolvedParams } from "@/lib/next/route-params";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: managed tiers — POST /api/managed/findings/[id]/respond { note }
//
// The provider's first response to a finding (a triage note), which stops the
// response clock its tier started. A later response changes the note, never
// the time. Only a provider's staff member under a current grant.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function POSTHandler(request: Request, context: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const id = await managedRouteId(context);
	if (!id) return Response.json({ err: m.MANAGED_FINDING_NOT_FOUND }, { status: 404 });
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const raw = parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data) ? (parsed.data as Record<string, unknown>).note : undefined;
	const note = cleanText(raw);
	if (!note || note.length > FINDING_NOTE_MAX) return Response.json({ err: m.MANAGED_FINDING_RESPONSE_REQUIRED(FINDING_NOTE_MAX) }, { status: 400 });
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	const [notProvider] = await providerAuthorOf(caller, m.MANAGED_FINDING_PROVIDER_ONLY);
	if (notProvider) return notProvider;
	try {
		if (!(await recordFirstResponse(caller.organisationId, id, note))) return Response.json({ err: m.MANAGED_FINDING_NOT_FOUND }, { status: 404 });
		const finding = await findingOf(caller.organisationId, id);
		await recordAuditEvent({ action: "managed.finding.respond", category: "change", targetType: "managed_finding", targetId: id, metadata: { due: finding?.due.kind ?? null } });
		return Response.json({ data: finding });
	} catch (err) {
		return managedFailure(err, "Provider response could not be recorded");
	}
}

export const POST = withResolvedParams(withRouteAccess("managed_findings.create", POSTHandler, { organisationWide: true }));
