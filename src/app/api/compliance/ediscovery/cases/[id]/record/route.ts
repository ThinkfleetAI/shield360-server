import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { recordsFor } from "@/lib/platform/compliance/ediscovery/review";
import { failed, resolveCase, type CaseContext } from "@/lib/platform/compliance/ediscovery/route";
import { withResolvedParams } from "@/lib/next/route-params";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: drill-down (C8) — POST { holdId, source, recordKey, occurredAt }:
// one held record behind a search hit, in full, for a member of the case. The
// hold must be one of the case's own (recordsFor drops any other); recorded
// as an access, like reading a review set. 400 for a malformed body.

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const SOURCE = /^[a-z0-9_.:-]{1,64}$/;

async function POSTHandler(request: Request, context: CaseContext) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const b = (parsed.data && typeof parsed.data === "object" ? parsed.data : {}) as Record<string, unknown>;
	const holdId = typeof b.holdId === "string" && ID.test(b.holdId) ? b.holdId : null;
	const source = typeof b.source === "string" && SOURCE.test(b.source) ? b.source : null;
	const recordKey = typeof b.recordKey === "string" && b.recordKey.length > 0 && b.recordKey.length <= 256 ? b.recordKey : null;
	const occurredAt = typeof b.occurredAt === "string" && Number.isFinite(Date.parse(b.occurredAt)) ? new Date(b.occurredAt) : null;
	if (!holdId || !source || !recordKey || !occurredAt) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const [denied, , c] = await resolveCase(request, context);
	if (denied) return denied;
	try {
		const records = await recordsFor(c, [{ id: "hit", holdId, source, recordKey, occurredAt }]);
		const record = records.get("hit");
		if (!record) return Response.json({ err: m.EDISCOVERY_RECORD_NOT_FOUND }, { status: 404 });
		return Response.json({ data: record }, { headers: { "Cache-Control": "private, no-store" } });
	} catch (err) {
		return failed("reading a held record", err);
	}
}

export const POST = withResolvedParams(
	withRouteAccess(
		"ediscovery.view",
		withAccessLog("compliance.ediscovery.record.view", POSTHandler, (_body, context) => ({
			targetType: "ediscovery_case",
			targetId: context?.params?.id,
		})),
		{ requireDbConfig: true }
	)
);
