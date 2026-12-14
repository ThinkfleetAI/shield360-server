// SHIELD: third-party vendor oversight — a refusal the routes answer with its
// status. Kept free of imports so routes and tests can use it without the store.

export class VendorError extends Error {
	constructor(
		message: string,
		readonly status: 400 | 403 | 404 | 409 = 400,
		readonly field?: string
	) {
		super(message);
	}
}
