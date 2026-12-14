import { isCloudEdition } from "@/lib/edition";

// Throttles on creating organisations — the hosted SaaS's sign-up — as a
// neutral extension point. Everywhere else, creating an organisation is an
// administrator's act on their own deployment and is never throttled here.

export type OrganisationIntent = "personal" | "team";

export const isOrganisationIntent = (value: unknown): value is OrganisationIntent =>
	value === "personal" || value === "team";

/** A response refusing the creation, or null to go ahead. */
export async function refuseOrganisationSignup(input: {
	request: Request;
	intent: OrganisationIntent;
}): Promise<Response | null> {
	if (!isCloudEdition()) return null;
	const { getCurrentUser } = await import("@/lib/session");
	const user = await getCurrentUser();
	if (!user?.id) return null;
	const { hostedSignupRefusal } = await import("@/lib/base316/signup-limits");
	return hostedSignupRefusal({ ...input, userId: user.id, email: user.email });
}
