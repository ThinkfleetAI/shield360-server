import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { parseWindowHours } from "@/lib/platform/analyst/case-investigation/attack-story/input";
import { requestAttackStory } from "@/lib/platform/analyst/case-investigation/attack-story/queue";
import { attackStoryView } from "@/lib/platform/analyst/case-investigation/attack-story/view";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { isCaseId } from "@/lib/platform/cases/input";
import { auditCase, CASE_ACCESS, failed } from "@/lib/platform/cases/routes";
import { canSeeClientIps } from "@/lib/platform/edge/block-address";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: AI attack story on one security case.
//
// GET  /api/cases/<id>/attack-story — where it has got to, and the story.
// POST /api/cases/<id>/attack-story { windowHours? } — build it, or build it
//   again (on demand). Subject to the analyst being on, a model being
//   configured, and the allowance.
//
// Both act on the caller's own database config: a case in another one is not
// found. The client's full address only for those who may change the
// firewall, and never when the client is who the case is about.

type Context = { params?: { id?: string } };
const NO_STORE = { "Cache-Control": "private, no-store" };

async function accessOf(request: Request) {
	const principal = await currentPrincipal(request);
	const grants = principal?.permissions ?? new Set<string>();
	const manage = !!principal && allows(grants, CASE_ACCESS.manage);
	return { clientIps: await canSeeClientIps(request), canBuild: manage, canAct: manage && !!principal && allows(grants, "collector.manage") };
}

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isCaseId(id)) return Response.json({ err: m.CASE_INVALID_ID }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const view = await attackStoryView(session.databaseConfigId, id, await accessOf(request));
		if (!view) return Response.json({ err: m.CASE_NOT_FOUND }, { status: 404, headers: NO_STORE });
		return Response.json({ data: view }, { headers: NO_STORE });
	} catch (err) {
		return failed(m.CASES_LOAD_FAILED, err);
	}
}

async function POSTHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isCaseId(id)) return Response.json({ err: m.CASE_INVALID_ID }, { status: 400 });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody<{ windowHours?: unknown }>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data;
	if (body !== null && body !== undefined && (typeof body !== "object" || Array.isArray(body))) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const windowHours = parseWindowHours(body?.windowHours);
	if (windowHours === null) return Response.json({ err: m.ATTACK_STORY_WINDOW_INVALID }, { status: 400 });
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	try {
		const refusal = await requestAttackStory(session.databaseConfigId, id, session.userId, windowHours);
		if (refusal) return Response.json({ err: refusal.err }, { status: refusal.status });
		await auditCase("cases.ai_attack_story", "security_case", id, { tenantId: session.databaseConfigId, windowHours });
		return Response.json({ data: await attackStoryView(session.databaseConfigId, id, await accessOf(request)) }, { status: 202, headers: NO_STORE });
	} catch (err) {
		return failed(m.CASE_SAVE_FAILED, err);
	}
}

export const GET = withResolvedParams(withRouteAccess("cases.read", GETHandler, { requireDbConfig: true }));
export const POST = withResolvedParams(withRouteAccess("cases.manage", POSTHandler, { requireDbConfig: true }));
