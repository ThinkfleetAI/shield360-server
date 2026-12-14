import getMessage from "@/constants/messages";
import { admitPortal } from "@/lib/portal/access";
import { auditPortal } from "@/lib/portal/audit";
import { currentEntitlement } from "@/lib/portal/entitlement";
import { portalError, portalJson } from "@/lib/portal/http";
import { registryLogin, registryLoginState, RegistryUnavailableError } from "@/lib/portal/registry";
import { getLimiter } from "@/lib/ratelimit/limiter";

export const dynamic = "force-dynamic";

// SHIELD: customer portal — POST /api/portal/registry-login: a docker login
// for the self-hosted image registry, valid about 12 hours.
//
// Only with an active entitlement that includes registry access, and only
// when the pull role is configured. The credential comes from the pull-only
// role (lib/portal/registry.ts), never the app's own AWS identity. Every
// issuance is audited by who, which customer and when it expires — never
// the password or the command.

const PER_HOUR = 30;

export async function POST(request: Request) {
	const [refused, principal] = await admitPortal(request);
	if (refused) return refused;
	const m = getMessage();
	const entitlement = await currentEntitlement(principal.customer.id).catch(() => null);
	const state = registryLoginState(entitlement);
	if (state !== "available") {
		await auditPortal(request, principal, { action: "portal.registry_login.issue", outcome: "denied", targetType: "registry", metadata: { reason: state } });
		return portalError(m.PORTAL_REGISTRY_REFUSED(state), state === "not_configured" ? 503 : 403);
	}
	const limited = await getLimiter().consume(`portal:registry:${principal.user.id}`, PER_HOUR, 60 * 60 * 1000);
	if (!limited.allowed) return portalError(m.PORTAL_RATE_LIMITED, 429);
	try {
		const login = await registryLogin(principal.customer.slug);
		await auditPortal(request, principal, {
			action: "portal.registry_login.issue",
			targetType: "registry",
			targetId: login.registry,
			metadata: { expiresAt: login.expiresAt },
		});
		return portalJson({ data: login });
	} catch (error) {
		await auditPortal(request, principal, { action: "portal.registry_login.issue", outcome: "failed", targetType: "registry" });
		return portalError(error instanceof RegistryUnavailableError ? m.PORTAL_REGISTRY_UNAVAILABLE : m.PORTAL_LOAD_FAILED, 503);
	}
}
