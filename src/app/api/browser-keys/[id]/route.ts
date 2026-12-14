import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { AlertError } from "@/lib/alerts/scope";
import { readJsonBody, routeId, withAlertScope } from "@/lib/alerts/route";
import { isKeyId, keyInputError, keyNotFound } from "@/lib/platform/browser-rum/routes";
import { parseKeyInput, revokeKey, updateKey } from "@/lib/platform/browser-rum/store";
import getMessage from "@/constants/messages";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: browser monitoring (RUM) — one browser key of the caller's current environment.
//   PUT    { name, origins, queryParams? } replaces its settings (a live key only).
//   DELETE revokes it: the ingest refuses it from then on. The row stays for the audit trail.

type Context = { params: Promise<Record<string, string>> | Record<string, string> };

const notFound = () => new AlertError(getMessage().BROWSER_KEY_NOT_FOUND, 404);

async function PUTHandler(request: Request, context: Context) {
	const id = await routeId(context);
	if (!isKeyId(id)) return keyNotFound();
	const [bad, body] = await readJsonBody(request);
	if (bad) return bad;
	const input = parseKeyInput(body);
	if ("error" in input) return keyInputError(input.error);
	return withAlertScope(request, async (scope) => {
		const key = await updateKey(scope, id, input);
		if (!key) throw notFound();
		return key;
	});
}

async function DELETEHandler(request: Request, context: Context) {
	const id = await routeId(context);
	if (!isKeyId(id)) return keyNotFound();
	return withAlertScope(request, async (scope) => {
		const key = await revokeKey(scope, id);
		if (!key) throw notFound();
		return key;
	});
}

export const PUT = withResolvedParams(withRouteAccess("api_key.create", withAudit(PUTHandler), { requireDbConfig: true }));
export const DELETE = withResolvedParams(withRouteAccess("api_key.delete", withAudit(DELETEHandler), { requireDbConfig: true }));
