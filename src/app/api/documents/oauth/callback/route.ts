import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import {
	OneNoteSignInError,
	clearOneNoteCookie,
	finishOneNoteSignIn,
	serverOrigin,
} from "@/lib/platform/connectors/documents/onenote-oauth";
import { adminContext } from "../../../agent-access/shared";
import { withDemoReadOnly } from "@/lib/demo/read-only";

export const dynamic = "force-dynamic";

// GET /api/documents/oauth/callback — where Microsoft returns the admin after
// signing in a OneNote connector. Back to the Documents page either way.

async function GETHandler(request: Request) {
	const back = (query: Record<string, string>) =>
		new Response(null, {
			status: 302,
			headers: {
				Location: `${serverOrigin(request)}/documents?${new URLSearchParams(query)}`,
				"Set-Cookie": clearOneNoteCookie,
				"Cache-Control": "no-store",
			},
		});
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		return back({ signedIn: await finishOneNoteSignIn(request, ctx.userId, ctx.tenantId) });
	} catch (error) {
		if (error instanceof OneNoteSignInError) return back({ signInError: error.message });
		throw error;
	}
}

// SHIELD: demo — refused in the read-only demo organisation, reads included: this handler changes something (lib/demo/read-only.ts).
export const GET = withCurrentOrganisationPermission("agent_access:write", withDemoReadOnly(GETHandler, { allMethods: true }));
