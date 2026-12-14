import { withRouteAccess } from "@/lib/access/route-access";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { clientSecretOf, refreshCatalog } from "@/lib/platform/agent-gateway/resources";
import { clearUserOAuthCookie, finishUserSignIn, serverOrigin, UserSignInError } from "@/lib/platform/agent-gateway/user-oauth";
import { adminContext } from "../../shared";

export const dynamic = "force-dynamic";

// SHIELD: per-person OAuth.
// GET /api/agent-access/oauth/callback — where a service returns a person
// after they connect their own account. Completes only the sign-in this same
// person started in this tenant, then reads the service's tools with the new
// connection. Back to the MCP page either way.

async function GETHandler(request: Request) {
	const back = (query: Record<string, string>) =>
		new Response(null, {
			status: 302,
			headers: {
				Location: `${serverOrigin(request)}/mcp?${new URLSearchParams(query)}`,
				"Set-Cookie": clearUserOAuthCookie,
				"Cache-Control": "no-store",
			},
		});
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const done = await finishUserSignIn(request, ctx.userId, ctx.tenantId, clientSecretOf);
		// A service whose tools could not be read before anyone connected can be read now.
		await refreshCatalog(ctx.tenantId, done.resourceId, undefined, ctx.userId);
		return back({ connected: done.name });
	} catch (error) {
		if (error instanceof UserSignInError) return back({ connectError: error.message });
		throw error;
	}
}

// SHIELD: demo — refused in the read-only demo organisation: this handler stores a connection (lib/demo/read-only.ts).
export const GET = withRouteAccess("agent_access.read", withDemoReadOnly(GETHandler, { allMethods: true }));
