import getMessage from "@/constants/messages";
import { withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { revealIdentifier } from "@/lib/platform/ai-accounts/read";
import { entitled } from "@/lib/rbac/entitlements";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: AI account identity — the audited reveal.
//
// POST /api/visibility/ai-accounts/reveal  { id }
//
// The full email (or GitHub login) of one AI account reading, where the
// organisation keeps it in full. Requires "Reveal personal AI account emails"
// (administrators and compliance officers) and the plan that includes
// revealing sensitive values. Every call is recorded in the audit log with the
// reading's id — never the email — whatever its outcome.

const ID = /^[a-z0-9]{20,40}$/;
const NO_STORE = { "Cache-Control": "no-store" };

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody<{ id?: unknown }>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const id = typeof parsed.data?.id === "string" ? parsed.data.id : "";
	if (!ID.test(id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });

	const notEntitled = await entitled("sensitive_value_reveal", request);
	if (notEntitled) return notEntitled;

	const [err, tenantId] = await resolveCollectorTenant(request);
	if (err || !tenantId) {
		return Response.json({ err: err || m.DATABASE_CONFIG_NOT_FOUND }, { status: err === "Unauthorized" ? 401 : 403 });
	}
	const found = await revealIdentifier(tenantId, id);
	if (!found.found) return Response.json({ err: m.AI_ACCOUNTS_NOT_FOUND }, { status: 404 });
	if (!found.value) return Response.json({ err: m.AI_ACCOUNTS_NOT_KEPT }, { status: 409 });
	return Response.json({ data: { id, value: found.value } }, { headers: NO_STORE });
}

export const POST = withAccessLog(
	"ai-accounts.identifier.reveal",
	withRouteAccess("ai_accounts.reveal", POSTHandler, { requireDbConfig: true }),
	(body) => ({ targetType: "ai-account-identity", targetId: typeof body.id === "string" ? body.id.slice(0, 64) : undefined })
);
