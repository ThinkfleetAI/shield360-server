import { createHash } from "crypto";

// Comparing a run with the one before it.
//
// A test is known across runs by its description and inputs, so editing a
// suite's other tests does not disturb it. A regression is a test that passed
// last time and does not now; a test that is new, or that failed both times,
// is not one.

export type Outcome = "pass" | "fail" | "error";

function stable(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
	if (value && typeof value === "object") {
		return `{${Object.keys(value as Record<string, unknown>)
			.sort()
			.map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`)
			.join(",")}}`;
	}
	return JSON.stringify(value ?? null);
}

export function testKey(description: string, vars: Record<string, unknown>): string {
	return createHash("sha256").update(`${description}\n${stable(vars)}`).digest("hex").slice(0, 24);
}

/** Keys for a run's results, made unique when two tests share description and inputs. */
export function testKeys(results: { description: string; vars: Record<string, unknown> }[]): string[] {
	const seen = new Map<string, number>();
	return results.map((result) => {
		const base = testKey(result.description, result.vars);
		const count = (seen.get(base) || 0) + 1;
		seen.set(base, count);
		return count === 1 ? base : `${base}#${count}`;
	});
}

export type Compared = { testKey: string; description: string };

export function regressions(
	previous: { testKey: string; outcome: string }[] | null,
	current: { testKey: string; outcome: string; description: string }[]
): Compared[] {
	if (!previous) return [];
	const passedBefore = new Set(previous.filter((r) => r.outcome === "pass").map((r) => r.testKey));
	return current
		.filter((r) => r.outcome !== "pass" && passedBefore.has(r.testKey))
		.map((r) => ({ testKey: r.testKey, description: r.description }));
}

/** pass, fail or error, as promptfoo reports it (failureReason 2 is an error). */
export function outcomeOf(result: { pass: boolean; failureReason: number | null; error: string | null; assertions: unknown[] }): Outcome {
	if (result.pass) return "pass";
	if (result.failureReason === 2 || (result.error && result.assertions.length === 0)) return "error";
	return "fail";
}
