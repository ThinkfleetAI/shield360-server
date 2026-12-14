// SHIELD: feature flags — the error a flag request answers with: a message,
// its status, and for a validation error the code and path of the problem.
// Its own module, so the pure parts (parse.ts) need nothing from the session stack.

export class FlagError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly detail?: { code?: string; path?: string }
	) {
		super(message);
	}
}
