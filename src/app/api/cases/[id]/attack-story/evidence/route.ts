import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { readStoryEvidence } from "@/lib/platform/analyst/case-investigation/attack-story/evidence";
import { isStoryRef } from "@/lib/platform/analyst/case-investigation/attack-story/types";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { isCaseId } from "@/lib/platform/cases/input";
import { failed } from "@/lib/platform/cases/routes";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: AI attack story — GET /api/cases/<id>/attack-story/evidence?ref=…:
// one record a step cites, for the side panel on the Attack story screen
// (a trace's spans, a RASP or AI security event, a response-rule action, a
// detection). Security's own authorization: the case's readers, in the
// caller's own environment, and only refs the stored story cites. Recorded as
// data access.

type Context = { params?: { id?: string } };
const NO_STORE = { "Cache-Control": "private, no-store" };

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	const ref = new URL(request.url).searchParams.get("ref");
	if (!isCaseId(id) || !isStoryRef(ref)) return Response.json({ err: m.ATTACK_STORY_EVIDENCE_INVALID }, { status: 400, headers: NO_STORE });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const data = await readStoryEvidence(session.databaseConfigId, id, ref);
		if (!data) return Response.json({ err: m.ATTACK_STORY_EVIDENCE_NOT_FOUND }, { status: 404, headers: NO_STORE });
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		return failed(m.CASES_LOAD_FAILED, err);
	}
}

const LOGGED = withAccessLog("cases.attack_story.evidence.read", withRouteAccess("cases.read", GETHandler, { requireDbConfig: true }), (_body, context) => ({
	targetType: "security_case",
	targetId: context?.params?.id,
}));

async function GETRoute(request: Request, context: Context) {
	return LOGGED(request, context);
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
