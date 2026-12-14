/**
 * SHIELD: feature flags — a flag from a request: canonical (known fields
 * only), validated by the engine, and held to the server's own limits.
 */
import { parseFlagInput } from "@/lib/platform/flags/parse";
import { FlagError } from "@/lib/platform/flags/errors";
import { FLAG_LIMITS } from "@/lib/platform/flags/types";

const FLAG = {
	key: "model-choice",
	name: " Model choice ",
	type: "string",
	variations: [
		{ key: "a", value: "gpt-4o-mini", extra: 1 },
		{ key: "b", name: "  ", value: "claude-haiku" },
	],
	offVariation: "a",
	rules: [{ id: "r1", description: " ", conditions: [{ attribute: "plan", operator: "in", values: ["pro"], note: "x" }], serve: { variation: "b" } }],
	fallthrough: { rollout: { bucketBy: "", weights: [{ variation: "a", weight: 50000, x: 1 }, { variation: "b", weight: 50000 }] } },
};

const problem = (fn: () => unknown) => {
	try {
		fn();
	} catch (err) {
		if (err instanceof FlagError) return { status: err.status, ...err.detail };
		throw err;
	}
	throw new Error("expected a FlagError");
};

describe("parseFlagInput", () => {
	it("keeps known fields only, trimmed, with defaults", () => {
		expect(parseFlagInput(FLAG)).toEqual({
			key: "model-choice",
			name: "Model choice",
			description: "",
			type: "string",
			variations: [
				{ key: "a", value: "gpt-4o-mini" },
				{ key: "b", value: "claude-haiku" },
			],
			offVariation: "a",
			on: false,
			rules: [{ id: "r1", conditions: [{ attribute: "plan", operator: "in", values: ["pro"] }], serve: { variation: "b" } }],
			fallthrough: { rollout: { weights: [{ variation: "a", weight: 50000 }, { variation: "b", weight: 50000 }] } },
			archived: false,
			appName: null,
		});
	});

	it("merges an update over the flag, never changing its key, state or archive", () => {
		const base = { ...parseFlagInput(FLAG), on: true };
		const next = parseFlagInput({ name: "Renamed", appName: " checkout-api ", key: "model-choice" }, base);
		expect(next).toMatchObject({ key: "model-choice", name: "Renamed", on: true, archived: false, appName: "checkout-api", rules: base.rules });
		expect(problem(() => parseFlagInput({ key: "other" }, base))).toEqual({ status: 400, code: "key_immutable", path: "key" });
		expect(problem(() => parseFlagInput({ on: false }, base))).toEqual({ status: 400, code: "unknown_field", path: "on" });
		expect(problem(() => parseFlagInput({ archived: true }, base))).toEqual({ status: 400, code: "unknown_field", path: "archived" });
	});

	it.each([
		["not an object", [], { code: "malformed", path: "" }],
		["no name", { ...FLAG, name: " " }, { code: "name_required", path: "name" }],
		["a name too long", { ...FLAG, name: "x".repeat(FLAG_LIMITS.nameLength + 1) }, { code: "too_long", path: "name" }],
		["an app name with a control character", { ...FLAG, appName: "a\u0007b" }, { code: "app_name_invalid", path: "appName" }],
		["a text value too long", { ...FLAG, variations: [FLAG.variations[0], { key: "b", value: "x".repeat(501) }] }, { code: "too_long", path: "variations.1.value" }],
		[
			"a JSON value too large",
			{ ...FLAG, type: "json", variations: [{ key: "a", value: { big: "é".repeat(5000) } }, { key: "b", value: {} }] },
			{ code: "json_too_large", path: "variations.0.value" },
		],
		[
			"a condition value too long",
			{ ...FLAG, rules: [{ id: "r1", conditions: [{ attribute: "plan", operator: "in", values: ["x".repeat(501)] }], serve: { variation: "b" } }] },
			{ code: "too_long", path: "rules.0.conditions.0.values.0" },
		],
		["an engine error", { ...FLAG, offVariation: "zzz" }, { code: "variation_unknown", path: "offVariation" }],
	])("refuses %s", (_name, input, detail) => {
		expect(problem(() => parseFlagInput(input))).toEqual({ status: 400, ...detail });
	});
});
