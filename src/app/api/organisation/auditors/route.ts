import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { AuditorError, auditorEnvironments, inviteAuditor, listAuditors } from "@/lib/auditor/invite";
import { AUDITOR_MAX_ACTIVE, AUDITOR_MAX_DAYS, latestAuditorExpiry, parseAuditorInvite } from "@/lib/auditor/policy";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: auditor access.
//
// GET  /api/organisation/auditors
//   The caller's current organisation's Auditors and pending Auditor
//   invitations (status active, expired or pending, expiry, environment), and
//   the environments one may be given.
// POST /api/organisation/auditors
//   { email, databaseConfigId, expiresOn: "yyyy-mm-dd" } — invite an Auditor
//   to read one environment's compliance evidence until the end of that UTC
//   day (required, at most AUDITOR_MAX_DAYS away). The environment must be
//   the organisation's. Somebody with an account is added at once.
//
// The organisation is always the caller's current one. Both need Manage
// members, answered by the organisation role alone.

async function organisationOf(request: Request): Promise<[Response, null] | [null, { organisationId: string; userId: string }]> {
	const principal = await currentPrincipal(request);
	if (!principal?.organisationId) return [Response.json({ err: getMessage().NOT_ORGANISATION_MEMBER }, { status: 403 }), null];
	return [null, { organisationId: principal.organisationId, userId: principal.userId }];
}

async function GETHandler(request: Request) {
	const [denied, caller] = await organisationOf(request);
	if (denied) return denied;
	try {
		const now = new Date();
		const [auditors, environments] = await Promise.all([listAuditors(caller.organisationId, now), auditorEnvironments(caller.organisationId)]);
		return Response.json({
			data: {
				auditors,
				environments,
				maxDays: AUDITOR_MAX_DAYS,
				maxActive: AUDITOR_MAX_ACTIVE,
				latestExpiry: latestAuditorExpiry(now).toISOString().slice(0, 10),
			},
		});
	} catch (err) {
		consoleLog(`Auditors could not be listed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, invite] = parseAuditorInvite(parsed.data);
	if (parseErr || !invite) return Response.json({ err: parseErr }, { status: 400 });
	const [denied, caller] = await organisationOf(request);
	if (denied) return denied;
	try {
		const result = await inviteAuditor(caller.organisationId, caller.userId, invite);
		// The environment and expiry, not the address: the membership or
		// invitation id names who, and the audit log outlives the invitation.
		await recordAuditEvent({
			action: "auditor.invite",
			category: "change",
			targetType: "auditor_access",
			targetId: result.id,
			metadata: {
				tenantId: result.databaseConfigId,
				projectId: result.projectId,
				expiresAt: result.expiresAt,
				added: result.added,
			},
		});
		return Response.json({ data: result }, { status: 201 });
	} catch (err) {
		if (err instanceof AuditorError) return Response.json({ err: err.message }, { status: err.status });
		consoleLog(`Auditor could not be invited: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("organisation.members", GETHandler, { organisationWide: true });
export const POST = withRouteAccess("organisation.members", POSTHandler, { organisationWide: true });
