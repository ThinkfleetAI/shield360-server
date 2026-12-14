import { withRouteAccess } from "@/lib/access/route-access";
import { investigationResponse } from "@/lib/investigation/server/load";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: investigation detail pages — GET /api/investigation/case/<id>:
// one security case in the caller's environment, as its detail page shows it: the investigation template (with
// analysts' edits), the key facts, the timeline and the evidence. Read under
// the record type's own permission; a record from elsewhere is not found.

type Context = { params?: { id?: string } };

async function GETHandler(request: Request, context: Context) {
	return investigationResponse("case", request, String(context?.params?.id ?? ""));
}

export const GET = withResolvedParams(withRouteAccess("cases.read", GETHandler, { requireDbConfig: true }));
