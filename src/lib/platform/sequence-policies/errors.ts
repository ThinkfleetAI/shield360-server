// SHIELD: an error a sequence-policy request answers with its own status.
// Kept apart from scope.ts so the gateway and the scan, which import the
// store, do not load the session stack.

export class PolicyError extends Error {
	constructor(
		message: string,
		readonly status = 400
	) {
		super(message);
	}
}
