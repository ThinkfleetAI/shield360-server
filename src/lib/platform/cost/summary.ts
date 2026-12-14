import { MetricParams } from "@/lib/platform/common";
import { getCollectorSpend } from "@/lib/platform/collector/cost";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { getTotalCost } from "@/lib/platform/llm/cost";
import { getEvaluationAnalytics } from "@/lib/platform/evaluation/analytics";
import { getOpengroundTotalCost } from "@/lib/platform/openground/cost-analytics";
import { getCodingAgentsTotalCost } from "@/lib/platform/coding-agents/cost";
import { getOtterTotalCost } from "@/lib/platform/chat/cost";
import { getSpendSummary } from "@/lib/platform/collector/spend-report";
import { readAiCost } from "@/lib/platform/spend/ai-cost";

function firstRow(data: unknown): Record<string, number> {
	if (Array.isArray(data) && data[0] && typeof data[0] === "object") {
		return data[0] as Record<string, number>;
	}
	return {};
}

/**
 * Company-wide AI cost rollup. Buckets are mutually exclusive:
 * - llm: instrumented app LLM traffic (otel_traces, coding agents excluded)
 * - coding_agents: coding-agent session rollups (otel_traces)
 * - otter: Rex chat + analysis + prompt improvement (product tables)
 * - evaluations: judge LLM spend (shield360_evaluation)
 * - openground: comparison run provider costs
 * - collector: what the endpoint collector saw — subscription seats and any
 *   metered usage. This is the only bucket whose spend is mostly *not* per
 *   token: a seat costs its money whether anyone types or not, so it is
 *   reported as billed, with what the tokens would have cost at API rates
 *   carried alongside rather than added in.
 *
 * `tenantId` scopes the collector bucket. Without one it is omitted rather
 * than run unscoped.
 *
 * SHIELD: the buckets overlap, so the total is not their sum. The collector
 * reads Claude Code and Codex usage that the coding-agent bucket also counts
 * (at API rates, plan-covered or not), and instrumented apps' calls are in the
 * vendors' bills when those are connected. `total_platform_cost` is the one
 * definition Home, Costs and Executive show (spend/ai-cost.ts); the buckets
 * stay beside it as what each source recorded.
 */
export async function getCostSummary(
	params: MetricParams,
	options: { tenantId?: string } = {}
) {
	const [llmRes, codingRes, otterRes, evaluationsRes, opengroundRes, collectorRes, totals] =
		await Promise.all([
			getTotalCost(params),
			getCodingAgentsTotalCost(params),
			getOtterTotalCost(params),
			getEvaluationAnalytics(params),
			getOpengroundTotalCost(params),
			collectorSpend(params, options.tenantId),
			sharedTotals(params, options.tenantId),
		]);

	const llmRow = firstRow(llmRes.data);
	const codingRow = firstRow(codingRes.data);
	const otterRow = firstRow(otterRes.data);
	const evaluationsRow = firstRow(evaluationsRes.data);
	const opengroundRow = firstRow(opengroundRes.data);

	const llm = Number(llmRow.total_usage_cost) || 0;
	const previousLlm = Number(llmRow.previous_total_usage_cost) || 0;
	const codingAgents = Number(codingRow.total_cost) || 0;
	const previousCodingAgents = Number(codingRow.previous_total_cost) || 0;
	const otter = Number(otterRow.total_cost) || 0;
	const previousOtter = Number(otterRow.previous_total_cost) || 0;
	const evaluations = Number(evaluationsRow.total_cost) || 0;
	const previousEvaluations = Number(evaluationsRow.previous_total_cost) || 0;
	const openground = Number(opengroundRow.total_cost) || 0;
	const previousOpenground = Number(opengroundRow.previous_total_cost) || 0;

	// Never surface partial bucket errors on the top-level payload.
	// useFetchWrapper treats any `err` as a total failure and clears data,
	// which zeroed every Costs summary StatCard when one bucket query failed.
	return {
		data: [
			{
				// Money actually spent: the shared total AI cost. Without a tenant
				// (no collector or bills to read) it is the instrumented sources'
				// recorded cost; coding agents' API-rate value is never in it.
				total_platform_cost: totals ? totals.now : llm + otter + evaluations + openground,
				previous_total_platform_cost: totals ? totals.previous : previousLlm + previousOtter + previousEvaluations + previousOpenground,
				llm_cost: llm,
				previous_llm_cost: previousLlm,
				coding_agents_cost: codingAgents,
				previous_coding_agents_cost: previousCodingAgents,
				otter_cost: otter,
				previous_otter_cost: previousOtter,
				evaluations_cost: evaluations,
				previous_evaluations_cost: previousEvaluations,
				openground_cost: openground,
				previous_openground_cost: previousOpenground,
				collector_cost: collectorRes.billed,
				previous_collector_cost: collectorRes.previousBilled,
				collector_seat_cost: collectorRes.seatCost,
				collector_metered_cost: collectorRes.meteredCost,
				/** What the collected tokens would have cost at list API rates. */
				collector_api_equivalent: collectorRes.apiEquivalent,
				previous_collector_api_equivalent: collectorRes.previousApiEquivalent,
			},
		],
	};
}

/** The shared total AI cost for this window and the one before it, or null without a tenant. */
async function sharedTotals(params: MetricParams, tenantId?: string): Promise<{ now: number; previous: number } | null> {
	if (!isValidTenantId(tenantId)) return null;
	const end = new Date(params.timeLimit?.end || Date.now());
	const start = new Date(params.timeLimit?.start || end.getTime() - 7 * 86400000);
	if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start >= end) return null;
	const previous = { start: new Date(start.getTime() - (end.getTime() - start.getTime())), end: start };
	const total = async (window: { start: Date; end: Date }) => {
		const summary = await getSpendSummary(window, tenantId);
		return (await readAiCost(tenantId, window, summary.totals)).total;
	};
	try {
		const [now, before] = await Promise.all([total({ start, end }), total(previous)]);
		return { now, previous: before };
	} catch {
		return null;
	}
}

/**
 * The collector bucket, for this window and the one before it.
 *
 * Returns zeroes rather than failing the whole summary: one bucket being
 * unavailable should not blank every tile on the page, which is the same
 * reasoning as the partial-error note above.
 */
async function collectorSpend(params: MetricParams, tenantId?: string) {
	const empty = {
		billed: 0,
		previousBilled: 0,
		seatCost: 0,
		meteredCost: 0,
		apiEquivalent: 0,
		previousApiEquivalent: 0,
	};
	if (!isValidTenantId(tenantId)) return empty;

	const end = new Date(params.timeLimit?.end || Date.now());
	const start = new Date(params.timeLimit?.start || end.getTime() - 7 * 86400000);
	if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start >= end) {
		return empty;
	}
	const span = end.getTime() - start.getTime();
	const previous = { start: new Date(start.getTime() - span), end: start };

	try {
		const [now, before] = await Promise.all([
			getCollectorSpend({ start, end }, tenantId),
			getCollectorSpend(previous, tenantId),
		]);
		return {
			billed: now.billed,
			previousBilled: before.billed,
			seatCost: now.seatCost,
			meteredCost: now.meteredCost,
			apiEquivalent: now.apiEquivalent,
			previousApiEquivalent: before.apiEquivalent,
		};
	} catch {
		return empty;
	}
}
