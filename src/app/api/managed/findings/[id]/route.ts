import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { updateFindingStatus } from "@/lib/managed/findings";
import { parseFindingStatus } from "@/lib/managed/policy";
import { managedCaller, managedFailure, managedRouteId } from "@/lib/managed/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: managed services.
//
// PATCH /api/managed/findings/[id]
//   { status: "open" | "acknowledged" | "resolved" | "dismissed", note? } —
//   the organisation acts on what its provider reported. A provider's staff
//   cannot: they hold no permission to manage findings, and the request
//   guard refuses every change of theirs but writing one.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function PATCHHandler(request: Request, context: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const id = await managedRouteId(context);
	if (!id) return Response.json({ err: m.MANAGED_FINDING_NOT_FOUND }, { status: 404 });
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, change] = parseFindingStatus(parsed.data);
	if (parseErr || !change) return Response.json({ err: parseErr }, { status: 400 });
	const [denied, caller] = await managedCaller(request);
	if (denied) return denied;
	if (caller.provider) return Response.json({ err: m.MANAGED_FINDING_ORGANISATION_ONLY }, { status: 403 });
	try {
		const finding = await updateFindingStatus(caller.organisationId, id, caller.userId, change);
		await recordAuditEvent({
			action: "managed.finding.status",
			category: "change",
			targetType: "managed_finding",
			targetId: finding.id,
			metadata: { status: finding.status, noted: !!change.note },
		});
		return Response.json({ data: finding });
	} catch (err) {
		return managedFailure(err, "Provider finding could not be changed");
	}
}

export const PATCH = withResolvedParams(withRouteAccess("managed_findings.manage", PATCHHandler, { organisationWide: true }));
