import getMessage from "@/constants/messages";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { malformed, NO_STORE, readJson } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, securityCaller } from "@/lib/security/automation/http";
import { parseManualInput } from "@/lib/security/threat-intel/parse";
import { isIndicatorType, THREAT_INTEL_LIMITS } from "@/lib/security/threat-intel/shared";
import { addManualIndicators, searchIndicators } from "@/lib/security/threat-intel/store";

export const dynamic = "force-dynamic";

const SOURCE = /^(manual|[A-Za-z0-9_-]{1,64})$/;

// SHIELD: threat intel — GET searches live indicators (?q=, ?type=,
// ?source=manual|<feed id>, ?expiring=1, ?edge=1); POST adds a manual list { values, type?,
// confidence?, description?, expiresInDays? }: each value is normalised, and
// one that is not a well-formed indicator is reported back, never stored.

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	const q = (params.get("q") || "").trim();
	if (q.length > 200) return badField("q");
	const type = params.get("type") || undefined;
	if (type && !isIndicatorType(type)) return badField("type");
	const source = params.get("source") || undefined;
	if (source && !SOURCE.test(source)) return badField("source");
	const [denied, caller] = await securityCaller(request);
	if (denied) return denied;
	const expiring = params.get("expiring") === "1";
	const edge = params.get("edge") === "1";
	return Response.json({ items: await searchIndicators(caller.env.databaseConfigId, { q, type: type as never, source, expiring, edge }) }, { headers: NO_STORE });
}

async function POSTHandler(request: Request) {
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const input = parseManualInput(parsed.body);
	if (!input.ok) return badField(input.field);
	const [denied, caller] = await securityCaller(request, "manage");
	if (denied) return denied;
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const result = await addManualIndicators(caller.env.databaseConfigId, caller.userId, input.value);
	if (result === "full") return Response.json({ err: getMessage().TI_TOO_MANY_MANUAL(THREAT_INTEL_LIMITS.manualPerEnvironment) }, { status: 409, headers: NO_STORE });
	await recordAuditEvent({
		action: "threat_intel.indicators.add",
		targetType: "environment",
		targetId: caller.env.databaseConfigId,
		metadata: { tenantId: caller.env.databaseConfigId, added: input.value.indicators.length, rejected: input.value.rejected.length, confidence: input.value.confidence },
	}).catch(() => undefined);
	return Response.json({ added: input.value.indicators.length, rejected: input.value.rejected }, { status: 201, headers: NO_STORE });
}

export const GET = withCurrentOrganisationPermission("policies.read", GETHandler);
export const POST = withAudit(withCurrentOrganisationPermission("policies.manage", POSTHandler));
