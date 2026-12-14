// Whether the organisation's plan includes a feature.
//
// Self-hosted: everything is included. An enterprise running its own copy has
// bought the software; asking a licence server whether they may use a screen
// they are already hosting would be both rude and another thing to break.
//
// SaaS: the subscription provider answers. Nothing here knows about Base316 —
// the provider is wired in where the deployment is configured, so the
// self-hosted build never carries the code or the network call.

export type EntitlementProvider = {
	/** Whether this request's organisation may use the feature. */
	includes(featureId: string, request?: Request): Promise<boolean>;
};

let provider: EntitlementProvider | null = null;

/** Called once at start-up in the SaaS. Self-hosted never calls it. */
export function useEntitlementProvider(next: EntitlementProvider | null) {
	provider = next;
}

export const hasProvider = () => provider !== null;

/** Returns a response to send when the plan does not include the feature. */
export async function entitled(featureId: string, request?: Request): Promise<Response | null> {
	if (!provider) return null;
	try {
		if (await provider.includes(featureId, request)) return null;
	} catch {
		// A provider that cannot answer must not take the product down with it:
		// the plan is checked again on the next request, and the audit log
		// records what was done meanwhile.
		return null;
	}
	return Response.json(
		{ err: "This is not included in your plan.", feature: featureId, upgrade: true },
		{ status: 402 }
	);
}
