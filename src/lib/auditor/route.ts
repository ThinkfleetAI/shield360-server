import getMessage from "@/constants/messages";

// SHIELD: auditor access — for a route an Auditor's permissions reach but
// whose answer names people or machines or carries spend (the AI inventory's
// asset page and export). The session allowlist already keeps an Auditor's
// browser away from them (policy.ts); this refuses them on the route as well,
// whatever reached it.

export async function refuseAuditor(request: Request): Promise<Response | null> {
	const { currentPrincipal } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal(request).catch(() => null);
	return principal?.auditor ? Response.json({ err: getMessage().AUDITOR_NOT_ALLOWED }, { status: 403 }) : null;
}
