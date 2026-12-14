/**
 * SHIELD: feature flags — the evaluation engine the server shares with the
 * SDKs. It answers every shared vector (sdk/flags-core/testdata/vectors.json,
 * which the TypeScript and Python SDK suites check too), and the server's and
 * the TypeScript SDK's copies are byte-identical to the canonical source.
 */
import { readFileSync } from "fs";
import { join } from "path";
import * as engine from "@/lib/platform/flags/engine";
import type { FlagDefinition } from "@/lib/platform/flags/engine";

const ROOT = join(__dirname, "../../../../../../..");
const CANONICAL = join(ROOT, "sdk/flags-core/src/engine.ts");
type Vectors = {
	murmur3: { input: string; murmur3: number }[];
	text: { value: unknown; text: string | null }[];
	evaluations: { name: string; flag: FlagDefinition; context: engine.EvaluationContext; segments?: engine.Segment[]; expect: engine.Evaluation }[];
	validation: { name: string; flag: unknown; errors: engine.ValidationError[] }[];
	segmentValidation: { name: string; segment: unknown; errors: engine.ValidationError[] }[];
};
const vectors: Vectors = JSON.parse(readFileSync(join(ROOT, "sdk/flags-core/testdata/vectors.json"), "utf8"));

describe("copies of the engine", () => {
	it.each([["server", "src/client/src/lib/platform/flags/engine.ts"], ["TypeScript SDK", "sdk/typescript/src/flags/engine.ts"]])(
		"the %s copy is the canonical engine, byte for byte",
		(_name, path) => {
			expect(readFileSync(join(ROOT, path), "utf8")).toBe(readFileSync(CANONICAL, "utf8"));
		}
	);
});

describe("shared vectors", () => {
	it.each(vectors.murmur3.map((c) => [c.input, c.murmur3] as [string, number]))("murmur3(%j) = %d", (input, hash) => {
		expect(engine.murmur3(input)).toBe(hash);
	});

	it.each(vectors.text.map((c) => [c.value, c.text] as [unknown, string | null]))("text of %j is %j", (value, text) => {
		expect(engine.textOf(value)).toBe(text);
	});

	it.each(vectors.evaluations.map((c) => [c.name, c] as [string, Vectors["evaluations"][number]]))("evaluates: %s", (_name, c) => {
		expect(engine.evaluate(c.flag, c.context, c.segments)).toEqual(c.expect);
	});

	it.each(vectors.segmentValidation.map((c) => [c.name, c] as [string, Vectors["segmentValidation"][number]]))("validates segment: %s", (_name, c) => {
		expect(engine.validateSegment(c.segment)).toEqual(c.errors);
	});

	it.each(vectors.validation.map((c) => [c.name, c] as [string, Vectors["validation"][number]]))("validates: %s", (_name, c) => {
		expect(engine.validateFlag(c.flag)).toEqual(c.errors);
	});
});

const multivariate = (weights: [string, number][], over: Partial<FlagDefinition> = {}): FlagDefinition => ({
	key: "dist",
	type: "string",
	variations: weights.map(([key]) => ({ key, value: key })),
	offVariation: weights[0][0],
	on: true,
	rules: [],
	fallthrough: { rollout: { weights: weights.map(([variation, weight]) => ({ variation, weight })) } },
	salt: "salt",
	...over,
});

describe("rollouts", () => {
	it("follows the weights across many users", () => {
		const flag = multivariate([
			["a", 10000],
			["b", 30000],
			["c", 60000],
		]);
		const counts: Record<string, number> = { a: 0, b: 0, c: 0 };
		for (let i = 0; i < 20000; i++) counts[engine.evaluate(flag, { key: `user-${i}` }).variation as string]++;
		expect(Math.abs(counts.a / 20000 - 0.1)).toBeLessThan(0.015);
		expect(Math.abs(counts.b / 20000 - 0.3)).toBeLessThan(0.015);
		expect(Math.abs(counts.c / 20000 - 0.6)).toBeLessThan(0.015);
	});

	it("keeps each user in the same bucket across runs and as the rollout grows", () => {
		const at = (percent: number) =>
			multivariate([
				["on", percent * 1000],
				["off", (100 - percent) * 1000],
			]);
		for (let i = 0; i < 2000; i++) {
			const ctx = { key: `u${i}` };
			const first = engine.evaluate(at(20), ctx);
			expect(engine.evaluate(at(20), ctx)).toEqual(first);
			// Growing the rollout only ever adds users: everyone already in stays in.
			if (first.variation === "on") expect(engine.evaluate(at(50), ctx).variation).toBe("on");
		}
	});

	it("moves users between flags only through the salt", () => {
		const a = multivariate([["on", 50000], ["off", 50000]], { salt: "one" });
		const b = multivariate([["on", 50000], ["off", 50000]], { salt: "two" });
		let differ = 0;
		for (let i = 0; i < 1000; i++) if (engine.evaluate(a, { key: `u${i}` }).variation !== engine.evaluate(b, { key: `u${i}` }).variation) differ++;
		expect(differ).toBeGreaterThan(350);
		expect(differ).toBeLessThan(650);
	});

	it("spreads buckets over the whole range", () => {
		const seen = new Set<number>();
		for (let i = 0; i < 5000; i++) seen.add(Math.floor(engine.bucketOf("k", "s", `u${i}`) / 10000));
		expect(seen.size).toBe(10);
	});
});

describe("robustness", () => {
	it("never throws, whatever it is given", () => {
		for (const bad of [null, undefined, 1, "x", [], {}, { key: "x" }]) {
			expect(engine.evaluate(bad as unknown as FlagDefinition, {}).reason.kind).toBe("ERROR");
		}
		const ok = multivariate([["a", 100000]]);
		expect(engine.evaluate({ ...ok, variations: [{ key: "a", value: "a" }, { key: "b", value: "b" }] }, null as unknown as engine.EvaluationContext).reason.kind).toBe("FALLTHROUGH");
	});

	it("needs a rollout to add up to exactly 100%", () => {
		const flag = multivariate([["a", 33333], ["b", 33333], ["c", 33333]]);
		expect(engine.validateFlag(flag)).toEqual([{ path: "fallthrough.rollout.weights", code: "weights_sum" }]);
	});

	it("knows every operator it validates", () => {
		for (const op of engine.OPERATORS) expect(engine.isOperator(op)).toBe(true);
		expect(engine.isOperator("matches")).toBe(false);
	});

	it("lists the segments a flag names, once each", () => {
		const flag = multivariate([["a", 100000]], {
			rules: [
				{ id: "r1", conditions: [{ attribute: "segment", operator: "in_segment", values: ["beta", "pro"] }], serve: { variation: "a" } },
				{ id: "r2", conditions: [{ attribute: "segment", operator: "not_in_segment", values: ["pro", "eu"] }, { attribute: "plan", operator: "in", values: ["x"] }], serve: { variation: "a" } },
			],
		});
		expect(engine.segmentKeysOf(flag)).toEqual(["beta", "pro", "eu"]);
	});
});
