import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { ch, num, readCollector, type Window } from "@/lib/platform/collector/queries";
import { toCsv, type Cell } from "@/lib/platform/collector/spend-export";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { ACTION_TYPES, PRIVILEGE_LEVELS } from "@/lib/platform/provenance/extract";
import { POLICY_DECISIONS, PROVENANCE_RESULTS, PROVENANCE_SOURCES, PROVENANCE_TABLE, type DelegationHop } from "@/lib/platform/provenance/record";

// SHIELD: activity provenance — reading records back: the timeline with its
// filters, one record, one session's steps, exports and the cost of outcomes.
// Every query is scoped to one tenant (readCollector refuses one that is not).

const T = PROVENANCE_TABLE;

/** Rows that are not themselves actions: a session's summary and approvals (joined to actions). */
const NOT_ACTIONS = `action_type NOT IN ('session', 'approval')`;
/** Actions an agent took, as opposed to its model calls. */
const AGENT_ACTIONS = `action_type NOT IN ('session', 'approval', 'model_call', 'ai_request')`;

export type ProvenanceFilters = {
	agent?: string;
	model?: string;
	person?: string;
	host?: string;
	actionType?: string;
	target?: string;
	privilege?: string;
	result?: string;
	policyDecision?: string;
	source?: string;
	sessionId?: string;
	cloudProvider?: string;
	/** Only records with a human approval. */
	approved?: boolean;
	minCostUsd?: number;
	/** Include session summaries, approvals and model calls (the full ledger). */
	all?: boolean;
};

const TEXT = /^[^\u0000-\u001f]{1,256}$/;
const SESSION_ID = /^[A-Za-z0-9._:@/-]{1,128}$/;
const RECORD_ID = /^[0-9a-f]{32}$/;

const pick = <T extends string>(allowed: readonly T[], value: unknown): T | undefined =>
	typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : undefined;
const text = (value: unknown): string | undefined => (typeof value === "string" && TEXT.test(value.trim()) ? value.trim() : undefined);

export const isRecordId = (value: unknown): value is string => typeof value === "string" && RECORD_ID.test(value);
export const isSessionId = (value: unknown): value is string => typeof value === "string" && SESSION_ID.test(value);

/** Filters from query parameters (or a body), keeping only well-formed values. Unknown values are dropped, never passed on. */
export function parseProvenanceFilters(input: URLSearchParams | Record<string, unknown>): ProvenanceFilters {
	const get = (key: string): unknown => (input instanceof URLSearchParams ? input.get(key) ?? undefined : input[key]);
	const minCost = Number(get("minCostUsd"));
	const sessionId = get("sessionId");
	return {
		agent: text(get("agent")),
		model: text(get("model")),
		person: text(get("person")),
		host: text(get("host")),
		actionType: pick(ACTION_TYPES, get("actionType")),
		target: text(get("target")),
		privilege: pick(PRIVILEGE_LEVELS, get("privilege")),
		result: pick(PROVENANCE_RESULTS, get("result")),
		policyDecision: pick(POLICY_DECISIONS, get("policyDecision")),
		source: pick(PROVENANCE_SOURCES, get("source")),
		sessionId: isSessionId(sessionId) ? sessionId : undefined,
		cloudProvider: text(get("cloudProvider")),
		approved: get("approved") === "true" || get("approved") === true ? true : undefined,
		minCostUsd: Number.isFinite(minCost) && minCost > 0 ? minCost : undefined,
		all: get("all") === "true" || get("all") === true ? true : undefined,
	};
}

/** The window from `start`/`end` (ISO) parameters: the last seven days by default, at most 400 days. */
export function parseProvenanceWindow(input: URLSearchParams | Record<string, unknown>): [string | null, Window | null] {
	const get = (key: string): unknown => (input instanceof URLSearchParams ? input.get(key) ?? undefined : input[key]);
	const asDate = (v: unknown) => {
		if (v === undefined || v === null || v === "") return null;
		const d = new Date(v as string);
		return Number.isNaN(d.getTime()) ? undefined : d;
	};
	const end = asDate(get("end"));
	const start = asDate(get("start"));
	if (end === undefined || start === undefined) return ["start and end must be dates.", null];
	const e = end ?? new Date();
	const s = start ?? new Date(e.getTime() - 7 * 86400000);
	if (s >= e) return ["The time range starts after it ends.", null];
	if (e.getTime() - s.getTime() > 400 * 86400000) return ["The time range cannot be longer than 400 days.", null];
	return [null, { start: s, end: e }];
}

/** The WHERE clause for a tenant, window and filters. Every value is escaped or from a fixed list. */
export function whereClause(tenantId: string, window: Window, f: ProvenanceFilters): string {
	const parts = [tenantPredicate(tenantId), `occurred_at >= ${ch(window.start)}`, `occurred_at <= ${ch(window.end)}`];
	if (!f.all && !f.actionType) parts.push(NOT_ACTIONS);
	if (f.agent) parts.push(`agent = '${esc(f.agent)}'`);
	if (f.model) parts.push(`model = '${esc(f.model)}'`);
	if (f.person) parts.push(`(person = '${esc(f.person)}' OR initiating_human = '${esc(f.person)}' OR os_user = '${esc(f.person)}')`);
	if (f.host) parts.push(`host_name = '${esc(f.host)}'`);
	if (f.actionType) parts.push(`action_type = '${f.actionType}'`);
	if (f.privilege) parts.push(`privilege_level = '${f.privilege}'`);
	if (f.result) parts.push(`result = '${f.result}'`);
	if (f.policyDecision) parts.push(`policy_decision = '${f.policyDecision}'`);
	if (f.source) parts.push(`source = '${f.source}'`);
	if (f.sessionId) parts.push(`session_id = '${esc(f.sessionId)}'`);
	if (f.cloudProvider) parts.push(`target_cloud_provider = '${esc(f.cloudProvider)}'`);
	if (f.approved) parts.push(`approval_by != ''`);
	if (f.minCostUsd) parts.push(`cost_usd + tool_cost_usd >= ${Number(f.minCostUsd)}`);
	if (f.target) {
		const t = esc(f.target.toLowerCase());
		parts.push(
			`(positionCaseInsensitive(target_host, '${t}') > 0 OR positionCaseInsensitive(target_resource, '${t}') > 0 OR positionCaseInsensitive(target_database, '${t}') > 0 OR positionCaseInsensitive(target_cloud_account, '${t}') > 0 OR positionCaseInsensitive(target_k8s_context, '${t}') > 0 OR positionCaseInsensitive(target_git_remote, '${t}') > 0)`
		);
	}
	return parts.join(" AND ");
}

export type ProvenanceRow = {
	recordId: string;
	seq: string;
	occurredAt: string;
	endedAt: string;
	durationMs: number;
	source: string;
	agent: string;
	agentVersion: string;
	agentId: string;
	model: string;
	provider: string;
	actionType: string;
	actionTool: string;
	actionText: string;
	actionRetained: boolean;
	target: {
		kind: string;
		host: string;
		resource: string;
		database: string;
		cloudProvider: string;
		cloudAccount: string;
		cloudRegion: string;
		cloudService: string;
		k8sContext: string;
		k8sNamespace: string;
		gitRemote: string;
		pathCategory: string;
	};
	cloudResourceKey: string;
	hostName: string;
	hostId: string;
	containerId: string;
	osType: string;
	osArch: string;
	shell: string;
	runtime: string;
	execEnvironment: string;
	ciProvider: string;
	person: string;
	osUser: string;
	serviceAccount: string;
	cloudIdentity: string;
	privilegeLevel: string;
	privilegeReasons: string[];
	assumedRole: string;
	permissionMode: string;
	result: string;
	exitCode: number | null;
	errorType: string;
	policyDecision: string;
	policySource: string;
	policyName: string;
	approvalDecision: string;
	approvalBy: string;
	approvalAt: string | null;
	approvalSource: string;
	overrideMarker: boolean;
	delegation: DelegationHop[];
	initiatingHuman: string;
	actingPrincipal: string;
	sessionId: string;
	traceId: string;
	spanId: string;
	parentSpanId: string;
	parentSessionId: string;
	runId: string;
	toolCallId: string;
	inputTokens: number;
	outputTokens: number;
	costUsd: number;
	toolCostUsd: number;
	sessionOutcome: string;
	recordHash: string;
	/** SHIELD: the record's place in the tenant's hash chain ("" for records written before it). */
	prevChainHash: string;
	chainHash: string;
};

/**
 * Every column a ProvenanceRow is read from. The text forms of seq and the
 * timestamps take new names: ClickHouse substitutes a SELECT alias wherever
 * its name appears, so `toString(occurred_at) AS occurred_at` would turn the
 * window filter and ORDER BY into string comparisons (NO_COMMON_TYPE).
 */
export const PROVENANCE_COLUMNS = `record_id, toString(seq) AS seq_text, toString(occurred_at) AS occurred_at_text, toString(ended_at) AS ended_at_text, duration_ms, source, agent, agent_version, agent_id,
	model, provider, action_type, action_tool, action_text, action_retained, target_kind, target_host, target_resource, target_database,
	target_cloud_provider, target_cloud_account, target_cloud_region, target_cloud_service, target_k8s_context, target_k8s_namespace,
	target_git_remote, target_path_category, cloud_resource_key, host_name, host_id, container_id, os_type, os_arch, shell, runtime,
	exec_environment, ci_provider, person, os_user, service_account, cloud_identity, privilege_level, privilege_reasons, assumed_role,
	permission_mode, result, exit_code, error_type, policy_decision, policy_source, policy_name, approval_decision, approval_by,
	if(isNull(approval_at), '', toString(approval_at)) AS approval_at_text, approval_source, override_marker, delegation, initiating_human, acting_principal,
	session_id, trace_id, span_id, parent_span_id, parent_session_id, run_id, tool_call_id, input_tokens, output_tokens, cost_usd,
	tool_cost_usd, session_outcome, record_hash, prev_chain_hash, chain_hash`;

const s = (v: unknown) => (typeof v === "string" ? v : v === undefined || v === null ? "" : String(v));

function delegationOf(raw: unknown): DelegationHop[] {
	try {
		const parsed = JSON.parse(s(raw) || "[]");
		return Array.isArray(parsed) ? (parsed as DelegationHop[]) : [];
	} catch {
		return [];
	}
}

export function rowOf(r: Record<string, unknown>): ProvenanceRow {
	const exit = r.exit_code;
	return {
		recordId: s(r.record_id),
		seq: s(r.seq_text),
		occurredAt: s(r.occurred_at_text),
		endedAt: s(r.ended_at_text),
		durationMs: num(r.duration_ms),
		source: s(r.source),
		agent: s(r.agent),
		agentVersion: s(r.agent_version),
		agentId: s(r.agent_id),
		model: s(r.model),
		provider: s(r.provider),
		actionType: s(r.action_type),
		actionTool: s(r.action_tool),
		actionText: s(r.action_text),
		actionRetained: num(r.action_retained) === 1,
		target: {
			kind: s(r.target_kind),
			host: s(r.target_host),
			resource: s(r.target_resource),
			database: s(r.target_database),
			cloudProvider: s(r.target_cloud_provider),
			cloudAccount: s(r.target_cloud_account),
			cloudRegion: s(r.target_cloud_region),
			cloudService: s(r.target_cloud_service),
			k8sContext: s(r.target_k8s_context),
			k8sNamespace: s(r.target_k8s_namespace),
			gitRemote: s(r.target_git_remote),
			pathCategory: s(r.target_path_category),
		},
		cloudResourceKey: s(r.cloud_resource_key),
		hostName: s(r.host_name),
		hostId: s(r.host_id),
		containerId: s(r.container_id),
		osType: s(r.os_type),
		osArch: s(r.os_arch),
		shell: s(r.shell),
		runtime: s(r.runtime),
		execEnvironment: s(r.exec_environment),
		ciProvider: s(r.ci_provider),
		person: s(r.person),
		osUser: s(r.os_user),
		serviceAccount: s(r.service_account),
		cloudIdentity: s(r.cloud_identity),
		privilegeLevel: s(r.privilege_level),
		privilegeReasons: Array.isArray(r.privilege_reasons) ? (r.privilege_reasons as unknown[]).map(s) : [],
		assumedRole: s(r.assumed_role),
		permissionMode: s(r.permission_mode),
		result: s(r.result),
		exitCode: exit === null || exit === undefined || exit === "" ? null : num(exit),
		errorType: s(r.error_type),
		policyDecision: s(r.policy_decision),
		policySource: s(r.policy_source),
		policyName: s(r.policy_name),
		approvalDecision: s(r.approval_decision),
		approvalBy: s(r.approval_by),
		approvalAt: s(r.approval_at_text) || null,
		approvalSource: s(r.approval_source),
		overrideMarker: num(r.override_marker) === 1,
		delegation: delegationOf(r.delegation),
		initiatingHuman: s(r.initiating_human),
		actingPrincipal: s(r.acting_principal),
		sessionId: s(r.session_id),
		traceId: s(r.trace_id),
		spanId: s(r.span_id),
		parentSpanId: s(r.parent_span_id),
		parentSessionId: s(r.parent_session_id),
		runId: s(r.run_id),
		toolCallId: s(r.tool_call_id),
		inputTokens: num(r.input_tokens),
		outputTokens: num(r.output_tokens),
		costUsd: num(r.cost_usd),
		toolCostUsd: num(r.tool_cost_usd),
		sessionOutcome: s(r.session_outcome),
		recordHash: s(r.record_hash),
		prevChainHash: s(r.prev_chain_hash),
		chainHash: s(r.chain_hash),
	};
}

export const MAX_PAGE = 500;
export const MAX_EXPORT = 50_000;

/** A page of the timeline, newest first. `before` is the last row of the previous page (occurredAt|recordId). */
export async function listProvenance(
	tenantId: string,
	window: Window,
	filters: ProvenanceFilters,
	options: { limit?: number; before?: string } = {}
): Promise<{ rows: ProvenanceRow[]; next: string | null }> {
	const limit = Math.min(MAX_PAGE, Math.max(1, Math.floor(options.limit || 100)));
	let cursor = "";
	const m = options.before ? /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,9})?)\|([0-9a-f]{32})$/.exec(options.before) : null;
	if (m) cursor = ` AND (occurred_at, record_id) < (toDateTime64('${m[1]}', 3), '${m[2]}')`;
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT ${PROVENANCE_COLUMNS} FROM ${T} FINAL WHERE ${whereClause(tenantId, window, filters)}${cursor}
		 ORDER BY occurred_at DESC, record_id DESC LIMIT ${limit + 1}`,
		tenantId
	);
	const page = rows.slice(0, limit).map(rowOf);
	const last = page[page.length - 1];
	return { rows: page, next: rows.length > limit && last ? `${last.occurredAt}|${last.recordId}` : null };
}

export type ProvenanceSummary = {
	actions: number;
	succeeded: number;
	failed: number;
	denied: number;
	privileged: number;
	approvals: number;
	agents: number;
	people: number;
	options: Record<"agents" | "models" | "people" | "hosts", string[]>;
};

/** Counts for the header and the values the filters offer. */
export async function provenanceSummary(tenantId: string, window: Window, filters: ProvenanceFilters): Promise<ProvenanceSummary> {
	const where = whereClause(tenantId, window, { ...filters, all: true });
	const [row] = await readCollector<Record<string, unknown>>(
		`SELECT
			countIf(${AGENT_ACTIONS}) AS actions,
			countIf(${AGENT_ACTIONS} AND result = 'success') AS succeeded,
			countIf(${AGENT_ACTIONS} AND result = 'failure') AS failed,
			countIf(${NOT_ACTIONS} AND result = 'denied') AS denied,
			countIf(${AGENT_ACTIONS} AND privilege_level != 'standard') AS privileged,
			countIf(approval_by != '') AS approvals,
			uniqExact(agent) AS agents,
			uniqExactIf(initiating_human, initiating_human != '') AS people,
			arraySlice(groupUniqArrayIf(agent, agent != ''), 1, 100) AS agent_options,
			arraySlice(groupUniqArrayIf(model, model != ''), 1, 100) AS model_options,
			arraySlice(groupUniqArrayIf(initiating_human, initiating_human != ''), 1, 200) AS people_options,
			arraySlice(groupUniqArrayIf(host_name, host_name != ''), 1, 200) AS host_options
		 FROM ${T} FINAL WHERE ${where}`,
		tenantId
	);
	const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).map(s).sort() : []);
	return {
		actions: num(row?.actions),
		succeeded: num(row?.succeeded),
		failed: num(row?.failed),
		denied: num(row?.denied),
		privileged: num(row?.privileged),
		approvals: num(row?.approvals),
		agents: num(row?.agents),
		people: num(row?.people),
		options: { agents: list(row?.agent_options), models: list(row?.model_options), people: list(row?.people_options), hosts: list(row?.host_options) },
	};
}

/** One record, with the approvals given for it (matched on its tool-call id). */
export async function getProvenanceRecord(tenantId: string, recordId: string): Promise<{ record: ProvenanceRow; approvals: ProvenanceRow[] } | null> {
	if (!isRecordId(recordId)) return null;
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT ${PROVENANCE_COLUMNS} FROM ${T} FINAL WHERE ${tenantPredicate(tenantId)} AND record_id = '${recordId}' LIMIT 1`,
		tenantId
	);
	if (!rows.length) return null;
	const record = rowOf(rows[0]);
	let approvals: ProvenanceRow[] = [];
	if (record.toolCallId && record.sessionId && record.actionType !== "approval") {
		approvals = (
			await readCollector<Record<string, unknown>>(
				`SELECT ${PROVENANCE_COLUMNS} FROM ${T} FINAL WHERE ${tenantPredicate(tenantId)} AND session_id = '${esc(record.sessionId)}'
				 AND tool_call_id = '${esc(record.toolCallId)}' AND action_type = 'approval' ORDER BY occurred_at LIMIT 20`,
				tenantId
			)
		).map(rowOf);
	}
	return { record, approvals };
}

export type SessionRollup = {
	sessionId: string;
	steps: ProvenanceRow[];
	approvals: ProvenanceRow[];
	summary: ProvenanceRow | null;
	totals: { actions: number; succeeded: number; failed: number; denied: number; inputTokens: number; outputTokens: number; costUsd: number; toolCostUsd: number; durationMs: number };
	delegation: DelegationHop[];
	truncated: boolean;
};

const SESSION_STEP_LIMIT = 2000;

/** A session's steps in order, with what it cost and who approved what. */
export async function getProvenanceSession(tenantId: string, sessionId: string): Promise<SessionRollup | null> {
	if (!isSessionId(sessionId)) return null;
	const rows = (
		await readCollector<Record<string, unknown>>(
			`SELECT ${PROVENANCE_COLUMNS} FROM ${T} FINAL WHERE ${tenantPredicate(tenantId)} AND (session_id = '${esc(sessionId)}' OR parent_session_id = '${esc(sessionId)}')
			 ORDER BY occurred_at, toUInt64(seq), record_id LIMIT ${SESSION_STEP_LIMIT + 1}`,
			tenantId
		)
	).map(rowOf);
	if (!rows.length) return null;
	const truncated = rows.length > SESSION_STEP_LIMIT;
	const all = rows.slice(0, SESSION_STEP_LIMIT);
	const summary = all.find((r) => r.actionType === "session" && r.sessionId === sessionId) || null;
	const approvals = all.filter((r) => r.actionType === "approval");
	const steps = all.filter((r) => r.actionType !== "session" && r.actionType !== "approval");
	const actions = steps.filter((r) => r.actionType !== "model_call" && r.actionType !== "ai_request");
	const stepCost = steps.reduce((sum, r) => sum + r.costUsd, 0);
	const totals = {
		actions: actions.length,
		succeeded: actions.filter((r) => r.result === "success").length,
		failed: actions.filter((r) => r.result === "failure").length,
		denied: steps.filter((r) => r.result === "denied").length,
		inputTokens: Math.max(steps.reduce((sum, r) => sum + r.inputTokens, 0), summary?.inputTokens || 0),
		outputTokens: Math.max(steps.reduce((sum, r) => sum + r.outputTokens, 0), summary?.outputTokens || 0),
		// A session's own total wins where its model calls were not each reported.
		costUsd: Math.max(stepCost, summary?.costUsd || 0),
		toolCostUsd: steps.reduce((sum, r) => sum + r.toolCostUsd, 0),
		durationMs: summary?.durationMs || 0,
	};
	const delegation = (summary || steps[0] || all[0]).delegation;
	return { sessionId, steps, approvals, summary, totals, delegation, truncated };
}

/** Rows for export, oldest first, bounded. */
export async function exportProvenance(tenantId: string, window: Window, filters: ProvenanceFilters): Promise<ProvenanceRow[]> {
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT ${PROVENANCE_COLUMNS} FROM ${T} FINAL WHERE ${whereClause(tenantId, window, filters)} ORDER BY occurred_at, toUInt64(seq), record_id LIMIT ${MAX_EXPORT}`,
		tenantId
	);
	return rows.map(rowOf);
}

/**
 * SHIELD: activity provenance integrity — records by chain position, every
 * kind, unfiltered: an export an auditor can check link by link.
 */
export async function exportProvenanceSeqRange(tenantId: string, from: bigint, to: bigint): Promise<ProvenanceRow[]> {
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT ${PROVENANCE_COLUMNS} FROM ${T} FINAL WHERE ${tenantPredicate(tenantId)} AND chain_hash != '' AND seq >= ${from.toString()} AND seq <= ${to.toString()} ORDER BY seq, record_id LIMIT ${MAX_EXPORT}`,
		tenantId
	);
	return rows.map(rowOf);
}

export const CSV_HEADER = [
	"record_id",
	"occurred_at",
	"ended_at",
	"duration_ms",
	"source",
	"agent",
	"agent_version",
	"model",
	"provider",
	"action_type",
	"action_tool",
	"action_text",
	"target_kind",
	"target_host",
	"target_resource",
	"target_database",
	"target_cloud_provider",
	"target_cloud_account",
	"target_cloud_region",
	"target_k8s_context",
	"target_k8s_namespace",
	"target_git_remote",
	"target_path_category",
	"cloud_resource_key",
	"host_name",
	"host_id",
	"container_id",
	"os_type",
	"os_arch",
	"shell",
	"exec_environment",
	"person",
	"os_user",
	"service_account",
	"cloud_identity",
	"privilege_level",
	"privilege_reasons",
	"assumed_role",
	"permission_mode",
	"result",
	"exit_code",
	"error_type",
	"policy_decision",
	"policy_source",
	"policy_name",
	"approval_decision",
	"approval_by",
	"approval_at",
	"approval_source",
	"override_marker",
	"initiating_human",
	"acting_principal",
	"delegation",
	"session_id",
	"trace_id",
	"span_id",
	"parent_session_id",
	"tool_call_id",
	"input_tokens",
	"output_tokens",
	"cost_usd",
	"tool_cost_usd",
	"session_outcome",
	"record_hash",
	// SHIELD: activity provenance integrity — the hash chain; the checkpoints
	// and public keys are in the JSON export.
	"seq",
	"prev_chain_hash",
	"chain_hash",
	"checkpoint_payload",
	"checkpoint_signature",
	"checkpoint_public_key",
];

/** SHIELD: the checkpoints and keys a CSV export's rows are matched to (verify.ts integrityBundle). */
export type CsvIntegrity = {
	checkpoints: { fromSeq: string; toSeq: string; keyId: string; payload: string; signature: string }[];
	publicKeys: Record<string, string>;
};

export function provenanceCsv(rows: ProvenanceRow[], integrity?: CsvIntegrity): string {
	// SHIELD: each row carries the signed checkpoint covering its seq, if any.
	const covering = (seq: string) => {
		if (!integrity || !/^\d+$/.test(seq)) return undefined;
		const n = BigInt(seq);
		return integrity.checkpoints.find((c) => BigInt(c.fromSeq) <= n && n <= BigInt(c.toSeq));
	};
	const cells: Cell[][] = rows.map((r) => {
		const cp = r.chainHash ? covering(r.seq) : undefined;
		return [
		r.recordId,
		r.occurredAt,
		r.endedAt,
		r.durationMs,
		r.source,
		r.agent,
		r.agentVersion,
		r.model,
		r.provider,
		r.actionType,
		r.actionTool,
		r.actionText,
		r.target.kind,
		r.target.host,
		r.target.resource,
		r.target.database,
		r.target.cloudProvider,
		r.target.cloudAccount,
		r.target.cloudRegion,
		r.target.k8sContext,
		r.target.k8sNamespace,
		r.target.gitRemote,
		r.target.pathCategory,
		r.cloudResourceKey,
		r.hostName,
		r.hostId,
		r.containerId,
		r.osType,
		r.osArch,
		r.shell,
		r.execEnvironment,
		r.person,
		r.osUser,
		r.serviceAccount,
		r.cloudIdentity,
		r.privilegeLevel,
		r.privilegeReasons.join(";"),
		r.assumedRole,
		r.permissionMode,
		r.result,
		r.exitCode === null ? "" : r.exitCode,
		r.errorType,
		r.policyDecision,
		r.policySource,
		r.policyName,
		r.approvalDecision,
		r.approvalBy,
		r.approvalAt || "",
		r.approvalSource,
		r.overrideMarker ? "true" : "false",
		r.initiatingHuman,
		r.actingPrincipal,
		r.delegation.map((h) => `${h.type}:${h.id}`).join(" > "),
		r.sessionId,
		r.traceId,
		r.spanId,
		r.parentSessionId,
		r.toolCallId,
		r.inputTokens,
		r.outputTokens,
		r.costUsd,
		r.toolCostUsd,
		r.sessionOutcome,
		r.recordHash,
		r.seq,
		r.prevChainHash,
		r.chainHash,
		cp?.payload || "",
		cp?.signature || "",
		(cp && integrity?.publicKeys[cp.keyId]) || "",
		];
	});
	return toCsv([CSV_HEADER, ...cells]);
}

// ---------------------------------------------------------------------------
// Cost per outcome

export type CostPerOutcome = {
	window: { start: string; end: string };
	/** AI cost (and tool cost where known) of everything agents did in the window. */
	costOfAutonomyUsd: number;
	toolCostUsd: number;
	actions: number;
	successfulActions: number;
	failedOrDeniedActions: number;
	costPerSuccessfulActionUsd: number | null;
	/**
	 * Cost spent in sessions on actions that failed or were denied: each
	 * session's cost shared evenly across its actions, the failed and denied
	 * shares added up. An allocation, not a measurement.
	 */
	wastedCostUsd: number;
	byOutcome: { outcome: string; sessions: number; costUsd: number; costPerSessionUsd: number }[];
	pullRequests: { merged: number; costUsd: number; costPerMergedPullRequestUsd: number | null };
	/** Tickets are not linked to sessions anywhere yet, so there is no per-ticket figure. */
	ticketsLinked: false;
};

const round = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * What autonomy cost and what it bought, for a window: per successful action,
 * per session outcome and per merged pull request. Callable by the executive
 * view. Sessions are costed once: their model calls' costs, or the session's
 * own total where the calls were not each reported (minimal capture).
 */
export async function costPerOutcome(tenantId: string, window: Window): Promise<CostPerOutcome> {
	const where = `${tenantPredicate(tenantId)} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}`;
	const sessions = await readCollector<Record<string, unknown>>(
		`SELECT
			if(session_id = '', concat('record:', record_id), session_id) AS sid,
			greatest(sumIf(cost_usd, action_type != 'session'), maxIf(cost_usd, action_type = 'session')) AS cost,
			sum(tool_cost_usd) AS tool_cost,
			countIf(${AGENT_ACTIONS}) AS actions,
			countIf(${AGENT_ACTIONS} AND result = 'success') AS ok,
			countIf(${AGENT_ACTIONS} AND result IN ('failure', 'denied')) AS bad,
			anyIf(session_outcome, action_type = 'session' AND session_outcome != '') AS outcome,
			uniqExactIf(target_resource, target_kind = 'git' AND match(target_resource, '/(pull|merge_requests)/')) AS prs
		 FROM ${T} FINAL WHERE ${where}
		 GROUP BY sid
		 LIMIT 100000`,
		tenantId
	);
	let cost = 0;
	let tool = 0;
	let actions = 0;
	let ok = 0;
	let bad = 0;
	let wasted = 0;
	let mergedPrs = 0;
	let mergedCost = 0;
	const outcomes = new Map<string, { sessions: number; cost: number }>();
	for (const r of sessions) {
		const c = num(r.cost);
		const n = num(r.actions);
		const b = num(r.bad);
		cost += c;
		tool += num(r.tool_cost);
		actions += n;
		ok += num(r.ok);
		bad += b;
		if (n > 0 && b > 0) wasted += (c * b) / n;
		const outcome = s(r.outcome);
		if (outcome) {
			const o = outcomes.get(outcome) || { sessions: 0, cost: 0 };
			o.sessions += 1;
			o.cost += c;
			outcomes.set(outcome, o);
			if (outcome === "merged") {
				mergedPrs += Math.max(1, num(r.prs));
				mergedCost += c;
			}
		}
	}
	return {
		window: { start: window.start.toISOString(), end: window.end.toISOString() },
		costOfAutonomyUsd: round(cost + tool),
		toolCostUsd: round(tool),
		actions,
		successfulActions: ok,
		failedOrDeniedActions: bad,
		costPerSuccessfulActionUsd: ok ? round((cost + tool) / ok) : null,
		wastedCostUsd: round(wasted),
		byOutcome: Array.from(outcomes.entries())
			.map(([outcome, o]) => ({ outcome, sessions: o.sessions, costUsd: round(o.cost), costPerSessionUsd: round(o.cost / o.sessions) }))
			.sort((a, b) => b.costUsd - a.costUsd),
		pullRequests: { merged: mergedPrs, costUsd: round(mergedCost), costPerMergedPullRequestUsd: mergedPrs ? round(mergedCost / mergedPrs) : null },
		ticketsLinked: false,
	};
}

/**
 * For the controls evidence check: agents' actions in a window, and how many
 * name the agent and the person or principal it acted for.
 */
export async function provenanceCoverage(tenantId: string, window: Window): Promise<{ actions: number; attributed: number }> {
	const [row] = await readCollector<Record<string, unknown>>(
		`SELECT countIf(${AGENT_ACTIONS}) AS actions,
			countIf(${AGENT_ACTIONS} AND agent != '' AND (initiating_human != '' OR acting_principal != '')) AS attributed
		 FROM ${T} WHERE ${tenantPredicate(tenantId)} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}`,
		tenantId
	);
	return { actions: num(row?.actions), attributed: num(row?.attributed) };
}
