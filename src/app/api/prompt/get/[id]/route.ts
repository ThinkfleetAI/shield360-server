import { getPromptDetails } from "@/lib/platform/prompt";
import { errorResponse } from "@/helpers/server/response";
import { NextRequest } from "next/server";
import { withResolvedParams } from "@/lib/next/route-params";

async function GETRoute(request: NextRequest, context: { params: { id: string } }) {
	const { searchParams } = request.nextUrl;
	const version = searchParams.get("version") || undefined;
	const { id } = context.params || {};

	const res: any = await getPromptDetails(id, { version });
	if (res?.err) return errorResponse(res.err, 404);

	return Response.json(res);
}

// SHIELD: Next.js 15/16 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
