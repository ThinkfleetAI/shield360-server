// SHIELD: uptime monitoring — expected status codes ("200-299", "200,204,301"). Pure and client-safe.

/** Whether a status matches "200-299", "200,204,301" and the like. */
export function statusMatches(expected: string, status: number): boolean {
	return expected
		.split(",")
		.map((p) => p.trim())
		.filter(Boolean)
		.some((part) => {
			const range = /^(\d{3})-(\d{3})$/.exec(part);
			if (range) return status >= Number(range[1]) && status <= Number(range[2]);
			return /^\d{3}$/.test(part) && Number(part) === status;
		});
}

export const isValidExpectedStatus = (value: unknown): value is string =>
	typeof value === "string" && value.length <= 100 && /^\s*\d{3}(-\d{3})?(\s*,\s*\d{3}(-\d{3})?)*\s*$/.test(value);
