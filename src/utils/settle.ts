/**
 * `[error, result]` for a promise, keeping the thrown value as it was.
 *
 * `asaw` turns a rejection into `error.toString()` ("Error: …"), so a caller
 * that compares the message with a known one (to answer 404 for "not found")
 * never matches. Routes that branch on the error use this instead.
 */
export default async function settle<T>(promise: Promise<T>): Promise<[unknown, T | null]> {
	try {
		return [null, await promise];
	} catch (error) {
		return [error ?? new Error(String(error)), null];
	}
}
