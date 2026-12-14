import { malformed, NO_STORE, readJson } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, securityCaller } from "@/lib/security/automation/http";
import { lookupValues } from "@/lib/security/threat-intel/store";

export const dynamic = "force-dynamic";

// SHIELD: threat intel — POST { values: string[] } says what the
// environment's live indicators know about each value (an address, a
// network, a domain, a URL, a hash): a read, so policies.read. At most 50.

async function POSTHandler(request: Request) {
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const body = parsed.body as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body)) return malformed();
	const values = body.values;
	if (!Array.isArray(values) || !values.length || values.length > 50 || values.some((v) => typeof v !== "string" || !v.trim() || v.length > 2048)) return badField("values");
	const [denied, caller] = await securityCaller(request);
	if (denied) return denied;
	const results = await lookupValues(caller.env.databaseConfigId, values as string[]);
	return Response.json({ results: results.map((r) => ({ value: r.value, matches: r.matches.map((i) => ({ id: i.id, type: i.type, value: i.value, confidence: i.confidence, source: i.source })) })) }, { headers: NO_STORE });
}

export const POST = withCurrentOrganisationPermission("policies.read", POSTHandler);
