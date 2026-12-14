import { withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { malformed, NO_STORE, readJson } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { publicKeys, rotateKeys } from "@/lib/security/identity-providers/store";
import { rulesCaller } from "@/lib/security/rules/http";

export const dynamic = "force-dynamic";

// SHIELD: identity-aware access — POST /api/security/identity-providers/keys
// { rotate: "signing" | "sessions" }. signing: a new key for Edge's identity
// assertion (the previous public key stays published for apps that cached
// it); sessions: a new session key, which signs everyone out of every app
// behind Edge sign-in. Answers with the public keys only.

async function POSTHandler(request: Request) {
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const body = parsed.body as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body) || (body.rotate !== "signing" && body.rotate !== "sessions")) return malformed();
	const [denied, caller] = await rulesCaller(request, true);
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	await rotateKeys(caller.env.databaseConfigId, body.rotate, caller.userId);
	const keys = await publicKeys(caller.env.databaseConfigId);
	return Response.json({ assertionKeys: keys.keys, keysRotatedAt: keys.rotatedAt }, { headers: NO_STORE });
}

export const POST = withAudit(withCurrentOrganisationPermission("collector.manage", POSTHandler));
