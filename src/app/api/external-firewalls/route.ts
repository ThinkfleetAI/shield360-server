import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { CAPABILITIES, issuesFor, parseFirewallInput } from "@/lib/platform/external-firewalls/model";
import { callerOrganisation, canManageFirewalls, fail, FIREWALL_MANAGE, FIREWALL_READ, inputError, json, readJson } from "@/lib/platform/external-firewalls/routes";
import { createFirewall, firewallViews, foreignEnvironments, organisationEnvironments, TooManyFirewallsError } from "@/lib/platform/external-firewalls/store";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/external-firewalls — the organization's attached firewalls,
// their problems ranked by severity, and the environments they can serve.
// POST — attach one. The secret goes in once and is never returned.

async function GETHandler(request: Request) {
	const caller = await callerOrganisation(request);
	if (caller instanceof Response) return caller;
	const [firewalls, environments, canManage] = await Promise.all([firewallViews(caller.organisationId), organisationEnvironments(caller.organisationId), canManageFirewalls(request)]);
	return json({
		firewalls,
		issues: issuesFor(firewalls),
		environments,
		canManage,
		capabilities: CAPABILITIES,
		// The AWS principal customers trust in their role (Shield360's own role).
		awsPrincipalArn: process.env.SHIELD360_FIREWALL_AWS_PRINCIPAL_ARN || null,
	});
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const caller = await callerOrganisation(request);
	if (caller instanceof Response) return caller;
	const parsed = await readJson(request);
	if (!parsed.ok) return parsed.response;
	const input = parseFirewallInput(parsed.body);
	if (!input.ok) return inputError(input.error);
	if ((await foreignEnvironments(caller.organisationId, input.value.environmentIds)).length) return fail(m.EXTFW_FOREIGN_ENVIRONMENT, 400, { field: "environmentIds" });
	try {
		const row = await createFirewall(caller.organisationId, input.value, caller.userId);
		await recordAuditEvent({
			action: "external_firewall.create",
			targetType: "external_firewall",
			targetId: row.id,
			metadata: { provider: row.provider, name: row.name, environments: input.value.environmentIds.length },
		}).catch(() => undefined);
		const [view] = await firewallViews(caller.organisationId, [row]);
		return json({ firewall: view }, 201);
	} catch (error) {
		if (error instanceof TooManyFirewallsError) return fail(m.EXTFW_TOO_MANY, 409);
		throw error;
	}
}

export const GET = withRouteAccess(FIREWALL_READ, GETHandler, { organisationWide: true });
export const POST = withAudit(withRouteAccess(FIREWALL_MANAGE, POSTHandler, { organisationWide: true }));
