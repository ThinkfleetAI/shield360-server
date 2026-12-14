import { SUBPROCESSORS, TRUST_POLICIES, type ComplianceKey, type ComplianceStatus, type PolicyVisibility, type SubprocessorId } from "./catalog";
import { trustBotCheck, trustCenterEnabled } from "./config";
import { NO_CONTROLS, readTrustControls, type TrustControls } from "./controls";
import { policyText, readCompliance, readPolicies } from "./store";

// SHIELD: trust center — everything the public page shows, in one read.
//
// Nothing here comes from a customer organization: the compliance statuses
// and policy states are Shield360's own rows, the controls are the trust
// organization's public columns only (controls.ts), and the subprocessors are
// the catalog. Kept for a minute in each process so the public page cannot
// be used to load the database; an administrator's change clears it here and
// reaches other pods within the minute.

export type TrustCenterData = {
	compliance: { key: ComplianceKey; status: ComplianceStatus; note: string }[];
	controls: TrustControls;
	policies: { slug: string; visibility: PolicyVisibility }[];
	subprocessors: { id: SubprocessorId; website: string }[];
	/** The Bot Check site key for the form; null when the form is off. */
	botCheckSiteKey: string | null;
};

const TTL_MS = 60_000;
let cached: { at: number; value: TrustCenterData } | null = null;

export function clearTrustCenterCache() {
	cached = null;
}

async function load(): Promise<TrustCenterData> {
	const [compliance, policies, controls] = await Promise.all([
		readCompliance(),
		readPolicies(),
		readTrustControls().catch(() => NO_CONTROLS),
	]);
	return {
		compliance: compliance.map(({ key, status, note }) => ({ key, status, note })),
		controls,
		policies: policies.map(({ slug, visibility }) => ({ slug, visibility })),
		subprocessors: SUBPROCESSORS.map(({ id, website }) => ({ id, website })),
		botCheckSiteKey: trustBotCheck()?.siteKey ?? null,
	};
}

/** The page's data, or null outside the cloud edition. */
export async function readTrustCenter(now = Date.now()): Promise<TrustCenterData | null> {
	if (!trustCenterEnabled()) return null;
	if (cached && now - cached.at < TTL_MS) return cached.value;
	const value = await load();
	cached = { at: now, value };
	return value;
}

/** The policies a visitor may ask for: approved and request-only. */
export async function requestablePolicies(): Promise<Set<string>> {
	const policies = await readPolicies();
	return new Set(policies.filter((p) => p.visibility === "request").map((p) => p.slug));
}

/** A policy's text when it is approved and public; null otherwise. */
export async function publicPolicyText(slug: string): Promise<string | null> {
	const policy = TRUST_POLICIES.find((p) => p.slug === slug);
	if (!policy || !trustCenterEnabled()) return null;
	const views = await readPolicies();
	if (views.find((v) => v.slug === slug)?.visibility !== "public") return null;
	return policyText(policy) ?? null;
}
