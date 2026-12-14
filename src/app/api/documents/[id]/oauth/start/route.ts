import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { OneNoteSignInError, startOneNoteSignIn } from "@/lib/platform/connectors/documents/onenote-oauth";
import { adminContext } from "../../../../agent-access/shared";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET /api/documents/:id/oauth/start — send the admin to Microsoft to sign in
// the OneNote connector (a browser navigation, not a fetch).

async function GETHandler(request: Request, { params }: { params: { id: string } }) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const { location, cookie } = await startOneNoteSignIn(request, ctx.tenantId, ctx.userId, decodeURIComponent(params.id));
		return new Response(null, { status: 302, headers: { Location: location, "Set-Cookie": cookie, "Cache-Control": "no-store" } });
	} catch (error) {
		if (error instanceof OneNoteSignInError) return Response.json({ err: error.message }, { status: 400 });
		throw error;
	}
}

// SHIELD: demo — refused in the read-only demo organisation, reads included: this handler changes something (lib/demo/read-only.ts).
export const GET = withResolvedParams(withCurrentOrganisationPermission("agent_access:write", withDemoReadOnly(GETHandler, { allMethods: true })));
