import { base316Config, usesBase316 } from "@/lib/base316/config";

// Giving an organisation somewhere to be billed.
//
// An entitlement check asks Base316 about a customer by `externalId`, and we
// use the Shield360 organisation id for that — Base316 stores it as "the id
// this account has in the customer's own system", so neither side needs a
// mapping table and nothing has to be stored here.
//
// That only works if the customer exists. Creating an organisation in the
// cloud edition therefore creates one, once.

const TIMEOUT_MS = 5_000;

/**
 * Create the Base316 customer for an organisation.
 *
 * Never throws: an organisation that exists without a billing record is a
 * problem for invoicing, not a reason to fail the person creating it. The
 * entitlement check treats an unknown customer as "could not answer", so the
 * organisation keeps working while this is put right.
 *
 * Returns whether Base316 now holds a customer for this organisation.
 */
export async function ensureCustomer(organisation: {
	id: string;
	name: string;
	email?: string | null;
}): Promise<boolean> {
	if (!usesBase316()) return false;

	const { apiUrl, secretKey } = base316Config();
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

	try {
		const response = await fetch(`${apiUrl}/v1/customers`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				authorization: `Bearer ${secretKey}`,
			},
			body: JSON.stringify({
				externalId: organisation.id,
				name: organisation.name,
				...(organisation.email ? { email: organisation.email } : {}),
			}),
			signal: controller.signal,
		});

		if (response.ok) return true;

		// 409 is the good outcome on a retry: somebody already made it, which is
		// exactly the state we wanted.
		if (response.status === 409) return true;

		console.error(
			`Base316 customer for organization ${organisation.id} was not created: HTTP ${response.status}`
		);
		return false;
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		console.error(`Base316 customer for organization ${organisation.id} failed: ${why}`);
		return false;
	} finally {
		clearTimeout(timer);
	}
}
