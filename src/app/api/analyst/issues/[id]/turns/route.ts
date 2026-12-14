import { withRouteAccess } from "@/lib/access/route-access";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { withResolvedParams } from "@/lib/next/route-params";
import { handleFollowUp } from "@/lib/platform/analyst/issue/server";

export const dynamic = "force-dynamic";

// SHIELD: Investigate an issue — POST /api/analyst/issues/[id]/turns { question, scope? }: a follow-up question in the same thread.

type Context = { params: { id: string } };

async function POSTHandler(request: Request, context: Context) {
	return handleFollowUp(request, String(context?.params?.id ?? ""));
}

export const POST = withResolvedParams(withRouteAccess("analyst.manage", withDemoReadOnly(POSTHandler, { ai: true }), { requireDbConfig: true }));
