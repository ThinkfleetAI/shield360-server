import getMessage from "@/constants/messages";
import { validateFlag, type FlagDefinition, type FlagType } from "./engine";
import { FlagError } from "./errors";
import { FLAG_LIMITS, type FlagFields } from "./types";

// SHIELD: feature flags — a flag from a request body, validated and in its
// canonical form (known fields only, in a fixed order), or a 400 naming the
// first thing wrong and where. The engine's validateFlag decides the shape;
// this adds what only the server limits: lengths and sizes.

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** What a create may send. `on` may be set from the start; archiving is its own route. */
const CREATE_FIELDS = new Set(["key", "name", "description", "type", "variations", "offVariation", "on", "rules", "fallthrough", "appName"]);
/** What an update may change. The key never changes; on/off and archiving have their own routes. */
const UPDATE_FIELDS = new Set(["name", "description", "type", "variations", "offVariation", "rules", "fallthrough", "appName"]);

function invalid(code: string, path: string): never {
	const m = getMessage();
	throw new FlagError(m.FLAG_ERRORS[code] || m.MALFORMED_INPUTS, 400, { code, path });
}

const pick = (v: unknown, keys: string[]): unknown => {
	if (!isRecord(v)) return v;
	const out: Record<string, unknown> = {};
	for (const k of keys) if (v[k] !== undefined) out[k] = v[k];
	return out;
};

function normaliseServe(v: unknown): unknown {
	if (!isRecord(v)) return v;
	const out: Record<string, unknown> = {};
	if (v.variation !== undefined) out.variation = v.variation;
	if (v.rollout !== undefined) {
		const r = v.rollout;
		if (!isRecord(r)) out.rollout = r;
		else {
			const rollout: Record<string, unknown> = {};
			// An empty bucketBy means the default (the user key).
			if (r.bucketBy !== undefined && r.bucketBy !== null && r.bucketBy !== "") rollout.bucketBy = r.bucketBy;
			rollout.weights = Array.isArray(r.weights) ? r.weights.map((w) => pick(w, ["variation", "weight"])) : r.weights;
			out.rollout = rollout;
		}
	}
	return out;
}

function normaliseRules(v: unknown): unknown {
	if (!Array.isArray(v)) return v;
	return v.map((rule) => {
		if (!isRecord(rule)) return rule;
		const out: Record<string, unknown> = { id: rule.id };
		if (typeof rule.description === "string" && rule.description.trim()) out.description = rule.description.trim();
		else if (rule.description !== undefined && typeof rule.description !== "string") out.description = rule.description;
		out.conditions = Array.isArray(rule.conditions) ? rule.conditions.map((c) => pick(c, ["attribute", "operator", "values"])) : rule.conditions;
		out.serve = normaliseServe(rule.serve);
		return out;
	});
}

function normaliseVariations(v: unknown): unknown {
	if (!Array.isArray(v)) return v;
	return v.map((variation) => {
		if (!isRecord(variation)) return variation;
		const out: Record<string, unknown> = { key: variation.key };
		if (typeof variation.name === "string" && variation.name.trim()) out.name = variation.name.trim();
		else if (variation.name !== undefined && typeof variation.name !== "string") out.name = variation.name;
		out.value = variation.value;
		return out;
	});
}

const utf8Bytes = (text: string) => Buffer.byteLength(text, "utf8");
const CONTROL = /[\u0000-\u001f\u007f]/;

function textField(raw: unknown, path: string, max: number, required: boolean): string {
	if (raw === undefined || raw === null) {
		if (required) invalid(`${path}_required`, path);
		return "";
	}
	if (typeof raw !== "string") invalid(`${path}_invalid`, path);
	const text = raw.trim();
	if (required && !text) invalid(`${path}_required`, path);
	if (text.length > max) invalid("too_long", path);
	return text;
}

/** The limits only the server applies: lengths and sizes. */
function checkLimits(fields: FlagFields) {
	fields.variations.forEach((v, i) => {
		if (v.name && v.name.length > FLAG_LIMITS.valueLength) invalid("too_long", `variations.${i}.name`);
		if (typeof v.value === "string" && v.value.length > FLAG_LIMITS.valueLength) invalid("too_long", `variations.${i}.value`);
		if (fields.type === "json" && utf8Bytes(JSON.stringify(v.value)) > FLAG_LIMITS.jsonValueBytes) invalid("json_too_large", `variations.${i}.value`);
	});
	fields.rules.forEach((rule, i) => {
		if (rule.description && rule.description.length > FLAG_LIMITS.descriptionLength) invalid("too_long", `rules.${i}.description`);
		rule.conditions.forEach((c, j) =>
			c.values.forEach((value, k) => {
				if (typeof value === "string" && value.length > FLAG_LIMITS.valueLength) invalid("too_long", `rules.${i}.conditions.${j}.values.${k}`);
			})
		);
	});
}

/** The engine's definition of these fields, for validation and evaluation. */
export function definitionOf(fields: FlagFields, salt: string, version?: number): FlagDefinition {
	return {
		key: fields.key,
		type: fields.type,
		variations: fields.variations,
		offVariation: fields.offVariation,
		on: fields.on,
		rules: fields.rules,
		fallthrough: fields.fallthrough,
		salt,
		archived: fields.archived,
		...(version !== undefined ? { version } : {}),
		appName: fields.appName,
	};
}

/** A salt any valid flag would accept, for validating fields before the real one exists. */
const PLACEHOLDER_SALT = "pending";

/**
 * A whole flag from a request: a create (no `base`) or an update merged over
 * `base`. Throws FlagError (400) with the first problem's code and path.
 */
export function parseFlagInput(input: unknown, base?: FlagFields): FlagFields {
	if (!isRecord(input)) invalid("malformed", "");
	const allowed = base ? UPDATE_FIELDS : CREATE_FIELDS;
	for (const k of Object.keys(input)) {
		if (base && k === "key") {
			if (input.key !== base.key) invalid("key_immutable", "key");
			continue;
		}
		if (!allowed.has(k)) invalid("unknown_field", k);
	}
	const raw: Record<string, unknown> = { ...(base ?? {}), ...input };

	const name = textField(raw.name, "name", FLAG_LIMITS.nameLength, true);
	const description = textField(raw.description, "description", FLAG_LIMITS.descriptionLength, false);
	let appName: string | null = null;
	if (raw.appName !== undefined && raw.appName !== null) {
		if (typeof raw.appName !== "string") invalid("app_name_invalid", "appName");
		const app = raw.appName.trim();
		if (app.length > FLAG_LIMITS.appNameLength || CONTROL.test(app)) invalid("app_name_invalid", "appName");
		appName = app || null;
	}
	if (raw.on !== undefined && typeof raw.on !== "boolean") invalid("on_invalid", "on");

	const definition = {
		key: raw.key,
		type: raw.type,
		variations: normaliseVariations(raw.variations),
		offVariation: raw.offVariation,
		on: raw.on === undefined ? false : raw.on,
		rules: normaliseRules(raw.rules === undefined ? [] : raw.rules),
		fallthrough: normaliseServe(raw.fallthrough),
		salt: PLACEHOLDER_SALT,
		archived: base ? base.archived : false,
	};
	const errors = validateFlag(definition);
	if (errors.length) invalid(errors[0].code, errors[0].path);

	const fields: FlagFields = {
		key: definition.key as string,
		name,
		description,
		type: definition.type as FlagType,
		variations: definition.variations as FlagFields["variations"],
		offVariation: definition.offVariation as string,
		on: definition.on as boolean,
		rules: definition.rules as FlagFields["rules"],
		fallthrough: definition.fallthrough as FlagFields["fallthrough"],
		archived: definition.archived,
		appName,
	};
	checkLimits(fields);
	return fields;
}

/** Fields as stored, read back; null when the row no longer validates (shown as saved, never served). */
export function storedFields(row: {
	key: string;
	name: string;
	description: string;
	type: string;
	variations: unknown;
	offVariation: string;
	on: boolean;
	rules: unknown;
	fallthrough: unknown;
	archived: boolean;
	appName: string | null;
}): FlagFields | null {
	const fields = {
		key: row.key,
		name: row.name,
		description: row.description,
		type: row.type as FlagType,
		variations: row.variations as FlagFields["variations"],
		offVariation: row.offVariation,
		on: row.on,
		rules: row.rules as FlagFields["rules"],
		fallthrough: row.fallthrough as FlagFields["fallthrough"],
		archived: row.archived,
		appName: row.appName,
	};
	return validateFlag(definitionOf(fields, PLACEHOLDER_SALT)).length ? null : fields;
}
