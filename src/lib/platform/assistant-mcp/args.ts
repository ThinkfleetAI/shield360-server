import getMessage from "@/constants/messages";

// SHIELD: Shield360 MCP server — checking a tool's arguments and keeping its
// answer small enough for an assistant's context. Pure: no database, no
// network.
//
// An argument that does not check out is the tool's own error (isError), not
// a protocol error, so the assistant reads why and can correct itself.

export class ToolError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "ToolError";
	}
}

export type Args = Record<string, unknown>;

const invalid = (field: string, hint: string) => new ToolError(getMessage().ASSISTANT_MCP_INVALID_ARGUMENT(field, hint));

/** A text argument matching `pattern`, trimmed; undefined when left out. */
export function text(args: Args, field: string, pattern: RegExp, hint: string, required = false): string | undefined {
	const value = args[field];
	if (value === undefined || value === null || value === "") {
		if (required) throw invalid(field, hint);
		return undefined;
	}
	if (typeof value !== "string") throw invalid(field, hint);
	const trimmed = value.trim();
	if (!pattern.test(trimmed)) throw invalid(field, hint);
	return trimmed;
}

/** One of `values`; `fallback` when left out. */
export function oneOf<T extends string>(args: Args, field: string, values: readonly T[], fallback: T): T {
	const value = args[field];
	if (value === undefined || value === null || value === "") return fallback;
	if (typeof value !== "string" || !(values as readonly string[]).includes(value)) throw invalid(field, `one of ${values.join(", ")}`);
	return value as T;
}

/** A whole number from `min` to `max`; `fallback` when left out. */
export function whole(args: Args, field: string, min: number, max: number, fallback: number): number {
	const value = args[field];
	if (value === undefined || value === null || value === "") return fallback;
	const n = typeof value === "string" && value.trim() ? Number(value) : value;
	if (typeof n !== "number" || !Number.isInteger(n) || n < min || n > max) throw invalid(field, `a whole number from ${min} to ${max}`);
	return n;
}

/** True or false; `fallback` when left out. */
export function flag(args: Args, field: string, fallback: boolean): boolean {
	const value = args[field];
	if (value === undefined || value === null) return fallback;
	if (typeof value !== "boolean") throw invalid(field, "true or false");
	return value;
}

/** An ISO 8601 time within the last `maxAgeMs` (and not in the future); undefined when left out. */
export function time(args: Args, field: string, now: Date, maxAgeMs: number): Date | undefined {
	const value = args[field];
	if (value === undefined || value === null || value === "") return undefined;
	if (typeof value !== "string" || value.length > 40) throw invalid(field, "an ISO 8601 time");
	const at = new Date(value);
	if (Number.isNaN(at.getTime())) throw invalid(field, "an ISO 8601 time");
	if (at.getTime() > now.getTime() + 60_000 || at.getTime() < now.getTime() - maxAgeMs) throw invalid(field, `a time within the last ${Math.round(maxAgeMs / 86_400_000)} days`);
	return at;
}

/** A list of `values` (or one of them alone); [] when left out. */
export function listOf<T extends string>(args: Args, field: string, values: readonly T[], max: number): T[] {
	const value = args[field];
	if (value === undefined || value === null || value === "") return [];
	const list = Array.isArray(value) ? value : [value];
	if (list.length > max || !list.every((v) => typeof v === "string" && (values as readonly string[]).includes(v))) throw invalid(field, `a list of ${values.join(", ")}`);
	return Array.from(new Set(list as T[]));
}

// ------------------------------------------------------------------ shaping

/** A number rounded to `digits` places; null stays null. */
export function round(value: number | null | undefined, digits = 4): number | null {
	if (value === null || value === undefined || !Number.isFinite(value)) return null;
	const f = 10 ** digits;
	return Math.round(value * f) / f;
}

/** At most `max` characters of a value as text. */
export function clip(value: unknown, max: number): string {
	const s = typeof value === "string" ? value : value === null || value === undefined ? "" : String(value);
	return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** The first `max` items, and whether any were left out. */
export function firstOf<T>(list: readonly T[], max: number): { items: T[]; more: number } {
	return { items: list.slice(0, max), more: Math.max(0, list.length - max) };
}

/** Epoch milliseconds (or anything Date reads) as ISO 8601; null when it is not a time. */
export function isoOf(value: unknown): string | null {
	if (value === null || value === undefined || value === "") return null;
	const d = value instanceof Date ? value : new Date(typeof value === "string" && /^\d+$/.test(value) ? Number(value) : (value as string | number));
	return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** The most characters one tool answer carries. */
export const MAX_RESULT_CHARS = 60_000;

/** A tool's answer as text: JSON, cut at MAX_RESULT_CHARS with a note saying so. */
export function resultText(value: unknown): { text: string; truncated: boolean } {
	const textValue = typeof value === "string" ? value : JSON.stringify(value, null, 1);
	if (textValue.length <= MAX_RESULT_CHARS) return { text: textValue, truncated: false };
	return { text: `${textValue.slice(0, MAX_RESULT_CHARS)}\n${getMessage().ASSISTANT_MCP_TRUNCATED}`, truncated: true };
}
