// SHIELD: managed services — the monitoring providers an organisation may let in.
//
// A provider is a company whose staff watch an organisation's alerts, cases
// and reports and tell it what they found. Shield360's own managed service is
// the only one today. Partners (an MSP or MSSP reselling the service) are a
// row here later, not a code change elsewhere: grants, memberships and
// findings all carry the provider's key.
//
// A provider's staff are named by email, and only addresses at the
// provider's own domains may be given its access, so a grant can never be
// used to let in somebody who is not the provider's (an organisation's own
// people are members, who hold a seat). Pure and client-safe.

export type Provider = {
	key: string;
	name: string;
	/** The email domains its staff sign in with, lower case. */
	emailDomains: string[];
};

const SHIELD360_DEFAULT_DOMAINS = ["shield360.ai", "thinkfleet.ai"];

const DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

/**
 * Domains from a comma-separated setting, lower case and well formed; the
 * defaults when the setting is unset or names none. A self-hosted customer
 * whose provider signs in with other addresses sets
 * SHIELD360_MANAGED_PROVIDER_DOMAINS.
 */
export function parseDomains(value: string | undefined, fallback: string[]): string[] {
	const domains = (value || "")
		.split(",")
		.map((d) => d.trim().toLowerCase())
		.filter((d) => DOMAIN.test(d));
	return domains.length ? Array.from(new Set(domains)) : fallback;
}

export function managedProviders(env: Record<string, string | undefined> = process.env): Provider[] {
	return [
		{
			key: "shield360",
			name: "Shield360 Managed Services",
			emailDomains: parseDomains(env.SHIELD360_MANAGED_PROVIDER_DOMAINS, SHIELD360_DEFAULT_DOMAINS),
		},
	];
}

export function managedProvider(key: unknown, env: Record<string, string | undefined> = process.env): Provider | null {
	if (typeof key !== "string") return null;
	return managedProviders(env).find((p) => p.key === key) ?? null;
}

/** Whether an address is at one of the provider's domains (exactly, not a look-alike suffix). */
export function emailBelongsToProvider(provider: Provider, email: string): boolean {
	const at = email.lastIndexOf("@");
	if (at < 1) return false;
	const domain = email.slice(at + 1).toLowerCase();
	return provider.emailDomains.includes(domain);
}
