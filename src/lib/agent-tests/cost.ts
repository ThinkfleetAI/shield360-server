import { randomBytes } from "crypto";
import type { ingestOtlp } from "@/lib/platform/otlp/write";
import type { ModelPrice } from "@/lib/platform/collector/pricing";
import { consoleLog } from "@/utils/log";
import type { Usage } from "./model";

// What a run cost, and where that cost shows up.
//
// Each model call a run made is priced from the tenant's own Manage Models
// prices — the table ingest uses — and written into the tenant's telemetry as
// a gen_ai span from the service "shield360-agent-tests", through the same
// write path as OTLP ingest. Costs and usage pages then count agent tests like
// any other application. Nothing is written for an endpoint target: its model
// calls happen in the customer's own system, which reports them itself.

export const AGENT_TESTS_SERVICE = "shield360-agent-tests";

export type PricedUsage = Usage & { cost: number | null };

// The attribute names ingest prices spans by (lib/platform/otlp/enrich/pricing.ts).
const ATTR = {
	requestModel: "gen_ai.request.model",
	provider: "gen_ai.provider.name",
	system: "gen_ai.system",
	operation: "gen_ai.operation.name",
	inputTokens: "gen_ai.usage.input_tokens",
	outputTokens: "gen_ai.usage.output_tokens",
	cost: "gen_ai.usage.cost",
} as const;

export type PriceLoader = (tenantId: string) => Promise<ModelPrice[]>;

export async function priceUsage(tenantId: string, calls: Usage[], loadPrices?: PriceLoader): Promise<{ calls: PricedUsage[]; total: number | null }> {
	if (!calls.length) return { calls: [], total: null };
	// Loaded here: the pricing and ingest modules bring the ClickHouse client with them.
	const { priceSpanAttributes, priceTableFor } = await import("@/lib/platform/otlp/enrich/pricing");
	let prices: ModelPrice[] = [];
	try {
		prices = await (loadPrices || priceTableFor)(tenantId);
	} catch {
		prices = [];
	}
	let total: number | null = null;
	const priced = calls.map((call) => {
		const attrs: Record<string, string> = {
			[ATTR.requestModel]: call.model,
			[ATTR.provider]: call.provider === "gemini" ? "google" : call.provider,
			[ATTR.operation]: "chat",
			[ATTR.inputTokens]: String(call.inputTokens),
			[ATTR.outputTokens]: String(call.outputTokens),
		};
		const cost = priceSpanAttributes(attrs, prices) ? Number(attrs[ATTR.cost]) : null;
		if (cost !== null && Number.isFinite(cost)) total = (total ?? 0) + cost;
		return { ...call, cost: cost !== null && Number.isFinite(cost) ? cost : null };
	});
	return { calls: priced, total };
}

const hex = (bytes: number) => randomBytes(bytes).toString("hex");
const nanos = (date: Date) => String(BigInt(date.getTime()) * BigInt(1_000_000));

/** The OTLP/JSON export request for a run's model calls. */
export function usageSpans(run: { id: string; suiteId: string; startedAt: Date; finishedAt: Date }, calls: PricedUsage[]) {
	const traceId = hex(16);
	const attr = (key: string, value: string | number) =>
		typeof value === "number" ? { key, value: Number.isInteger(value) ? { intValue: String(value) } : { doubleValue: value } } : { key, value: { stringValue: value } };
	return {
		resourceSpans: [
			{
				resource: { attributes: [attr("service.name", AGENT_TESTS_SERVICE), attr("telemetry.sdk.name", "shield360")] },
				scopeSpans: [
					{
						scope: { name: "shield360.agent-tests" },
						spans: calls.map((call) => ({
							traceId,
							spanId: hex(8),
							name: `chat ${call.model}`,
							kind: 3,
							startTimeUnixNano: nanos(run.startedAt),
							endTimeUnixNano: nanos(run.finishedAt),
							attributes: [
								attr(ATTR.system, call.provider),
								attr(ATTR.provider, call.provider),
								attr(ATTR.requestModel, call.model),
								attr(ATTR.operation, "chat"),
								attr(ATTR.inputTokens, call.inputTokens),
								attr(ATTR.outputTokens, call.outputTokens),
								...(call.cost !== null ? [attr(ATTR.cost, call.cost)] : []),
								attr("gen_ai.application_name", AGENT_TESTS_SERVICE),
								attr("shield360.agent_test.run_id", run.id),
								attr("shield360.agent_test.suite_id", run.suiteId),
								attr("shield360.agent_test.purpose", call.purpose),
							],
							status: { code: 1 },
						})),
					},
				],
			},
		],
	};
}

/** Writes a run's model usage into the tenant's telemetry. Best effort: a failure is logged, not raised. */
export async function recordUsage(
	tenantId: string,
	run: { id: string; suiteId: string; startedAt: Date; finishedAt: Date },
	calls: PricedUsage[],
	write?: typeof ingestOtlp
): Promise<void> {
	if (!calls.length) return;
	try {
		const ingest = write || (await import("@/lib/platform/otlp/write")).ingestOtlp;
		const bytes = new TextEncoder().encode(JSON.stringify(usageSpans(run, calls)));
		const outcome = await ingest({ signal: "traces", bytes, contentType: "application/json", databaseConfigId: tenantId });
		if (!outcome.ok) consoleLog(`Agent test usage was not recorded: ${outcome.reason}`);
	} catch (error) {
		consoleLog(`Agent test usage was not recorded: ${error instanceof Error ? error.message : String(error)}`);
	}
}
