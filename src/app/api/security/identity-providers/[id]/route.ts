import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { malformed, NO_STORE, paramOf, readJson } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { discoverIssuer } from "@/lib/security/identity-providers/discovery";
import { discoveryProblem, inputProblem, usage } from "@/lib/security/identity-providers/http";
import { parseProviderInput } from "@/lib/security/identity-providers/model";
import { deleteProvider, getProvider, inputOf, toView, updateProvider } from "@/lib/security/identity-providers/store";
import { rulesCaller } from "@/lib/security/rules/http";

export const dynamic = "force-dynamic";

// SHIELD: identity-aware access — one identity provider of the current
// environment. PATCH changes it (fields left out keep their values; a new
// issuer is read again and needs the client secret again); DELETE removes it,
// 409 while a rule in force names it. 404 for a provider this environment
// does not have.

const ID = /^[a-z0-9]{8,40}$/;

async function idOf(context: unknown): Promise<string | null> {
	const id = await paramOf(context, "id");
	return id && ID.test(id) ? id : null;
}

const notFound = () => Response.json({ err: getMessage().IDP_NOT_FOUND }, { status: 404, headers: NO_STORE });

async function PATCHHandler(request: Request, context: unknown) {
	const id = await idOf(context);
	if (!id) return malformed();
	const parsed = await readJson(request);
	if (!parsed.ok || !parsed.body || typeof parsed.body !== "object" || Array.isArray(parsed.body)) return malformed();
	const [denied, caller] = await rulesCaller(request, true);
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const dbId = caller.env.databaseConfigId;
	const row = await getProvider(dbId, id);
	if (!row) return notFound();
	const before = inputOf(row);
	const input = parseProviderInput(parsed.body, before);
	if (!input.ok) return inputProblem(input.problem);
	let discovery = null;
	if (input.input.issuer !== before.issuer) {
		const found = await discoverIssuer(input.input.issuer);
		if (!found.ok) return discoveryProblem(found.problem);
		discovery = found.discovery;
	}
	const updated = await updateProvider(dbId, id, input.input, discovery, caller.userId);
	if (!updated) return notFound();
	return Response.json({ provider: toView(updated, (await usage(dbId)).get(updated.slug) ?? 0) }, { headers: NO_STORE });
}

async function DELETEHandler(request: Request, context: unknown) {
	const id = await idOf(context);
	if (!id) return malformed();
	const [denied, caller] = await rulesCaller(request, true);
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const dbId = caller.env.databaseConfigId;
	const row = await getProvider(dbId, id);
	if (!row) return notFound();
	const used = (await usage(dbId)).get(row.slug) ?? 0;
	if (used > 0) return Response.json({ err: getMessage().IDP_IN_USE(used), problem: "in_use", usedBy: used }, { status: 409, headers: NO_STORE });
	if (!(await deleteProvider(dbId, id))) return notFound();
	return Response.json({ deleted: true }, { headers: NO_STORE });
}

export const PATCH = withAudit(withCurrentOrganisationPermission("collector.manage", PATCHHandler));
export const DELETE = withAudit(withCurrentOrganisationPermission("collector.manage", DELETEHandler));
