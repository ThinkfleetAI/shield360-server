import { currentPermissions } from "@/lib/rbac/permissions";

export const dynamic = "force-dynamic";

// GET /api/me/access — what the signed-in caller may do, so the screens can
// offer only what their role allows. The server decides regardless; this is
// what keeps the UI from showing a button that would be refused.

export async function GET(request: Request) {
	return Response.json({ data: await currentPermissions(request) });
}
