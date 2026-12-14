/**
 * @jest-environment node
 *
 * The platform's twin of the collector's shield360enrich processor: mapping,
 * redaction and pricing on the rows the platform writes itself.
 */
// The modules under test reach the policy store and the price table only
// through these two; neither is exercised here.
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn() }));

import fs from "fs";
import path from "path";
import { enrichLogRows, enrichTraceRows } from "@/lib/platform/otlp/enrich";
import { applyMappings, deriveTotalTokens, MAPPING_GROUPS } from "@/lib/platform/otlp/enrich/mapping";
import { ATTR, priceSpanAttributes } from "@/lib/platform/otlp/enrich/pricing";
import {
	BUILTIN_PATTERNS,
	compilePattern,
	createRedactor,
	redactMap,
} from "@/lib/platform/otlp/enrich/redact";
import { DEFAULT_INGEST_PIPELINE_POLICY } from "@/lib/platform/ingest/pipeline";
import type { ModelPrice } from "@/lib/platform/collector/pricing";

// Secret-shaped strings, assembled so nothing credential-like sits in the source.
const fakeAnthropicKey = "sk-ant-" + "a".repeat(40);
const fakeGitHubToken = "ghp_" + "A".repeat(32);
const fakeAwsKeyId = "AKIA" + "A".repeat(16);

const repoRoot = path.resolve(process.cwd(), "..", "..");

describe("rule files", () => {
	it("are the copies of assets/ingest the collector reads", () => {
		for (const name of ["attribute-mappings.json", "redaction-patterns.json"]) {
			const asset = fs.readFileSync(path.join(repoRoot, "assets", "ingest", name), "utf8");
			const copy = fs.readFileSync(
				path.join(process.cwd(), "src", "lib", "platform", "otlp", "enrich", "rules", name),
				"utf8"
			);
			expect(copy).toBe(asset);
		}
	});

	it("compile in JavaScript as they do in RE2", () => {
		for (const pattern of BUILTIN_PATTERNS) {
			expect(() => compilePattern(pattern)).not.toThrow();
		}
		expect(MAPPING_GROUPS.length).toBeGreaterThan(3);
	});
});

describe("applyMappings", () => {
	it("copies vendor names to GenAI names without overwriting", () => {
		const span: Record<string, string> = {
			"openinference.span.kind": "LLM",
			"llm.model_name": "gpt-4o",
			"llm.provider": "openai",
			"llm.token_count.prompt": "100",
			"llm.token_count.completion": "50",
			"gen_ai.request.model": "already-set",
		};
		const copied = applyMappings({ span, resource: {} });
		expect(copied).toBeGreaterThan(0);
		expect(span["gen_ai.request.model"]).toBe("already-set");
		expect(span["gen_ai.provider.name"]).toBe("openai");
		expect(span["gen_ai.usage.input_tokens"]).toBe("100");
		expect(span["llm.token_count.prompt"]).toBe("100");
		expect(deriveTotalTokens(span)).toBe(true);
		expect(span["gen_ai.usage.total_tokens"]).toBe("150");
	});

	it("needs a trigger key before a group applies", () => {
		const span: Record<string, string> = { "llm.usage.total_tokens": "9" };
		expect(applyMappings({ span, resource: {} })).toBe(0);
		expect(span["gen_ai.usage.total_tokens"]).toBeUndefined();
	});

	it("maps the legacy OpenTelemetry names, including gen_ai.system", () => {
		const span: Record<string, string> = {
			"gen_ai.system": "anthropic",
			"gen_ai.usage.prompt_tokens": "10",
			"gen_ai.usage.completion_tokens": "5",
		};
		applyMappings({ span, resource: {} });
		expect(span["gen_ai.provider.name"]).toBe("anthropic");
		expect(span["gen_ai.usage.input_tokens"]).toBe("10");
		expect(span["gen_ai.usage.output_tokens"]).toBe("5");
	});

	it("maps vendor reasoning counts to the OTel name, not the legacy one", () => {
		const openinference: Record<string, string> = {
			"llm.model_name": "o3",
			"llm.token_count.completion": "40",
			"llm.token_count.completion_details.reasoning": "12",
		};
		applyMappings({ span: openinference, resource: {} });
		expect(openinference["gen_ai.usage.reasoning.output_tokens"]).toBe("12");
		expect(openinference["gen_ai.usage.reasoning_tokens"]).toBeUndefined();

		const vercel: Record<string, string> = {
			"ai.model.id": "o3",
			"ai.usage.outputTokens": "40",
			"ai.usage.reasoningTokens": "9",
		};
		applyMappings({ span: vercel, resource: {} });
		expect(vercel["gen_ai.usage.reasoning.output_tokens"]).toBe("9");
	});

	it("carries the legacy reasoning names to the OTel name without overwriting it", () => {
		const legacy: Record<string, string> = {
			"gen_ai.usage.output_tokens": "40",
			"gen_ai.usage.reasoning_tokens": "6",
		};
		applyMappings({ span: legacy, resource: {} });
		expect(legacy["gen_ai.usage.reasoning.output_tokens"]).toBe("6");
		expect(legacy["gen_ai.usage.reasoning_tokens"]).toBe("6");

		const flattened: Record<string, string> = {
			"gen_ai.usage.completion_tokens_details.reasoning_tokens": "4",
		};
		applyMappings({ span: flattened, resource: {} });
		expect(flattened["gen_ai.usage.reasoning.output_tokens"]).toBe("4");

		const both: Record<string, string> = {
			"gen_ai.usage.reasoning.output_tokens": "8",
			"gen_ai.usage.reasoning_tokens": "1",
		};
		applyMappings({ span: both, resource: {} });
		expect(both["gen_ai.usage.reasoning.output_tokens"]).toBe("8");
	});

	it("keeps reasoning inside the output count when deriving the total", () => {
		const span: Record<string, string> = {
			"gen_ai.usage.input_tokens": "100",
			"gen_ai.usage.output_tokens": "40",
			"gen_ai.usage.reasoning.output_tokens": "30",
		};
		expect(deriveTotalTokens(span)).toBe(true);
		expect(span["gen_ai.usage.total_tokens"]).toBe("140");
	});
});

describe("redaction", () => {
	const redact = createRedactor();

	it("scrubs the CLI's tier-1 secrets and rewrites connection strings", () => {
		expect(redact(`use ${fakeAnthropicKey} now`)).toBe("use [REDACTED] now");
		expect(redact(fakeGitHubToken)).toBe("[REDACTED]");
		expect(redact(fakeAwsKeyId)).toBe("[REDACTED]");
		expect(redact("postgres://alice:hunter2@db.internal/app")).toBe(
			"postgres://[REDACTED]:[REDACTED]@db.internal/app"
		);
		expect(redact("Authorization: Bearer abcdefghij.klmnopqrst")).toBe("[REDACTED]");
	});

	it("leaves short and ordinary strings alone", () => {
		expect(redact("ok")).toBe("ok");
		expect(redact("The quick brown fox jumps over the lazy dog")).toBe(
			"The quick brown fox jumps over the lazy dog"
		);
	});

	it("applies an organization's own patterns after the built-in list", () => {
		const custom = createRedactor([{ name: "employee-id", regex: "EMP-[0-9]{6}-[A-Z]{2}" }]);
		expect(custom(`badge EMP-123456-QA and ${fakeGitHubToken}`)).toBe("badge [REDACTED] and [REDACTED]");
	});

	it("translates leading RE2 flags and refuses what RE2 cannot compile", () => {
		const insensitive = compilePattern({ name: "x", regex: "(?i)hello-world-[0-9]{4}" });
		expect(insensitive.re.flags).toContain("i");
		expect("HELLO-WORLD-1234 xx".replace(insensitive.re, "[R]")).toBe("[R] xx");
		expect(() => compilePattern({ name: "look", regex: "(?=abc)def" })).toThrow(/lookaround/);
		expect(() => compilePattern({ name: "back", regex: "(a)\\1" })).toThrow(/lookaround|backreference/);
		expect(() => compilePattern({ name: "broken", regex: "(" })).toThrow();
	});

	it("scrubs every string of a map and counts the changes", () => {
		const attrs = { a: fakeGitHubToken, b: "fine", c: fakeAwsKeyId };
		expect(redactMap(attrs, redact)).toBe(2);
		expect(attrs).toEqual({ a: "[REDACTED]", b: "fine", c: "[REDACTED]" });
	});
});

const prices: ModelPrice[] = [
	{ modelId: "gpt-4o", provider: "openai", input: 2.5, output: 10, cacheRead: 1.25, cacheWrite: 0 },
	{ modelId: "claude-sonnet-4-5", provider: "anthropic", input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
];

describe("priceSpanAttributes", () => {
	it("prices an exact match and records the basis", () => {
		const attrs: Record<string, string> = {
			"gen_ai.operation.name": "chat",
			"gen_ai.request.model": "gpt-4o",
			"gen_ai.provider.name": "openai",
			"gen_ai.usage.input_tokens": "1000000",
			"gen_ai.usage.output_tokens": "100000",
			"gen_ai.usage.cache_read.input_tokens": "200000",
		};
		expect(priceSpanAttributes(attrs, prices)).toBe(true);
		// 800k fresh @2.50 + 200k cached @1.25 + 100k out @10
		expect(Number(attrs[ATTR.cost])).toBeCloseTo(3.25, 6);
		expect(attrs[ATTR.pricingBasis]).toBe("exact");
		expect(attrs[ATTR.pricingSource]).toBe("ingest");
	});

	// A versioned release with no row of its own is not priced at another
	// version's rate (Sonnet 5 costs less than Sonnet 4.5): no cost is set.
	it("leaves a versioned model with no row of its own unpriced", () => {
		const attrs: Record<string, string> = {
			"gen_ai.request.model": "claude-sonnet-9-9",
			"gen_ai.provider.name": "anthropic",
			"gen_ai.usage.input_tokens": "1000000",
		};
		expect(priceSpanAttributes(attrs, prices)).toBe(false);
		expect(attrs[ATTR.cost]).toBeUndefined();
	});

	it("prices an unversioned name by the newest priced model of the family and says which", () => {
		const attrs: Record<string, string> = {
			"gen_ai.request.model": "claude-sonnet",
			"gen_ai.provider.name": "anthropic",
			"gen_ai.usage.input_tokens": "1000000",
		};
		expect(priceSpanAttributes(attrs, prices)).toBe(true);
		expect(attrs[ATTR.pricingBasis]).toBe("family");
		expect(attrs[ATTR.pricingModel]).toBe("claude-sonnet-4-5");
		expect(Number(attrs[ATTR.cost])).toBeCloseTo(3, 6);
	});

	it("keeps the SDK's cost unless told to overwrite", () => {
		const attrs: Record<string, string> = {
			"gen_ai.request.model": "gpt-4o",
			"gen_ai.usage.input_tokens": "1000",
			"gen_ai.usage.cost": "0.42",
		};
		expect(priceSpanAttributes(attrs, prices)).toBe(false);
		expect(attrs[ATTR.cost]).toBe("0.42");
		expect(priceSpanAttributes(attrs, prices, { overwrite: true })).toBe(true);
		expect(attrs[ATTR.cost]).not.toBe("0.42");
	});

	it("counts a coding-agent turn's cache inside its input, whatever the provider", () => {
		const attrs: Record<string, string> = {
			"coding_agent.session.id": "s-1",
			"gen_ai.request.model": "claude-sonnet-4-5",
			"gen_ai.provider.name": "anthropic",
			"gen_ai.usage.input_tokens": "1000000",
			"gen_ai.usage.cache_read.input_tokens": "900000",
			"gen_ai.usage.cache_creation.input_tokens": "50000",
			"gen_ai.usage.output_tokens": "10000",
		};
		expect(priceSpanAttributes(attrs, prices)).toBe(true);
		// 50k fresh @3 + 900k read @0.30 + 50k write @3.75 + 10k out @15
		expect(Number(attrs[ATTR.cost])).toBeCloseTo(0.7575, 6);
	});

	it("does not price a coding-agent session summary on top of its turns", () => {
		const attrs: Record<string, string> = {
			"coding_agent.session.id": "s-1",
			"coding_agent.session.outcome": "completed",
			"gen_ai.request.model": "claude-sonnet-4-5",
			"gen_ai.usage.input_tokens": "40000000",
		};
		expect(priceSpanAttributes(attrs, prices)).toBe(false);
		expect(attrs[ATTR.cost]).toBeUndefined();
	});

	// The collector prices these at the one-hour rate (pricing.go chatCost);
	// a tenant priced here must get the same figure for the same span.
	it("prices one-hour cache writes at the one-hour rate, as the collector does", () => {
		const withOneHour = prices.map((p) => (p.modelId === "claude-sonnet-4-5" ? { ...p, cacheWrite1h: 6 } : p));
		const attrs: Record<string, string> = {
			"gen_ai.request.model": "claude-sonnet-4-5",
			"gen_ai.provider.name": "anthropic",
			"gen_ai.usage.input_tokens": "100000",
			"gen_ai.usage.output_tokens": "50000",
			"gen_ai.usage.cache_read.input_tokens": "50000",
			"gen_ai.usage.cache_creation.input_tokens": "40000",
			"gen_ai.usage.cache_creation_1h.input_tokens": "10000",
		};
		expect(priceSpanAttributes(attrs, withOneHour)).toBe(true);
		// 100k in @3 + 50k out @15 + 50k read @0.30 + 30k 5-min write @3.75 + 10k 1-hour write @6
		expect(Number(attrs[ATTR.cost])).toBeCloseTo(1.2375, 6);
	});

	it("prices a prompt over the long-context threshold at the long-context rates", () => {
		const long = prices.map((p) =>
			p.modelId === "claude-sonnet-4-5"
				? { ...p, cacheWrite1h: 6, longContext: { threshold: 200_000, input: 6, output: 22.5, cacheRead: 0.6, cacheWrite: 7.5 } }
				: p
		);
		const under: Record<string, string> = {
			"gen_ai.request.model": "claude-sonnet-4-5",
			"gen_ai.provider.name": "anthropic",
			"gen_ai.usage.input_tokens": "150000",
			"gen_ai.usage.output_tokens": "10000",
			"gen_ai.usage.cache_read.input_tokens": "50000",
		};
		expect(priceSpanAttributes(under, long)).toBe(true);
		// Prompt 200k (input excludes cache) is not over the threshold.
		expect(Number(under[ATTR.cost])).toBeCloseTo(0.45 + 0.15 + 0.015, 6);

		const over: Record<string, string> = {
			...under,
			"gen_ai.usage.cache_read.input_tokens": "60000",
			"gen_ai.usage.cache_creation.input_tokens": "20000",
			"gen_ai.usage.cache_creation_1h.input_tokens": "20000",
		};
		delete over[ATTR.cost];
		expect(priceSpanAttributes(over, long)).toBe(true);
		// Prompt 230k: 150k in @6 + 10k out @22.5 + 60k read @0.6 + 20k write @7.5
		// (no long-context one-hour rate is published, so the write rate).
		expect(Number(over[ATTR.cost])).toBeCloseTo(0.9 + 0.225 + 0.036 + 0.15, 6);
	});

	it("skips tool spans, unknown models and spans without tokens", () => {
		expect(
			priceSpanAttributes(
				{ "gen_ai.operation.name": "execute_tool", "gen_ai.request.model": "gpt-4o", "gen_ai.usage.input_tokens": "5" },
				prices
			)
		).toBe(false);
		expect(priceSpanAttributes({ "gen_ai.request.model": "mystery-9", "gen_ai.usage.input_tokens": "5" }, prices)).toBe(false);
		expect(priceSpanAttributes({ "gen_ai.request.model": "gpt-4o" }, prices)).toBe(false);
	});
});

describe("enrichTraceRows / enrichLogRows", () => {
	it("runs mapping, redaction and pricing in order on trace rows", () => {
		const row = {
			SpanAttributes: {
				"ai.model.id": "gpt-4o",
				"ai.model.provider": "openai",
				"ai.usage.promptTokens": "1000000",
				"ai.usage.completionTokens": "0",
				"ai.prompt": `key ${fakeGitHubToken}`,
			} as Record<string, string>,
			ResourceAttributes: { "service.name": "app" } as Record<string, string>,
			"Events.Attributes": [{ note: fakeAwsKeyId }],
		};
		const summary = enrichTraceRows([row], { policy: DEFAULT_INGEST_PIPELINE_POLICY, prices });
		expect(summary.mapped).toBeGreaterThan(0);
		expect(summary.redacted).toBe(2);
		expect(summary.priced).toBe(1);
		expect(row.SpanAttributes["ai.prompt"]).toBe("key [REDACTED]");
		expect(row["Events.Attributes"][0].note).toBe("[REDACTED]");
		expect(Number(row.SpanAttributes[ATTR.cost])).toBeCloseTo(2.5, 6);
	});

	it("does nothing a policy switches off", () => {
		const row = {
			SpanAttributes: { "ai.model.id": "gpt-4o", "ai.usage.promptTokens": "10", secret: fakeGitHubToken } as Record<string, string>,
			ResourceAttributes: {} as Record<string, string>,
		};
		const summary = enrichTraceRows([row], {
			policy: { ...DEFAULT_INGEST_PIPELINE_POLICY, mapVendorAttributes: false, redactSecrets: false, priceAtIngest: false },
			prices,
		});
		expect(summary).toEqual({ mapped: 0, redacted: 0, priced: 0 });
		expect(row.SpanAttributes["gen_ai.request.model"]).toBeUndefined();
		expect(row.SpanAttributes.secret).toBe(fakeGitHubToken);
	});

	it("scrubs log bodies and attributes", () => {
		const row = {
			Body: `token ${fakeGitHubToken}`,
			LogAttributes: { k: fakeAwsKeyId },
			ResourceAttributes: { "service.name": "app" },
		};
		const summary = enrichLogRows([row], { policy: DEFAULT_INGEST_PIPELINE_POLICY });
		expect(summary.redacted).toBe(2);
		expect(row.Body).toBe("token [REDACTED]");
		expect(row.LogAttributes.k).toBe("[REDACTED]");
	});
});
