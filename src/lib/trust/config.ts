import { isCloudEdition } from "@/lib/edition";
import { isPublicKey, isSecret } from "@/lib/platform/bot-check/keys";
import { POLICY_PACKS } from "@/lib/platform/governance/policy-packs";

// SHIELD: trust center — its settings, all from the environment.
//
//   SHIELD360_TRUST_ORG_ID               the platform operator's own organization (Shield360 itself);
//                                        its compliance workspace feeds the live controls.
//   SHIELD360_TRUST_DATABASE_CONFIG_ID   optional: which of that organization's environments; it
//                                        must belong to the organization. Unset: the environment
//                                        with the newest control snapshot.
//   SHIELD360_TRUST_FRAMEWORKS           optional, comma-separated framework ids (default iso_42001).
//   SHIELD360_TRUST_BOT_CHECK_SITE_KEY   the Bot Check site (in the trust organization) that guards
//   SHIELD360_TRUST_BOT_CHECK_SECRET     the access-request form. Without both, the form is off.
//   SHIELD360_TRUST_HOST                 optional host serving the trust page at its root
//                                        (trust.shield360.ai); see lib/trust/host.ts.
//   SHIELD360_TRUST_REQUESTS_PER_IP_PER_HOUR  access requests per address (default 5).
//
// The trust center is the hosted service's own page: it exists in the cloud
// edition only. A self-hosted install answers 404.

type Env = Record<string, string | undefined>;

const ID = /^[A-Za-z0-9_-]{1,64}$/;

export const trustCenterEnabled = (): boolean => isCloudEdition();

const id = (raw: string | undefined): string | null => {
	const value = (raw || "").trim();
	return ID.test(value) ? value : null;
};

export const trustOrgId = (env: Env = process.env) => id(env.SHIELD360_TRUST_ORG_ID);
export const trustDatabaseConfigId = (env: Env = process.env) => id(env.SHIELD360_TRUST_DATABASE_CONFIG_ID);

export const DEFAULT_TRUST_FRAMEWORKS = ["iso_42001"] as const;

/** The frameworks whose controls the page shows: known packs only, in the order given. */
export function trustFrameworks(env: Env = process.env): string[] {
	const known = new Set<string>(POLICY_PACKS.map((p) => p.framework));
	const asked = (env.SHIELD360_TRUST_FRAMEWORKS || "")
		.split(",")
		.map((f) => f.trim())
		.filter((f) => known.has(f));
	return asked.length ? Array.from(new Set(asked)) : [...DEFAULT_TRUST_FRAMEWORKS];
}

export type TrustBotCheck = { siteKey: string; secret: string };

export function trustBotCheck(env: Env = process.env): TrustBotCheck | null {
	const siteKey = (env.SHIELD360_TRUST_BOT_CHECK_SITE_KEY || "").trim();
	const secret = (env.SHIELD360_TRUST_BOT_CHECK_SECRET || "").trim();
	return isPublicKey(siteKey) && isSecret(secret) ? { siteKey, secret } : null;
}

const DEFAULT_PER_HOUR = 5;

export function trustRequestsPerHour(env: Env = process.env): number {
	const n = Number(env.SHIELD360_TRUST_REQUESTS_PER_IP_PER_HOUR);
	return Number.isInteger(n) && n > 0 && n <= 100 ? n : DEFAULT_PER_HOUR;
}
