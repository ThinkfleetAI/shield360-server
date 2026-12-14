import getMessage from "@/constants/messages";
import { admitPortal } from "@/lib/portal/access";
import { auditPortal } from "@/lib/portal/audit";
import { listDeployments, parseRegisterInput, registerDeployment } from "@/lib/portal/deployments";
import { portalError, portalJson, readJsonObject } from "@/lib/portal/http";

export const dynamic = "force-dynamic";

// SHIELD: customer portal — the customer's registered installs.
// GET  /api/portal/deployments
// POST /api/portal/deployments { deploymentId, name, environment? }
// Owners and members alike. Registration needs an active entitlement and
// stays within its maxDeployments.

export async function GET(request: Request) {
	const [refused, principal] = await admitPortal(request);
	if (refused) return refused;
	try {
		return portalJson({ data: await listDeployments(principal.customer.id) });
	} catch {
		return portalError(getMessage().PORTAL_LOAD_FAILED, 500);
	}
}

export async function POST(request: Request) {
	const [refused, principal] = await admitPortal(request);
	if (refused) return refused;
	const m = getMessage();
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	const [error, input] = parseRegisterInput(body);
	if (error || !input) return portalError(error as string, 400);
	const outcome = await registerDeployment(principal.customer.id, input, principal.user.id);
	if (!outcome.ok) {
		if (outcome.reason === "duplicate") return portalError(m.PORTAL_DEPLOYMENT_DUPLICATE, 409);
		if (outcome.reason === "limit_reached") return portalError(m.PORTAL_DEPLOYMENT_LIMIT, 409);
		return portalError(m.PORTAL_ENTITLEMENT_INACTIVE, 403);
	}
	await auditPortal(request, principal, {
		action: "portal.deployment.register",
		targetType: "portal_deployment",
		targetId: outcome.deployment.id,
		metadata: { deploymentId: outcome.deployment.deploymentId, name: outcome.deployment.name, environment: outcome.deployment.environment },
	});
	return portalJson({ data: outcome.deployment }, 201);
}
