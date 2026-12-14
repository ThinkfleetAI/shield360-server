import { customerByExternalId } from "@/lib/base316/api";
import { base316Config } from "@/lib/base316/config";

// SHIELD: plans — whose billing Base316's billing components would show.
//
// SubscriptionManager, PricingTable and Invoices read the signed-in person's
// own customer, which Base316 takes from their oldest Base316 organisation,
// not from the organisation open in Shield360. For anyone in more than one,
// the Billing page showed another organisation's subscription, and its Cancel
// button acted on it. Until the components can be pointed at an organisation,
// the page shows them only when the two are the same customer.

export type BillingAccount = "this-organisation" | "another-account" | "unknown";

const TIMEOUT_MS = 5_000;

/** The customer Base316's components resolve for this session, or null when it cannot be asked. */
async function sessionCustomerId(sessionToken: string): Promise<string | null | undefined> {
	const config = base316Config();
	if (!config) return undefined;
	const response = await fetch(`${config.apiUrl}/v1/me/subscription`, {
		headers: { authorization: `Bearer ${config.publishableKey}`, "x-base316-session": sessionToken },
		cache: "no-store",
		signal: AbortSignal.timeout(TIMEOUT_MS),
	});
	if (!response.ok) return undefined;
	const body = (await response.json()) as { customer?: { id?: unknown } | null };
	return typeof body.customer?.id === "string" ? body.customer.id : null;
}

/**
 * Whether Base316's billing components, for this session, would show this
 * organisation's own billing. Anything that cannot be confirmed is
 * "unknown", and the caller hides them: showing nothing is safe, showing
 * another organisation's subscription with a Cancel button is not.
 */
export async function billingAccountFor(
	organisationId: string,
	sessionToken: string | null | undefined
): Promise<BillingAccount> {
	if (!sessionToken) return "unknown";
	try {
		const [organisationCustomer, sessionCustomer] = await Promise.all([
			customerByExternalId(organisationId),
			sessionCustomerId(sessionToken),
		]);
		if (!organisationCustomer || sessionCustomer === undefined) return "unknown";
		return sessionCustomer === organisationCustomer.id ? "this-organisation" : "another-account";
	} catch {
		return "unknown";
	}
}
