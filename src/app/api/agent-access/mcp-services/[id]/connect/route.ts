import { withRouteAccess } from "@/lib/access/route-access";
import { UserSignInError, serverOrigin, startUserSignIn } from "@/lib/platform/agent-gateway/user-oauth";
import { adminContext } from "../../../shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: per-person OAuth.
// GET /api/agent-access/mcp-services/:id/connect — send the signed-in person
// to the service's sign-in, to connect their own account. The state and PKCE
// verifier ride in an encrypted, short-lived cookie bound to this person and
// tenant; nothing is stored until the callback succeeds.

type Context = { params: { id: string } };

async function GETHandler(request: Request, { params }: Context) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const { location, cookie } = await startUserSignIn(request, ctx.tenantId, ctx.userId, params.id);
		return new Response(null, { status: 302, headers: { Location: location, "Set-Cookie": cookie, "Cache-Control": "no-store" } });
	} catch (error) {
		if (!(error instanceof UserSignInError)) throw error;
		const back = new URLSearchParams({ connectError: error.message });
		return new Response(null, { status: 302, headers: { Location: `${serverOrigin(request)}/mcp?${back}`, "Cache-Control": "no-store" } });
	}
}

export const GET = withResolvedParams(withRouteAccess("agent_access.read", GETHandler));
