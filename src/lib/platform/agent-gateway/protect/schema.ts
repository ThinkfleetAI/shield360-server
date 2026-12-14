// SHIELD: Shield Protect — a tool call's arguments against the tool's input
// schema, before anything else looks at them.
//
// A small, bounded JSON Schema checker rather than a full validator: it
// supports the keywords tool schemas use (types, properties, required,
// enums, bounds, patterns, items, anyOf/oneOf/allOf) and names every keyword
// it does not understand. In enforced mode an unsupported keyword is a
// readiness failure, never a silent pass: a schema the gateway cannot check
// is a schema it does not enforce. There is no $ref to anything outside the
// schema, no regex longer than a line, and a depth limit, so a schema from a
// third-party MCP server cannot make the check hang.
//
// Arguments are canonicalised on the way through: undefined dropped, keys
// sorted, prototype-polluting keys refused — the same form the approval hash
// and the action ledger digest are made from.

export const MAX_ARGS_BYTES = 256 * 1024;
const MAX_DEPTH = 24;
const MAX_SCHEMA_DEPTH = 16;
const MAX_PATTERN_LENGTH = 200;
const MAX_ERRORS = 20;

export const SUPPORTED_KEYWORDS = new Set([
	"type",
	"properties",
	"required",
	"additionalProperties",
	"enum",
	"const",
	"items",
	"minItems",
	"maxItems",
	"uniqueItems",
	"minLength",
	"maxLength",
	"pattern",
	"minimum",
	"maximum",
	"exclusiveMinimum",
	"exclusiveMaximum",
	"multipleOf",
	"minProperties",
	"maxProperties",
	"anyOf",
	"oneOf",
	"allOf",
	"nullable",
	// Annotations: read by nobody here, and harmless.
	"title",
	"description",
	"default",
	"examples",
	"example",
	"deprecated",
	"readOnly",
	"writeOnly",
	"format",
	"$schema",
	"$id",
	"$comment",
	"additionalItems",
	"x-",
]);

export type SchemaCheck =
	| { ok: true; canonical: Record<string, unknown>; bytes: number; unsupported: string[] }
	| { ok: false; code: "invalid" | "too_large" | "not_object" | "unsafe_key"; errors: string[]; unsupported: string[] };

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/** Canonical JSON: undefined dropped, keys sorted. Stable across callers, so a digest means the same call. */
export function canonicalArgs(value: unknown, depth = 0): unknown {
	if (depth > MAX_DEPTH) throw new Error("too deep");
	if (Array.isArray(value)) return value.map((v) => canonicalArgs(v === undefined ? null : v, depth + 1));
	if (isObject(value)) {
		const out: Json = {};
		for (const key of Object.keys(value).sort()) {
			if (FORBIDDEN_KEYS.has(key)) throw new UnsafeKeyError(key);
			const v = value[key];
			if (v !== undefined) out[key] = canonicalArgs(v, depth + 1);
		}
		return out;
	}
	if (typeof value === "number" && !Number.isFinite(value)) return null;
	if (typeof value === "function" || typeof value === "symbol" || typeof value === "bigint") return null;
	return value ?? null;
}

class UnsafeKeyError extends Error {
	constructor(readonly key: string) {
		super(`unsafe key ${key}`);
	}
}

const typeOf = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v === "number" ? (Number.isInteger(v) ? "integer" : "number") : typeof v);

function typeMatches(expected: string, v: unknown): boolean {
	const t = typeOf(v);
	if (expected === "number") return t === "number" || t === "integer";
	return t === expected;
}

/** A regex from a schema: short, and compiled under try. Null when it cannot be used. */
function safePattern(pattern: unknown): RegExp | null {
	if (typeof pattern !== "string" || !pattern || pattern.length > MAX_PATTERN_LENGTH) return null;
	// Nested quantifiers are the classic catastrophic-backtracking shape; refuse them.
	if (/[+*}][+*?]|\([^)]*[+*][^)]*\)[+*]/.test(pattern)) return null;
	try {
		return new RegExp(pattern, "u");
	} catch {
		return null;
	}
}

type Ctx = { errors: string[]; unsupported: Set<string> };

function noteUnsupported(schema: Json, ctx: Ctx) {
	for (const key of Object.keys(schema)) {
		if (SUPPORTED_KEYWORDS.has(key) || key.startsWith("x-")) continue;
		ctx.unsupported.add(key);
	}
}

function check(schema: unknown, value: unknown, path: string, ctx: Ctx, depth: number): boolean {
	if (schema === true || schema === undefined) return true;
	if (schema === false) {
		ctx.errors.push(`${path || "arguments"}: not allowed`);
		return false;
	}
	if (!isObject(schema)) return true;
	if (depth > MAX_SCHEMA_DEPTH) {
		ctx.unsupported.add("depth");
		return true;
	}
	noteUnsupported(schema, ctx);
	const where = path || "arguments";
	const fail = (message: string) => {
		if (ctx.errors.length < MAX_ERRORS) ctx.errors.push(`${where}: ${message}`);
		return false;
	};
	let ok = true;

	if (value === null && schema.nullable === true) return true;

	if (schema.type !== undefined) {
		const types = Array.isArray(schema.type) ? schema.type.filter((t): t is string => typeof t === "string") : typeof schema.type === "string" ? [schema.type] : [];
		if (types.length && !types.some((t) => typeMatches(t, value))) return fail(`expected ${types.join(" or ")}, got ${typeOf(value)}`);
	}
	if (schema.const !== undefined && JSON.stringify(canonicalArgs(value)) !== JSON.stringify(canonicalArgs(schema.const))) ok = fail("must equal the fixed value");
	if (Array.isArray(schema.enum) && !schema.enum.some((e) => JSON.stringify(canonicalArgs(e)) === JSON.stringify(canonicalArgs(value)))) ok = fail("not one of the allowed values");

	if (typeof value === "string") {
		if (typeof schema.minLength === "number" && value.length < schema.minLength) ok = fail(`shorter than ${schema.minLength}`);
		if (typeof schema.maxLength === "number" && value.length > schema.maxLength) ok = fail(`longer than ${schema.maxLength}`);
		if (schema.pattern !== undefined) {
			const re = safePattern(schema.pattern);
			if (!re) ctx.unsupported.add("pattern");
			else if (!re.test(value)) ok = fail("does not match the required pattern");
		}
	}
	if (typeof value === "number") {
		if (typeof schema.minimum === "number" && value < schema.minimum) ok = fail(`below ${schema.minimum}`);
		if (typeof schema.maximum === "number" && value > schema.maximum) ok = fail(`above ${schema.maximum}`);
		if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) ok = fail(`not above ${schema.exclusiveMinimum}`);
		if (typeof schema.exclusiveMaximum === "number" && value >= schema.exclusiveMaximum) ok = fail(`not below ${schema.exclusiveMaximum}`);
		if (typeof schema.multipleOf === "number" && schema.multipleOf > 0 && Math.abs(value / schema.multipleOf - Math.round(value / schema.multipleOf)) > 1e-9) ok = fail(`not a multiple of ${schema.multipleOf}`);
	}
	if (Array.isArray(value)) {
		if (typeof schema.minItems === "number" && value.length < schema.minItems) ok = fail(`fewer than ${schema.minItems} items`);
		if (typeof schema.maxItems === "number" && value.length > schema.maxItems) ok = fail(`more than ${schema.maxItems} items`);
		if (schema.uniqueItems === true && new Set(value.map((v) => JSON.stringify(canonicalArgs(v)))).size !== value.length) ok = fail("items must be unique");
		if (schema.items !== undefined) {
			if (Array.isArray(schema.items)) ctx.unsupported.add("items[]");
			else value.forEach((item, i) => void (check(schema.items, item, `${where}[${i}]`, ctx, depth + 1) || (ok = false)));
		}
	}
	if (isObject(value)) {
		const props = isObject(schema.properties) ? schema.properties : {};
		if (Array.isArray(schema.required)) {
			for (const name of schema.required) if (typeof name === "string" && value[name] === undefined) ok = fail(`missing "${name}"`);
		}
		if (typeof schema.minProperties === "number" && Object.keys(value).length < schema.minProperties) ok = fail(`fewer than ${schema.minProperties} fields`);
		if (typeof schema.maxProperties === "number" && Object.keys(value).length > schema.maxProperties) ok = fail(`more than ${schema.maxProperties} fields`);
		for (const [name, v] of Object.entries(value)) {
			if (name in props) {
				if (!check(props[name], v, path ? `${path}.${name}` : name, ctx, depth + 1)) ok = false;
			} else if (schema.additionalProperties === false) {
				ok = fail(`unexpected field "${name}"`);
			} else if (isObject(schema.additionalProperties)) {
				if (!check(schema.additionalProperties, v, path ? `${path}.${name}` : name, ctx, depth + 1)) ok = false;
			}
		}
	}
	if (Array.isArray(schema.allOf)) for (const sub of schema.allOf) if (!check(sub, value, path, ctx, depth + 1)) ok = false;
	for (const key of ["anyOf", "oneOf"] as const) {
		if (!Array.isArray(schema[key])) continue;
		const subs = schema[key] as unknown[];
		let matched = 0;
		for (const sub of subs) {
			const trial: Ctx = { errors: [], unsupported: ctx.unsupported };
			if (check(sub, value, path, trial, depth + 1)) matched++;
		}
		if (matched === 0) ok = fail(`matches none of the ${key} alternatives`);
		if (key === "oneOf" && matched > 1) ok = fail("matches more than one oneOf alternative");
	}
	return ok;
}

/**
 * Validates and canonicalises a call's arguments. `ok` with the canonical
 * form, or the first errors. `unsupported` names schema keywords the check
 * could not apply, whatever the result.
 */
export function checkArguments(schema: unknown, args: unknown): SchemaCheck {
	const ctx: Ctx = { errors: [], unsupported: new Set() };
	if (!isObject(args)) return { ok: false, code: "not_object", errors: ["arguments must be an object"], unsupported: [] };
	let canonical: Record<string, unknown>;
	try {
		canonical = canonicalArgs(args) as Record<string, unknown>;
	} catch (error) {
		if (error instanceof UnsafeKeyError) return { ok: false, code: "unsafe_key", errors: [`arguments: the key "${error.key}" is not allowed`], unsupported: [] };
		return { ok: false, code: "invalid", errors: ["arguments: too deeply nested"], unsupported: [] };
	}
	const bytes = Buffer.byteLength(JSON.stringify(canonical));
	if (bytes > MAX_ARGS_BYTES) return { ok: false, code: "too_large", errors: [`arguments: ${bytes} bytes is over the ${MAX_ARGS_BYTES}-byte limit`], unsupported: [] };
	const effective = isObject(schema) ? schema : { type: "object" };
	const ok = check(effective, canonical, "", ctx, 0);
	const unsupported = Array.from(ctx.unsupported).sort();
	return ok ? { ok: true, canonical, bytes, unsupported } : { ok: false, code: "invalid", errors: ctx.errors, unsupported };
}

/** The keywords in a schema the check cannot apply, for readiness reports. Does not need a value. */
export function unsupportedKeywords(schema: unknown): string[] {
	const ctx: Ctx = { errors: [], unsupported: new Set() };
	const walk = (node: unknown, depth: number) => {
		if (!isObject(node) || depth > MAX_SCHEMA_DEPTH) return;
		noteUnsupported(node, ctx);
		if (node.pattern !== undefined && !safePattern(node.pattern)) ctx.unsupported.add("pattern");
		if (isObject(node.properties)) for (const v of Object.values(node.properties)) walk(v, depth + 1);
		if (isObject(node.additionalProperties)) walk(node.additionalProperties, depth + 1);
		if (Array.isArray(node.items)) ctx.unsupported.add("items[]");
		else walk(node.items, depth + 1);
		for (const key of ["allOf", "anyOf", "oneOf"]) if (Array.isArray(node[key])) for (const sub of node[key] as unknown[]) walk(sub, depth + 1);
	};
	walk(schema, 0);
	return Array.from(ctx.unsupported).sort();
}
