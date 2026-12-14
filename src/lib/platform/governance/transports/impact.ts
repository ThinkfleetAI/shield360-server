// SHIELD: transports — what a transport would touch, read live from the
// target environment: who uses each artifact, what an approved-model change
// would cost or save, and the latest evaluation of a prompt version. Counts,
// names of services and API keys, prices — never prompt or response content.
//
// Every part is best effort: a part that cannot be read is reported as
// unavailable, and the rest of the panel still shows.

import prisma from "@/lib/prisma";
import { escapeClickHouseString } from "@/lib/clickhouse-escape";
import { dataCollector } from "@/lib/platform/common";
import { readTraces } from "@/lib/platform/analyst/stories/gather";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { loadModelPrices, matchModelPrice, type ModelPrice } from "@/lib/platform/collector/pricing";
import { isApproved, type ApprovedModelsPolicy } from "@/lib/platform/governance/approved-models-policy";
import { normalizeVendor } from "@/lib/platform/collector/ai-catalog";
import { SHIELD360_PROMPTS_TABLE_NAME, SHIELD360_PROMPT_VERSION_DOWNLOADS_TABLE_NAME } from "@/lib/platform/prompt/table-details";
import type { ApprovedModelsSnapshot, PromptSnapshot, TransportItem, TransportView } from "./types";

export const IMPACT_WINDOW_DAYS = 7;
const DOWNLOAD_WINDOW_DAYS = 30;
const DAYS_PER_MONTH = 30;

export type UseRow = { kind: "service" | "api_key"; name: string; calls: number; detail?: string };

export type CostImpact = {
	model: string;
	replacement: string;
	/** Calls of `model` in the target over the window. */
	calls: number;
	perCallBefore: number;
	perCallAfter: number;
	/** (after − before) × calls, scaled to a month. Negative is a saving. */
	monthlyDelta: number;
};

export type EvalResult = { suite: string; status: string; passRate: number | null; passed: number; failed: number; regressions: number; finishedAt: string | null };

export type ItemImpact = {
	itemId: string;
	whereUsed: UseRow[] | null;
	/** Models whose approval changes, with the calls they had. */
	approvalChanges?: { model: string; vendor: string; approvedBefore: boolean; approvedAfter: boolean; calls: number }[];
	cost?: CostImpact[] | null;
	evaluation?: EvalResult | null;
	/** Enrolled computers the environment's policy applies to. */
	devices?: number | null;
};

export type TransportImpact = { windowDays: number; items: ItemImpact[] };

type ModelUse = { service: string; model: string; calls: number; avgIn: number; avgOut: number; avgCost: number };

const num = (v: unknown) => {
	const n = Number(v);
	return Number.isFinite(n) ? n : 0;
};

const MODEL_SQL = `coalesce(nullIf(SpanAttributes['gen_ai.request.model'], ''), nullIf(SpanAttributes['gen_ai.response.model'], ''), '')`;
const SERVICE_SQL = `coalesce(nullIf(ServiceName, ''), nullIf(ResourceAttributes['service.name'], ''), nullIf(SpanAttributes['gen_ai.application_name'], ''), '')`;

/** Model calls by service and model in the target over the window. */
export async function modelUse(databaseConfigId: string, days = IMPACT_WINDOW_DAYS): Promise<ModelUse[]> {
	const rows = await readTraces(
		`SELECT ${SERVICE_SQL} AS service, ${MODEL_SQL} AS model, count() AS calls,
			avg(toFloat64OrZero(SpanAttributes['gen_ai.usage.input_tokens'])) AS avg_in,
			avg(toFloat64OrZero(SpanAttributes['gen_ai.usage.output_tokens'])) AS avg_out,
			avg(toFloat64OrZero(SpanAttributes['gen_ai.usage.cost'])) AS avg_cost
		FROM ${OTEL_TABLES.traces}
		WHERE Timestamp >= now() - INTERVAL ${Math.max(1, Math.floor(days))} DAY AND ${MODEL_SQL} != ''
		GROUP BY service, model
		ORDER BY calls DESC
		LIMIT 500`,
		databaseConfigId
	);
	return rows.map((r) => ({ service: String(r.service ?? ""), model: String(r.model ?? ""), calls: num(r.calls), avgIn: num(r.avg_in), avgOut: num(r.avg_out), avgCost: num(r.avg_cost) }));
}

const perCall = (price: ModelPrice | null, avgIn: number, avgOut: number) => (price ? (avgIn * price.input + avgOut * price.output) / 1_000_000 : null);

const concrete = (pattern: string) => !!pattern && !pattern.includes("*");

/**
 * Models approved before and not after (or the other way), with their calls;
 * and for each one losing approval, the cost of moving its calls to a model
 * the change approves (the first concrete model added, from the same vendor
 * when there is one), at the target's prices.
 */
export function approvedModelsImpact(
	before: ApprovedModelsSnapshot,
	after: ApprovedModelsSnapshot,
	use: ModelUse[],
	prices: ModelPrice[],
	vendorForModel: (model: string) => string = () => ""
): Pick<ItemImpact, "approvalChanges" | "cost" | "whereUsed"> {
	const policy = (s: ApprovedModelsSnapshot): ApprovedModelsPolicy => ({ enabled: !!s.enabled, providers: s.providers ?? [], models: s.models ?? [] });
	const b = policy(before);
	const a = policy(after);
	const byModel = new Map<string, { vendor: string; calls: number; avgIn: number; avgOut: number; services: Set<string> }>();
	for (const u of use) {
		const vendor = normalizeVendor(vendorForModel(u.model) || "");
		const row = byModel.get(u.model) ?? { vendor, calls: 0, avgIn: 0, avgOut: 0, services: new Set<string>() };
		const total = row.calls + u.calls;
		row.avgIn = total ? (row.avgIn * row.calls + u.avgIn * u.calls) / total : 0;
		row.avgOut = total ? (row.avgOut * row.calls + u.avgOut * u.calls) / total : 0;
		row.calls = total;
		if (u.service) row.services.add(u.service);
		byModel.set(u.model, row);
	}
	const changes: NonNullable<ItemImpact["approvalChanges"]> = [];
	const whereUsed: UseRow[] = [];
	const cost: CostImpact[] = [];
	const added = (after.models ?? []).filter((m) => !(before.models ?? []).includes(m)).filter(concrete);
	byModel.forEach((row, model) => {
		const approvedBefore = isApproved(b, row.vendor, model);
		const approvedAfter = isApproved(a, row.vendor, model);
		if (approvedBefore === approvedAfter) return;
		changes.push({ model, vendor: row.vendor, approvedBefore, approvedAfter, calls: row.calls });
		row.services.forEach((service) => {
			const calls = use.filter((u) => u.service === service && u.model === model).reduce((s, u) => s + u.calls, 0);
			whereUsed.push({ kind: "service", name: service, calls, detail: model });
		});
		if (approvedBefore && !approvedAfter && added.length) {
			const replacement = added.find((m) => normalizeVendor(vendorForModel(m) || "") === row.vendor) ?? added[0];
			const pb = perCall(matchModelPrice(model, prices).price, row.avgIn, row.avgOut);
			const pa = perCall(matchModelPrice(replacement, prices).price, row.avgIn, row.avgOut);
			if (pb !== null && pa !== null) {
				const weekly = (pa - pb) * row.calls;
				cost.push({ model, replacement, calls: row.calls, perCallBefore: pb, perCallAfter: pa, monthlyDelta: (weekly * DAYS_PER_MONTH) / IMPACT_WINDOW_DAYS });
			}
		}
	});
	changes.sort((x, y) => y.calls - x.calls || x.model.localeCompare(y.model));
	whereUsed.sort((x, y) => y.calls - x.calls || x.name.localeCompare(y.name));
	return { approvalChanges: changes, cost, whereUsed };
}

/** API keys that fetched the prompt through the SDK in the last 30 days, and services named like it. */
async function promptUse(name: string, databaseConfigId: string, use: ModelUse[] | null): Promise<UseRow[]> {
	const out: UseRow[] = [];
	const query = `SELECT JSONExtractString(d.meta_properties, 'apiKeyId') AS key, d.download_source AS source, count() AS n
		FROM ${SHIELD360_PROMPT_VERSION_DOWNLOADS_TABLE_NAME} d
		INNER JOIN ${SHIELD360_PROMPTS_TABLE_NAME} p ON p.id = d.prompt_id
		WHERE p.name = '${escapeClickHouseString(name)}' AND d.downloaded_at >= now() - INTERVAL ${DOWNLOAD_WINDOW_DAYS} DAY
		GROUP BY key, source
		ORDER BY n DESC
		LIMIT 20`;
	const { data } = await dataCollector({ query }, "query", databaseConfigId);
	const rows = Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
	const keyIds = rows.map((r) => String(r.key ?? "")).filter(Boolean);
	const keys = keyIds.length
		? await prisma.aPIKeys.findMany({ where: { id: { in: keyIds }, databaseConfigId }, select: { id: true, name: true } }).catch(() => [])
		: [];
	const nameOf = new Map(keys.map((k) => [k.id, k.name]));
	for (const r of rows) {
		const key = String(r.key ?? "");
		out.push({ kind: "api_key", name: nameOf.get(key) || String(r.source ?? "api"), calls: num(r.n), detail: String(r.source ?? "") });
	}
	// Telemetry carries no prompt name: a service called like the prompt is the next best sign.
	const wanted = name.toLowerCase();
	const services = new Map<string, number>();
	for (const u of use ?? []) if (u.service && u.service.toLowerCase() === wanted) services.set(u.service, (services.get(u.service) ?? 0) + u.calls);
	services.forEach((calls, service) => out.push({ kind: "service", name: service, calls }));
	return out;
}

/** The latest finished agent-test run of a suite whose target is this prompt at this version, in the source environment. */
async function latestEvaluation(name: string, version: string, sourceDatabaseConfigId: string): Promise<EvalResult | null> {
	const targets = await prisma.agentTestTarget.findMany({ where: { databaseConfigId: sourceDatabaseConfigId, kind: "prompt" }, select: { id: true, settings: true } });
	const promptIds = new Set<string>();
	const lookup = await dataCollector(
		{ query: `SELECT toString(id) AS id FROM ${SHIELD360_PROMPTS_TABLE_NAME} WHERE name = '${escapeClickHouseString(name)}' LIMIT 5` },
		"query",
		sourceDatabaseConfigId
	);
	for (const r of Array.isArray(lookup.data) ? (lookup.data as Record<string, unknown>[]) : []) promptIds.add(String(r.id ?? ""));
	const matching = targets
		.filter((t) => {
			const s = (t.settings ?? {}) as Record<string, unknown>;
			return promptIds.has(String(s.promptId ?? "")) && String(s.version ?? "") === version;
		})
		.map((t) => t.id);
	if (!matching.length) return null;
	const run = await prisma.agentTestRun.findFirst({
		where: { targetId: { in: matching }, status: { in: ["passed", "failed", "error", "timeout"] } },
		orderBy: { finishedAt: "desc" },
		select: { status: true, passRate: true, passed: true, failed: true, regressions: true, finishedAt: true, suite: { select: { name: true } } },
	});
	if (!run) return null;
	return {
		suite: run.suite?.name ?? "",
		status: run.status,
		passRate: run.passRate,
		passed: run.passed,
		failed: run.failed,
		regressions: run.regressions,
		finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
	};
}

async function settle<T>(work: () => Promise<T>): Promise<T | null> {
	try {
		return await work();
	} catch {
		return null;
	}
}

export async function transportImpact(transport: TransportView): Promise<TransportImpact> {
	const target = transport.targetDatabaseConfigId;
	const needsUse = transport.items.some((i) => i.artifactType !== "enforcement_policy");
	const use = needsUse ? await settle(() => modelUse(target)) : null;
	const needsPrices = transport.items.some((i) => i.artifactType === "approved_models");
	const prices = needsPrices ? ((await settle(() => loadModelPrices(target))) ?? []) : [];
	const items: ItemImpact[] = [];
	for (const item of transport.items) items.push(await itemImpact(transport, item, use, prices));
	return { windowDays: IMPACT_WINDOW_DAYS, items };
}

async function itemImpact(transport: TransportView, item: TransportItem, use: ModelUse[] | null, prices: ModelPrice[]): Promise<ItemImpact> {
	switch (item.artifactType) {
		case "prompt": {
			const after = item.after as PromptSnapshot;
			const [whereUsed, evaluation] = await Promise.all([
				settle(() => promptUse(item.artifactKey, transport.targetDatabaseConfigId, use)),
				settle(() => latestEvaluation(item.artifactKey, after.version, transport.sourceDatabaseConfigId)),
			]);
			return { itemId: item.id, whereUsed, evaluation };
		}
		case "approved_models": {
			if (!use) return { itemId: item.id, whereUsed: null, approvalChanges: [], cost: null };
			const { vendorForModel } = await import("@/lib/platform/governance/inventory/assemble");
			return { itemId: item.id, ...approvedModelsImpact(item.before as ApprovedModelsSnapshot, item.after as ApprovedModelsSnapshot, use, prices, vendorForModel) };
		}
		case "enforcement_policy": {
			const devices = await settle(() => prisma.collectorDevice.count({ where: { databaseConfigId: transport.targetDatabaseConfigId } }));
			return { itemId: item.id, whereUsed: null, devices };
		}
	}
	return { itemId: item.id, whereUsed: null };
}
