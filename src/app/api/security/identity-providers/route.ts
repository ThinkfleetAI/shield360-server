import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { malformed, NO_STORE, readJson } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { discoverIssuer } from "@/lib/security/identity-providers/discovery";
import { discoveryProblem, inputProblem, usage } from "@/lib/security/identity-providers/http";
import { CALLBACK_PATH, JWKS_PATH, LOGOUT_PATH, parseProviderInput } from "@/lib/security/identity-providers/model";
import { createProvider, DuplicateProviderError, listProviders, publicKeys, toView, TooManyProvidersError } from "@/lib/security/identity-providers/store";
import { rulesCaller } from "@/lib/security/rules/http";

export const dynamic = "force-dynamic";

// SHIELD: identity-aware access (Security → Identity providers).
// GET  /api/security/identity-providers  the current environment's providers
//      (never a client secret: only whether one is stored), how many rules
//      name each, the public keys apps verify Edge's identity assertion with,
//      and the paths Edge answers on.
// POST /api/security/identity-providers { slug, name, preset, issuer,
//      clientId, clientSecret?, scopes?, groupsClaim?, enabled? } registers a
//      provider after reading its discovery document (SSRF-safe, https only):
//      400 for bad input or a document that does not check out, 409 for a
//      slug already in use.

async function GETHandler(request: Request) {
	const [denied, caller] = await rulesCaller(request, false);
	if (denied) return denied;
	const dbId = caller.env.databaseConfigId;
	const [rows, used, keys] = await Promise.all([listProviders(dbId), usage(dbId), publicKeys(dbId)]);
	return Response.json(
		{
			providers: rows.map((r) => toView(r, used.get(r.slug) ?? 0)),
			assertionKeys: keys.keys,
			keysRotatedAt: keys.rotatedAt,
			paths: { callback: CALLBACK_PATH, jwks: JWKS_PATH, logout: LOGOUT_PATH },
			canManage: caller.canManage,
		},
		{ headers: NO_STORE }
	);
}

async function POSTHandler(request: Request) {
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const input = parseProviderInput(parsed.body);
	if (!input.ok) return inputProblem(input.problem);
	const [denied, caller] = await rulesCaller(request, true);
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const found = await discoverIssuer(input.input.issuer);
	if (!found.ok) return discoveryProblem(found.problem);
	try {
		const row = await createProvider(caller.env.databaseConfigId, input.input, found.discovery, caller.userId);
		return Response.json({ provider: toView(row) }, { status: 201, headers: NO_STORE });
	} catch (err) {
		if (err instanceof DuplicateProviderError) return Response.json({ err: getMessage().IDP_DUPLICATE, problem: "duplicate" }, { status: 409, headers: NO_STORE });
		if (err instanceof TooManyProvidersError) return Response.json({ err: getMessage().IDP_TOO_MANY, problem: "too_many" }, { status: 400, headers: NO_STORE });
		throw err;
	}
}

export const GET = withCurrentOrganisationPermission("collector.read", GETHandler);
export const POST = withAudit(withCurrentOrganisationPermission("collector.manage", POSTHandler));
