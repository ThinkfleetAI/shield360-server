import { withResolvedParams } from "@/lib/next/route-params";
import { NO_STORE } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, notFound, securityCaller } from "@/lib/security/automation/http";
import { isSignalSource } from "@/lib/security/risk/score";

export const dynamic = "force-dynamic";

// SHIELD: risk drill-down (Security → Respond → Risk) — GET one item behind a
// risk score, down to its raw record: /items/alert|response_action|case/<id>.
// Only the caller's current environment is read (another environment's id is
// a 404). The record is masked: no credentials, and client addresses as
// networks unless the viewer may see addresses. A case shows its severity,
// status and steps; its title and text stay on the case page.

const ID = /^[A-Za-z0-9_-]{1,64}$/;

async function GETHandler(request: Request, { params }: { params: { source: string; id: string } }) {
	if (!isSignalSource(params?.source)) return badField("source");
	if (typeof params?.id !== "string" || !ID.test(params.id)) return badField("id");
	const [denied, caller] = await securityCaller(request);
	if (denied) return denied;
	const { riskItem } = await import("@/lib/security/risk/item");
	const item = await riskItem(caller.env, params.source, params.id, { canSeeAddresses: caller.canSeeAddresses });
	if (!item) return notFound();
	return Response.json({ item }, { headers: NO_STORE });
}

export const GET = withResolvedParams(withCurrentOrganisationPermission("policies.read", GETHandler));
