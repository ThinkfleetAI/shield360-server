// SHIELD: our networks — who may change the organization's named networks:
// the same permission as the response rules' allow list (collector.manage).
// Reading them needs only the live map's own permission. Not knowing is not
// permission: a failed lookup may change nothing.

export const NETWORK_MANAGE_PERMISSION = "collector.manage";

export async function ourNetworksCan(request: Request): Promise<{ manage: boolean }> {
	try {
		const { allows, currentPrincipal } = await import("@/lib/rbac/permissions");
		const principal = await currentPrincipal(request);
		return { manage: !!principal?.permissions && allows(principal.permissions, NETWORK_MANAGE_PERMISSION) };
	} catch {
		return { manage: false };
	}
}
