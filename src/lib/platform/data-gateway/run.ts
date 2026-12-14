import getMessage from "@/constants/messages";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { consoleLog } from "@/utils/log";
import { DATA_QUERY_CONTRACT_VERSION } from "./contract";
import { maskValue } from "./mask";
import { planGovernedQuery, type Plan } from "./query";
import { runPlannedQuery } from "./source";
import { authorizationsFor, listDictionary, recordAccess } from "./store";
import { LIMITS, type QueryAnswer, type Receipt } from "./types";
// SHIELD: agent authorization.
import { authorizeDataRead } from "@/lib/platform/agent-authorization/enforce";

// SHIELD: agent data gateway — one governed query, end to end:
//
//   rate limit → plan against the dictionary and the agent's authorizations
//   → run read-only on the environment's own database → mask → drop small
//   aggregate groups → write the access record → answer with the receipt.
//
// Every answer carries the data.query contract version (contract.ts) and a
// receipt with a stable reason code when it is not ok.
//
// Every call writes exactly one access record, refused ones too. The record
// holds field names, counts and the reason, never a row or filter value, and
// nothing here logs either.

export type Caller = {
	tenantId: string;
	agentId: string;
	agentName: string;
	channel: "mcp" | "try_it";
	/** The person running a try-it query. */
	userId?: string | null;
};

const answer = (rows: Record<string, unknown>[], receipt: Receipt): QueryAnswer => ({ contractVersion: DATA_QUERY_CONTRACT_VERSION, rows, receipt });

function applyMasks(plan: Plan, rows: Record<string, unknown>[]): { rows: Record<string, unknown>[]; suppressed: number } {
	let kept = rows;
	let suppressed = 0;
	if (plan.aggregate && plan.groupCountKey) {
		kept = rows.filter((r) => Number(r[plan.groupCountKey!] ?? 0) >= LIMITS.minGroupSize);
		suppressed = rows.length - kept.length;
	}
	const out = kept.slice(0, plan.limit).map((row) => {
		const shaped: Record<string, unknown> = {};
		for (const column of plan.columns) {
			if (column.metric === "count") {
				shaped[column.key] = Number(row[plan.groupCountKey!] ?? 0);
				continue;
			}
			const value = row[column.key];
			shaped[column.key] = column.treatment.kind === "masked" ? maskValue(value, column.treatment.method) : value;
		}
		return shaped;
	});
	return { rows: out, suppressed };
}

async function record(caller: Caller, receipt: Receipt, extra: { authorizationId?: string | null; filterFields: string[]; aggregate: boolean; started: number }): Promise<string | null> {
	try {
		return await recordAccess(caller.tenantId, {
			principalId: caller.agentId,
			principalName: caller.agentName,
			channel: caller.channel,
			userId: caller.userId ?? null,
			authorizationId: extra.authorizationId ?? null,
			purpose: receipt.purpose,
			tableName: receipt.table,
			fieldsClear: receipt.clear,
			fieldsMasked: receipt.masked.map((m) => m.field),
			fieldsDenied: receipt.denied.map((d) => d.field),
			filterFields: extra.filterFields,
			aggregate: extra.aggregate,
			rowCount: receipt.rowCount,
			outcome: receipt.outcome,
			reason: receipt.reason,
			durationMs: Date.now() - extra.started,
		});
	} catch (error) {
		consoleLog(`Data gateway: the access record could not be written: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
		return null;
	}
}

export async function runGovernedQuery(caller: Caller, input: unknown): Promise<QueryAnswer> {
	const started = Date.now();
	const limiterKey = caller.channel === "try_it" ? `data-gateway:user:${caller.userId ?? "anon"}` : `data-gateway:agent:${caller.agentId}`;
	const limit = await getLimiter().consume(limiterKey, LIMITS.queriesPerMinute, 60_000);
	const [dictionary, authorizations] = await Promise.all([listDictionary(caller.tenantId), authorizationsFor(caller.tenantId, caller.agentId)]);
	const planned = planGovernedQuery(input, {
		dictionary,
		authorizations,
		rowCap: caller.channel === "try_it" ? LIMITS.tryItMaxRows : undefined,
	});

	if (!limit.allowed) {
		const receipt: Receipt = { ...(planned.ok ? planned.plan.receipt : planned.receipt), outcome: "denied", reason: getMessage().DATA_GATEWAY_REASON_RATE_LIMITED(Math.ceil(limit.resetMs / 1000)), reasonCode: "rate_limited", rowCount: 0 };
		receipt.recordId = await record(caller, receipt, { filterFields: [], aggregate: false, started });
		return answer([], receipt);
	}

	if (!planned.ok) {
		const receipt = planned.receipt;
		receipt.recordId = await record(caller, receipt, { filterFields: [], aggregate: false, started });
		return answer([], receipt);
	}

	const plan = planned.plan;
	const receipt: Receipt = { ...plan.receipt };
	// SHIELD: agent authorization — the table and the classes of the fields it
	// would return, decided and logged with the agent's other decisions (kill
	// switch, run context). Try-it runs are a person's and are not decided here.
	if (caller.channel === "mcp") {
		const fields = new Set([...receipt.clear, ...receipt.masked.map((f) => f.field)]);
		const classes = plan.table.columns.filter((c) => fields.has(c.name)).map((c) => c.dataClass);
		const authz = await authorizeDataRead({ id: caller.agentId, name: caller.agentName, tenantId: caller.tenantId }, plan.table.tableName, classes, receipt.purpose);
		if (authz.outcome !== "allow") {
			const refused: Receipt = { ...receipt, outcome: "denied", reason: authz.message, reasonCode: "agent_authorization_denied", rowCount: 0 };
			refused.recordId = await record(caller, refused, { authorizationId: plan.authorization.id, filterFields: plan.filterFields, aggregate: plan.aggregate, started });
			return answer([], refused);
		}
	}
	try {
		const raw = await runPlannedQuery(caller.tenantId, plan.sql, plan.params);
		const { rows, suppressed } = applyMasks(plan, raw);
		if (receipt.aggregate) receipt.aggregate = { ...receipt.aggregate, suppressedGroups: suppressed };
		receipt.rowCount = rows.length;
		receipt.outcome = "ok";
		receipt.reason = "";
		receipt.reasonCode = null;
		receipt.recordId = await record(caller, receipt, { authorizationId: plan.authorization.id, filterFields: plan.filterFields, aggregate: plan.aggregate, started });
		return answer(rows, receipt);
	} catch (error) {
		// The source's own error text can quote values; only its error code is logged, and nothing reaches the answer or the record.
		const code = /Code:\s*(\d+)/.exec(String(error instanceof Error ? error.message : error))?.[1] ?? "unknown";
		consoleLog(`Data gateway: a governed read failed on ${plan.table.tableName} (ClickHouse code ${code}).`);
		receipt.outcome = "error";
		receipt.reason = getMessage().DATA_GATEWAY_REASON_SOURCE_ERROR;
		receipt.reasonCode = "source_error";
		receipt.rowCount = 0;
		receipt.recordId = await record(caller, receipt, { authorizationId: plan.authorization.id, filterFields: plan.filterFields, aggregate: plan.aggregate, started });
		return answer([], receipt);
	}
}
