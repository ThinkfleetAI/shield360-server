import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { readJsonBody, withAlertScope } from "@/lib/alerts/route";
import { canManageKeys, keyInputError } from "@/lib/platform/browser-rum/routes";
import { TooManyKeys, createKey, listKeys, parseKeyInput } from "@/lib/platform/browser-rum/store";

export const dynamic = "force-dynamic";

// SHIELD: browser monitoring (RUM) — the public browser keys of the caller's
// current environment. Keys are credentials (public ones), so the API key
// permissions apply, and every change is audited.
// GET  — the keys, and whether the caller may change them.
// POST { name, origins, queryParams? } — a new key.

async function GETHandler(request: Request) {
	const canManage = await canManageKeys(request);
	return withAlertScope(request, async (scope) => ({ keys: await listKeys(scope), canManage }));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	const input = parseKeyInput(body);
	if ("error" in input) return keyInputError(input.error);
	try {
		return await withAlertScope(request, (scope) => createKey(scope, input), 201);
	} catch (err) {
		if (err instanceof TooManyKeys) return Response.json({ err: getMessage().BROWSER_KEY_LIMIT }, { status: 409 });
		throw err;
	}
}

export const GET = withRouteAccess("api_key.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("api_key.create", withAudit(POSTHandler), { requireDbConfig: true });
