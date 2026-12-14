import { base316Config, usesBase316 } from "@/lib/base316/config";
import { effectivePlanOf, liveSaasTier, resolvePlanRecord } from "@/lib/base316/plan-record";
import { planIncludes, saasCatalogOf, soldFeature } from "@/lib/base316/plans";

// Whether the organisation's plan includes a feature: the local plan record
// first, Base316 when the record is missing or the feature is not ours.
//
// Only the cloud edition ever gets here. A self-hosted deployment registers no
// provider at all, so `entitled()` returns null and everything is included —
// an enterprise running its own copy has bought the software already.
//
// Two rules this code exists to keep:
//
// **Base316's own answer is never cached.** The local record is cached for
// thirty seconds per pod and cleared the moment a webhook changes it; a call
// to `access/check` (the fallback) asks every time.
//
// **A failure of `access/check` allows.** If Base316 is slow or down we do not know whether the
// plan includes the feature, and the two ways of being wrong are not equal:
// refusing locks a paying customer out of something they bought, over a
// billing lookup that has nothing to do with their request. Allowing risks
// giving away a feature for the length of an outage. We take the second, and
// say so in the log so it is visible rather than silent.

/** Short: this sits in front of a page load, not a batch job. */
const TIMEOUT_MS = 2_000;

/**
 * Refusals that describe our configuration rather than the customer's plan.
 * They come back as a normal 200, so the status code cannot tell them apart.
 */
const UNANSWERABLE = new Set(["CUSTOMER_NOT_FOUND", "FEATURE_NOT_FOUND"]);

export type EntitlementDecision = {
	allowed: boolean;
	/** Base316's machine-readable reason when it refuses. */
	reason?: string;
};

/**
 * Ask Base316 whether one customer holds one feature.
 *
 * `externalId` is the Shield360 organisation id: Base316 stores it as the id
 * "this account has in the customer's own system", so no mapping table is
 * needed on either side.
 */
export async function checkEntitlement(
	organisationId: string,
	featureId: string
): Promise<EntitlementDecision> {
	const { apiUrl, secretKey } = base316Config();
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

	try {
		const response = await fetch(`${apiUrl}/v1/access/check`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				authorization: `Bearer ${secretKey}`,
			},
			body: JSON.stringify({ externalId: organisationId, feature: featureId }),
			signal: controller.signal,
			cache: "no-store",
		});

		if (!response.ok) {
			// A customer Base316 has never heard of is not a refusal we can act
			// on — it usually means provisioning has not caught up — so it is
			// treated like any other failure to answer.
			console.error(
				`Base316 could not answer for feature "${featureId}": HTTP ${response.status}`
			);
			return { allowed: true, reason: "CHECK_FAILED" };
		}

		const body = (await response.json()) as { allowed?: boolean; reason?: string };
		if (body.allowed === true) return { allowed: true };

		// A refusal arrives as HTTP 200, so these have to be separated by
		// reason rather than by status. Some of them are not statements about
		// the plan at all:
		//
		//   CUSTOMER_NOT_FOUND — the organisation has no billing record yet,
		//   which is a provisioning gap on our side.
		//   FEATURE_NOT_FOUND — Base316's catalogue does not carry this key,
		//   which means the two catalogues disagree.
		//
		// Neither means "the plan excludes this", and refusing on either would
		// charge a configuration mistake to the customer. They allow, loudly.
		if (UNANSWERABLE.has(body.reason || "")) {
			console.error(
				`Base316 could not decide "${featureId}": ${body.reason}. Allowing.`
			);
			return { allowed: true, reason: body.reason };
		}
		return { allowed: false, reason: body.reason };
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		console.error(`Base316 entitlement check failed for "${featureId}": ${why}`);
		return { allowed: true, reason: "CHECK_FAILED" };
	} finally {
		clearTimeout(timer);
	}
}

/**
 * Whether an organisation's plan includes a feature.
 *
 * The local plan record answers first (one cached PostgreSQL read; webhooks
 * keep it current). Base316 is asked only when the record is missing — to
 * fill it — or when the feature is not in our catalogue at all.
 *
 * When neither can answer, each feature's `whenUnknown` decides: features
 * that expose data fail closed, so an outage never reveals what a plan would
 * hide; everything else fails open, so an outage never removes protection or
 * locks a paying customer out. See lib/base316/plans.ts.
 */
export async function organisationIncludes(organisationId: string, featureId: string): Promise<boolean> {
	const feature = soldFeature(featureId);
	// SHIELD: product modules — a feature is part of a module, and the
	// organisation must hold it as well as reach the feature's tier.
	if (feature && feature.module !== "core") {
		const { holdsModule } = await import("@/lib/modules/entitlements");
		// A discovery feature also counts at the module's read-only discovery tier.
		if (!(await holdsModule(organisationId, feature.module, feature.whenUnknown, { discover: Boolean(feature.discovery) }))) return false;
	}
	try {
		const record = await resolvePlanRecord(organisationId);
		if (record) {
			// SHIELD: plans (SaaS) — a tier can grant a feature above its plan (Business: SSO).
			// SHIELD: security-first pricing — the catalog decides the tier's features.
			const included = planIncludes(effectivePlanOf(record), featureId, liveSaasTier(record), saasCatalogOf(record.base316PlanKey, record.createdAt ?? null));
			if (included !== null) return included;
		} else if (feature) {
			console.error(`Plan for ${organisationId} is unknown; "${featureId}" ${feature.whenUnknown}s.`);
			return feature.whenUnknown === "allow";
		}
	} catch (error) {
		if (feature) {
			console.error(
				`Plan check for "${featureId}" failed (${error instanceof Error ? error.message : String(error)}); it ${feature.whenUnknown}s.`
			);
			return feature.whenUnknown === "allow";
		}
	}
	// Not ours to decide: Base316's catalogue may carry it.
	return (await checkEntitlement(organisationId, featureId)).allowed;
}

/**
 * The provider `lib/rbac/entitlements` calls. Registered once at start-up, and
 * only in the cloud edition.
 */
export const base316EntitlementProvider = {
	async includes(featureId: string, request?: Request): Promise<boolean> {
		const { currentPrincipal } = await import("@/lib/rbac/permissions");
		const principal = await currentPrincipal(request);
		// No organisation means nothing to bill and nothing to check against.
		// The permission layer has already refused this case; reaching it here
		// is not a plan decision.
		if (!principal?.organisationId) return true;
		// SHIELD: demo — the demo organisation shows every feature and has no
		// billing record to ask about.
		const { isDemoOrganisationId } = await import("@/lib/demo/config");
		if (isDemoOrganisationId(principal.organisationId)) return true;
		return organisationIncludes(principal.organisationId, featureId);
	},
};

/** Wires the provider in, where this deployment is the SaaS. Otherwise a no-op. */
export async function registerEntitlements() {
	if (!usesBase316()) return false;
	// Aliased: the name reads as a React hook to the linter, and this is not
	// a component.
	const { useEntitlementProvider: setProvider } = await import(
		"@/lib/rbac/entitlements"
	);
	setProvider(base316EntitlementProvider);
	return true;
}
