// SHIELD: AI system impact assessments — the reads behind the pre-fill.
//
// Each read is what its own page already reads, for the one environment
// (database config) the request resolved to, over the chosen period:
//
//   inventory         the AI inventory assembled over the period (inventory/)
//   directory         each collector user's department (identity/read.ts)
//   data_protection   the guard events, as the violations feed reads them
//   prompt_injection  the injection events, as the violations feed reads them
//   agent_access      the agent's live grants and the least-privilege review
//   evaluations       evaluations of the application's spans
//   risk_register     risks linked to the asset, and findings linked to those
//
// A read that fails is null and its facts say unavailable; the rest are still
// built (facts.ts). Every ClickHouse read carries the tenant predicate.

import prisma from "@/lib/prisma";
import { getApprovedModelsPolicy } from "@/lib/platform/governance/approved-models";
import { assembleInventory } from "@/lib/platform/governance/inventory/assemble";
import { loadRecords } from "@/lib/platform/governance/inventory/records";
import { readInventorySources } from "@/lib/platform/governance/inventory/sources";
import type { InventoryAsset } from "@/lib/platform/governance/inventory/types";
import { FEED_CATEGORIES, SOURCES, sourceWhere } from "@/lib/platform/compliance/violations-feed";
import { ch, num, readCollector, type Window } from "@/lib/platform/collector/queries";
import { dataCollector, OTEL_TRACES_TABLE_NAME } from "@/lib/platform/common";
import { SHIELD360_EVALUATION_TABLE_NAME } from "@/lib/platform/evaluation/table-details";
import { EVALUATION_SOURCE } from "@/constants/evaluation-sources";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { consoleLog } from "@/utils/log";
import { buildFacts, type AccessInput, type EvaluationRow, type FactInputs, type GuardInput, type InjectionRow, type LinkedFinding, type LinkedRisk } from "./facts";
import type { ImpactFacts } from "./types";

const DAY_MS = 86_400_000;
const MAX_GROUPS = 2000;
const missingTable = (err: unknown) => /UNKNOWN_TABLE|doesn't exist|does not exist/i.test(err instanceof Error ? err.message : String(err));

type Raw = Record<string, unknown>;

export type FactReaders = {
	inventory: (tenantId: string, now: Date, days: number) => Promise<InventoryAsset[]>;
	departments: (tenantId: string) => Promise<Map<string, string>>;
	guard: (tenantId: string, window: Window) => Promise<GuardInput>;
	injection: (tenantId: string, window: Window) => Promise<InjectionRow[]>;
	access: (tenantId: string, agentId: string, now: Date, days: number) => Promise<AccessInput>;
	evaluations: (tenantId: string, serviceName: string, window: Window) => Promise<EvaluationRow[]>;
	risks: (tenantId: string, assetKey: string) => Promise<{ risks: LinkedRisk[]; findings: LinkedFinding[] }>;
};

async function inventoryOverPeriod(tenantId: string, now: Date, days: number): Promise<InventoryAsset[]> {
	const [policy, records, sources] = await Promise.all([getApprovedModelsPolicy(tenantId), loadRecords(tenantId), readInventorySources(tenantId, now, days)]);
	return assembleInventory(sources.input, policy, records, now);
}

async function departments(tenantId: string): Promise<Map<string, string>> {
	const { departmentsByUser } = await import("@/lib/platform/identity/read");
	return departmentsByUser(tenantId);
}

async function guardCounts(tenantId: string, window: Window): Promise<GuardInput> {
	const source = SOURCES.find((s) => s.key === "guard")!;
	const where = sourceWhere(source, tenantId, window, { category: "sensitive_data" }, FEED_CATEGORIES);
	if (!where) return { outcomes: [], kinds: [] };
	try {
		const [outcomes, kinds] = await Promise.all([
			readCollector<Raw>(
				`SELECT client, ${source.outcomeSql} AS o, count() AS n FROM ${source.table} FINAL WHERE ${where} GROUP BY client, o ORDER BY n DESC LIMIT ${MAX_GROUPS}`,
				tenantId
			),
			readCollector<Raw>(
				`SELECT client, kind, count() AS n FROM ${source.table} FINAL ARRAY JOIN splitByChar(',', kinds) AS kind WHERE ${where} AND ${source.outcomeSql} != 'allowed' AND kind != '' GROUP BY client, kind ORDER BY n DESC LIMIT ${MAX_GROUPS}`,
				tenantId
			),
		]);
		return {
			outcomes: outcomes.map((r) => ({ client: String(r.client ?? ""), outcome: String(r.o ?? ""), events: num(r.n) })),
			kinds: kinds.map((r) => ({ client: String(r.client ?? ""), kind: String(r.kind ?? "").slice(0, 60), events: num(r.n) })),
		};
	} catch (err) {
		if (missingTable(err)) return { outcomes: [], kinds: [] };
		throw err;
	}
}

async function injectionCounts(tenantId: string, window: Window): Promise<InjectionRow[]> {
	const source = SOURCES.find((s) => s.key === "injection")!;
	const where = sourceWhere(source, tenantId, window, {}, FEED_CATEGORIES);
	if (!where) return [];
	try {
		const rows = await readCollector<Raw>(
			`SELECT client, agent_name AS agent, ${source.outcomeSql} AS o, count() AS n FROM ${source.table} FINAL WHERE ${where} GROUP BY client, agent, o ORDER BY n DESC LIMIT ${MAX_GROUPS}`,
			tenantId
		);
		return rows.map((r) => ({ client: String(r.client ?? ""), agent: String(r.agent ?? ""), outcome: String(r.o ?? ""), events: num(r.n) }));
	} catch (err) {
		if (missingTable(err)) return [];
		throw err;
	}
}

async function agentAccess(tenantId: string, agentId: string, now: Date, days: number): Promise<AccessInput> {
	const { leastPrivilege } = await import("@/lib/platform/agent-gateway/least-privilege");
	const [grants, review] = await Promise.all([
		prisma.agentGrant.findMany({
			where: { databaseConfigId: tenantId, agentId, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
			select: { resourceId: true, tools: true },
			take: 500,
		}),
		leastPrivilege(tenantId, now, days),
	]);
	return {
		grants: grants.map((g) => ({ resourceId: g.resourceId, tools: g.tools })),
		findings: review.findings.filter((f) => f.agentId === agentId).map((f) => ({ issue: f.issue, tools: f.tools })),
	};
}

async function evaluationCounts(tenantId: string, serviceName: string, window: Window): Promise<EvaluationRow[]> {
	const excluded = `('${EVALUATION_SOURCE.MANUAL_FEEDBACK}', '${EVALUATION_SOURCE.AUTO_SKIPPED}')`;
	const query = `SELECT evaluationData.evaluation AS evaluation, count() AS runs, countIf(evaluationData.verdict = 'yes') AS flagged
		FROM ${SHIELD360_EVALUATION_TABLE_NAME}
		ARRAY JOIN evaluationData
		WHERE created_at >= ${ch(window.start)} AND created_at <= ${ch(window.end)} AND meta['source'] NOT IN ${excluded}
			AND span_id IN (SELECT SpanId FROM ${OTEL_TRACES_TABLE_NAME} WHERE ServiceName = '${esc(serviceName)}' AND Timestamp >= ${ch(window.start)} AND Timestamp <= ${ch(window.end)})
		GROUP BY evaluation ORDER BY runs DESC LIMIT 50`;
	const { data, err } = await dataCollector({ query }, "query", tenantId);
	if (err) {
		if (missingTable(err)) return [];
		throw err instanceof Error ? err : new Error(String(err));
	}
	return (Array.isArray(data) ? data : []).map((r: Raw) => ({ evaluation: String(r.evaluation ?? "").slice(0, 80), runs: num(r.runs), flagged: num(r.flagged) }));
}

async function linkedRisks(tenantId: string, assetKey: string): Promise<{ risks: LinkedRisk[]; findings: LinkedFinding[] }> {
	const { riskLevel, riskScore } = await import("@/lib/platform/governance/risk/types");
	const rows = await prisma.aiRisk.findMany({
		where: { databaseConfigId: tenantId, assetKeys: { has: assetKey } },
		select: { id: true, category: true, likelihood: true, impact: true, status: true },
		orderBy: { createdAt: "asc" },
		take: 200,
	});
	const findings = rows.length
		? await prisma.complianceFinding.findMany({
				where: { databaseConfigId: tenantId, riskId: { in: rows.map((r) => r.id) } },
				select: { id: true, severity: true, status: true },
				orderBy: { createdAt: "asc" },
				take: 200,
			})
		: [];
	return {
		risks: rows.map((r) => ({ id: r.id, category: r.category, level: riskLevel(riskScore(r.likelihood, r.impact)), status: r.status })),
		findings: findings.map((f) => ({ id: f.id, severity: f.severity, status: f.status })),
	};
}

export const liveReaders: FactReaders = {
	inventory: inventoryOverPeriod,
	departments,
	guard: guardCounts,
	injection: injectionCounts,
	access: agentAccess,
	evaluations: evaluationCounts,
	risks: linkedRisks,
};

/** Reads every source for one asset over the period and builds its facts. Never throws for a source that fails. */
export async function readFacts(tenantId: string, assetKey: string, periodDays: number, now = new Date(), readers: FactReaders = liveReaders): Promise<ImpactFacts> {
	const window: Window = { start: new Date(now.getTime() - periodDays * DAY_MS), end: now };
	const attempt = async <T>(name: string, read: () => Promise<T>): Promise<T | null> => {
		try {
			return await read();
		} catch (err) {
			consoleLog(`Impact assessment: ${name} could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
			return null;
		}
	};
	const assets = await attempt("inventory", () => readers.inventory(tenantId, now, periodDays));
	const asset = assets?.find((a) => a.key === assetKey) ?? null;
	const prefix = assetKey.slice(0, assetKey.indexOf(":"));
	const serviceName = prefix === "otel" ? asset?.evidence.find((e) => e.source === "traces")?.name ?? "" : "";
	// An agent sending traces may also be registered in the gateway: its grants are that identity's.
	const linkedGateway = prefix === "otel" ? (assets ?? []).find((a) => a.key.startsWith("gateway:") && a.related.includes(assetKey)) : null;
	const accessAgentId = prefix === "gateway" ? assetKey.slice(prefix.length + 1) : linkedGateway ? linkedGateway.key.slice("gateway:".length) : "";

	const [departmentsMap, guard, injection, access, evaluations, linked] = await Promise.all([
		attempt("directory", () => readers.departments(tenantId)),
		attempt("data protection", () => readers.guard(tenantId, window)),
		attempt("prompt injection", () => readers.injection(tenantId, window)),
		accessAgentId ? attempt("agent access", () => readers.access(tenantId, accessAgentId, now, periodDays)) : Promise.resolve("not_applicable" as const),
		// Evaluations run on an application's spans: without traces there is nothing to evaluate.
		serviceName ? attempt("evaluations", () => readers.evaluations(tenantId, serviceName, window)) : Promise.resolve(prefix === "otel" && !assets ? null : ("not_applicable" as const)),
		attempt("risk register", () => readers.risks(tenantId, assetKey)),
	]);

	const inputs: FactInputs = {
		key: assetKey,
		periodDays,
		now,
		assets,
		departments: departmentsMap,
		guard,
		injection,
		access,
		evaluations,
		risks: linked?.risks ?? null,
		findings: linked?.findings ?? null,
	};
	return buildFacts(inputs);
}
