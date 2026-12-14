import { withRouteAccess } from "@/lib/access/route-access";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { withResolvedParams } from "@/lib/next/route-params";
import { handleDelete, handleGet, handleShare } from "@/lib/platform/analyst/issue/server";

export const dynamic = "force-dynamic";

// SHIELD: Investigate an issue — one investigation.
// GET    its turns, live progress, answers and evidence (the asker, or anyone it is shared with whose role reads what it read)
// PATCH  { shared } — share with the project or stop (the asker)
// DELETE remove it (the asker)

type Context = { params: { id: string } };
const idOf = (context: Context) => String(context?.params?.id ?? "");

async function GETHandler(request: Request, context: Context) {
	return handleGet(request, idOf(context));
}
async function PATCHHandler(request: Request, context: Context) {
	return handleShare(request, idOf(context));
}
async function DELETEHandler(request: Request, context: Context) {
	return handleDelete(request, idOf(context));
}

export const GET = withResolvedParams(withRouteAccess("analyst.read", GETHandler, { requireDbConfig: true }));
export const PATCH = withResolvedParams(withRouteAccess("analyst.manage", withDemoReadOnly(PATCHHandler), { requireDbConfig: true }));
export const DELETE = withResolvedParams(withRouteAccess("analyst.manage", withDemoReadOnly(DELETEHandler), { requireDbConfig: true }));
