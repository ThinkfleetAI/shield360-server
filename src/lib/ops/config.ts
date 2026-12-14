import { consoleUrlOf } from "@/lib/managed/relay/protocol";

// SHIELD: operator console — its settings. The console is the provider's own
// deployment of the same image, with its own Postgres: it never reads a
// customer's database, only what customers' relays send it.
//
//   SHIELD360_OPS_CONSOLE=1          turns it on (off: every /ops page and
//                                    /api/ops route is a 404)
//   SHIELD360_OPS_PUBLIC_URL         the address customers' relays post to,
//                                    written into connection strings (https)
//   SHIELD360_OPS_PROVIDER_KEY       which provider this console is (default
//                                    shield360); its staff sign in with an
//                                    address at that provider's domains
//   SHIELD360_OPS_STAFF              optional: only these addresses
//   SHIELD360_OPS_ADMINS             who may add customers, issue connection
//                                    strings and disable customers
//   SHIELD360_OPS_MFA_ACR            optional: acr values that prove MFA
//   SHIELD360_OPS_TRUST_IDP_MFA=1    the provider's identity provider enforces
//                                    MFA on every sign-in but does not say so
//                                    in the token (amr): accept any sign-in
//                                    through it (never a password)

type Env = Record<string, string | undefined>;

const on = (value: string | undefined) => ["1", "true", "on", "yes"].includes((value || "").trim().toLowerCase());

export const opsConsoleEnabled = (env: Env = process.env) => on(env.SHIELD360_OPS_CONSOLE);
export const opsTrustIdpMfa = (env: Env = process.env) => on(env.SHIELD360_OPS_TRUST_IDP_MFA);
export const opsProviderKey = (env: Env = process.env) => (env.SHIELD360_OPS_PROVIDER_KEY || "").trim() || "shield360";

const EMAIL = /^[^\s@,]{1,64}@[^\s@,]{1,190}$/;

export function emailList(value: string | undefined): string[] {
	return Array.from(
		new Set(
			(value || "")
				.split(",")
				.map((e) => e.trim().toLowerCase())
				.filter((e) => EMAIL.test(e))
		)
	);
}

export const opsStaffList = (env: Env = process.env) => emailList(env.SHIELD360_OPS_STAFF);
export const opsAdminList = (env: Env = process.env) => emailList(env.SHIELD360_OPS_ADMINS);
export const opsMfaAcr = (env: Env = process.env) =>
	(env.SHIELD360_OPS_MFA_ACR || "")
		.split(",")
		.map((v) => v.trim())
		.filter(Boolean);

/** Where customers' relays reach this console; null when it is not set to an https address. */
export function opsPublicUrl(env: Env = process.env): string | null {
	const url = consoleUrlOf(env.SHIELD360_OPS_PUBLIC_URL || env.NEXTAUTH_URL || "");
	return url ? url.toString().replace(/\/+$/, "") : null;
}
