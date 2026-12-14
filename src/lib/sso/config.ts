// The enterprise identity provider, and what it is allowed to decide.
//
// A customer running Shield360 themselves points it at their own issuer —
// Entra, Okta, Ping, Keycloak. That provider says who somebody is. It does
// not say what they may do here: roles are Shield360's, and the mapping below
// is where an administrator records how one becomes the other.
//
// The cloud edition does not come through here at all. It signs people in on
// Base316's hosted pages, and its namespaces carry no SSO keys precisely so
// that there is no second door.

/**
 * `SSO_OIDC_*` are the names an enterprise configures. `BASE316_OIDC_*` is
 * still read underneath them so deployments written before the two paths were
 * separated keep working.
 */
const env = (name: string) =>
	(process.env[`SSO_OIDC_${name}`] || process.env[`BASE316_OIDC_${name}`] || "").trim();

export const ssoIssuer = () => env("ISSUER");
export const ssoClientId = () => env("CLIENT_ID");
export const ssoClientSecret = () => env("CLIENT_SECRET");

/** Whether this deployment signs people in through a customer's own provider. */
export const ssoConfigured = () => !!(ssoIssuer() && ssoClientId() && ssoClientSecret());

/**
 * The scopes asked for. `groups` is only worth requesting when a mapping
 * exists to read it with — some providers refuse an unknown scope outright,
 * so an unconfigured deployment should not ask for one it will not use.
 */
export function ssoScopes(): string {
	const configured = env("SCOPES");
	if (configured) return configured;
	return Object.keys(ssoRoleMap()).length > 0
		? "openid profile email groups"
		: "openid profile email";
}

/** The claim the provider puts a person's groups or roles in. */
export const ssoRolesClaim = () => env("ROLES_CLAIM") || "groups";

/**
 * Re-apply the mapping on every sign-in, so losing a group at the provider
 * loses the access here. Off, a role assigned in Shield360 is left alone.
 */
export const ssoSyncRolesOnLogin = () => env("SYNC_ROLES_ON_LOGIN") !== "false";

/** `{"Security Team":"compliance","Engineering":"analyst"}` */
export function ssoRoleMap(): Record<string, string> {
	const raw = env("ROLE_MAP");
	if (!raw) return {};
	try {
		const parsed = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const map: Record<string, string> = {};
		for (const [group, role] of Object.entries(parsed)) {
			if (typeof group === "string" && typeof role === "string" && group && role) {
				map[group] = role;
			}
		}
		return map;
	} catch {
		// A mapping that cannot be read must not grant the wrong role by
		// accident: nobody is mapped, and everybody falls to the default.
		console.error("SSO_OIDC_ROLE_MAP is not valid JSON; no groups will be mapped to roles.");
		return {};
	}
}

/** The groups a provider put in the token, however it spelled them. */
export function claimedGroups(claims: Record<string, unknown>, rolesClaim: string): string[] {
	const raw = claims[rolesClaim];
	if (typeof raw === "string") {
		// Some providers send one space- or comma-separated string.
		return raw.split(/[,\s]+/).map((group) => group.trim()).filter(Boolean);
	}
	if (Array.isArray(raw)) return raw.filter((g): g is string => typeof g === "string" && !!g);
	return [];
}

/**
 * The Shield360 role a person's groups map to.
 *
 * When several of their groups are mapped, the first match in the
 * configuration wins — an administrator reads the mapping top to bottom, so
 * that is the order they expect it to be applied in.
 */
export function roleKeyForGroups(groups: string[], roleMap: Record<string, string>): string | null {
	for (const [group, roleKey] of Object.entries(roleMap)) {
		if (groups.includes(group)) return roleKey;
	}
	return null;
}
