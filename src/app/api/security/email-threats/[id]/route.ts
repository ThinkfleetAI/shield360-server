import { recordAuditEvent } from "@/lib/audit/route";
import { withResolvedParams } from "@/lib/next/route-params";
import { NO_STORE } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, notFound, securityCaller } from "@/lib/security/automation/http";
import { emailThreatDetail } from "@/lib/security/email-safety/threats";

export const dynamic = "force-dynamic";

// SHIELD: email safety screen — GET one kept email down to its raw record:
// verdict, reasons, link analysis, campaign, the case it opened, the stored
// record. Only the caller's current environment is read (another
// environment's id is a 404). The subject and sender (kept only when the
// organization opted in, encrypted) are shown only with ?reveal=1 to a viewer
// allowed to see addresses; every reveal is audited, without the values.

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** SHIELD: email connectors — whether the caller may quarantine, release, tag or mark safe (collector.manage in the organization); presentation only, the actions route checks again. */
async function canAct(request: Request): Promise<boolean> {
	const { allows, currentPrincipal } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal(request).catch(() => null);
	return !!principal && !principal.auditor && allows(principal.organisationPermissions ?? principal.permissions, "collector.manage");
}

async function GETHandler(request: Request, { params }: { params: { id: string } }) {
	if (typeof params?.id !== "string" || !ID.test(params.id)) return badField("id");
	const [denied, caller] = await securityCaller(request);
	if (denied) return denied;
	const wantsReveal = new URL(request.url).searchParams.get("reveal") === "1";
	const reveal = wantsReveal && caller.canSeeAddresses;
	const detail = await emailThreatDetail(caller.env.databaseConfigId, params.id, { reveal });
	if (!detail) return notFound();
	// SHIELD: email connectors — the masked body (opt-in, encrypted) is revealed and audited the same way.
	const shown = [...(detail.details.state === "shown" ? ["subject", "sender"] : []), ...(detail.body.state === "shown" ? ["body"] : [])];
	if (reveal && shown.length) {
		await recordAuditEvent({ action: "email_safety.threat.reveal", targetType: "email_threat", targetId: params.id, metadata: { fields: shown.join(",") } }).catch(() => undefined);
	}
	return Response.json({ ...detail, canReveal: caller.canSeeAddresses, canAct: await canAct(request) }, { headers: NO_STORE });
}

export const GET = withResolvedParams(withCurrentOrganisationPermission("policies.read", GETHandler));
