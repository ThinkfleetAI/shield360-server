import type { CaseDetail } from "@/lib/platform/cases/types";
import {
	buildAiSecurityQuery,
	buildClientRequestsQuery,
	buildClientsQuery,
	buildRaspQuery,
	buildServiceTimeQuery,
	buildTraceSpansQuery,
	STORY_READ_LIMITS,
	type StoryWindow,
} from "./queries";
import {
	toAiSecurityRecord,
	toClientRow,
	toRaspRecord,
	toRequestRecord,
	toSpanRecord,
	type ActionRecord,
	type ClientRow,
	type DetectionRecord,
	type HostRecord,
	type RequestRecord,
	type StoryRecord,
} from "./records";

// SHIELD: AI attack story — reading the records around a case.
//
//   1. the suspicious Edge clients in the window; the one the case is about
//      (matched on the case's stored subject hash, never by unsealing it),
//      else the most suspicious
//   2. that client's requests through Edge
//   3. the app's spans, RASP events and AI security events under those
//      requests' traces
//   4. response-rule actions on the client, and the case's own detections
//   4b. SHIELD: investigation — the host agent's detections joined to the
//      client (hosts.ts): the OS layer
//   5. compute cost: each reached app's cost in the window over its server time
//
// Every read names the case's environment and is bounded by the window and a
// LIMIT. A read that fails leaves its part out; the story says what it has.

type Row = Record<string, unknown>;

export type StoryReader = {
	/** Rows from the environment's traces table; SQL built against `table`. */
	traces: (databaseConfigId: string, build: (table: string) => { sql: string; params: Record<string, unknown> }) => Promise<Row[]>;
	/** Rows from a collector table; the SQL carries the tenant's predicate. */
	collector: (databaseConfigId: string, built: { sql: string; params: Record<string, unknown> }) => Promise<Row[]>;
	actions: (databaseConfigId: string, window: StoryWindow, client: ClientRow) => Promise<ActionRecord[]>;
	/** Each app's compute cost (USD) in the window, or null when none is available. */
	appCosts: (databaseConfigId: string, window: StoryWindow) => Promise<Map<string, number> | null>;
	/** Whether the client is who the case is about: its keyed hash equals the case's. */
	isSubject: (databaseConfigId: string, caseId: string, client: ClientRow) => Promise<boolean>;
	/** SHIELD: investigation — the host agent's detections that reached this client (the OS layer). Optional: without it the story has no OS layer. */
	hosts?: (databaseConfigId: string, window: StoryWindow, client: ClientRow) => Promise<{ records: HostRecord[]; truncated: boolean }>;
};

export type Gathered = {
	client: ClientRow | null;
	isSubject: boolean;
	records: StoryRecord[];
	computeRate: Map<string, number> | null;
	truncated: boolean;
	/** Parts that could not be read. */
	failed: string[];
};

const attempt = async <T>(failed: string[], part: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
	try {
		return await fn();
	} catch {
		failed.push(part);
		return fallback;
	}
};

/** The case's detections, from the evidence linked to it: their facts only. */
export function detectionRecords(detail: Pick<CaseDetail, "evidence" | "title">, window: StoryWindow): DetectionRecord[] {
	return detail.evidence
		.filter((e) => e.kind === "detection" && e.occurredAt)
		.filter((e) => {
			const t = Date.parse(e.occurredAt as string);
			return t >= window.start.getTime() && t <= window.end.getTime();
		})
		.slice(0, STORY_READ_LIMITS.events)
		.map((e) => ({
			kind: "detection" as const,
			ref: `detection:${e.id}`,
			at: new Date(e.occurredAt as string).toISOString(),
			title: (e.facts.rule ?? detail.title).slice(0, 120),
			severity: e.facts.severity ?? "",
			count: e.facts.count ?? 1,
		}));
}

/** Traces worth following: those with Edge events or the app's answer first, then the rest, capped. */
export function tracesToFollow(requests: RequestRecord[]): string[] {
	const ranked = [...requests].sort((a, b) => Number(b.edgeRules.length > 0) - Number(a.edgeRules.length > 0) || Number(!b.answered) - Number(!a.answered) || a.at.localeCompare(b.at));
	return Array.from(new Set(ranked.map((r) => r.traceId))).slice(0, STORY_READ_LIMITS.traces);
}

export async function gatherStory(reader: StoryReader, detail: CaseDetail, databaseConfigId: string, window: StoryWindow): Promise<Gathered> {
	const failed: string[] = [];
	const records: StoryRecord[] = [...detectionRecords(detail, window)];
	const clientRows = await attempt(failed, "clients", () => reader.traces(databaseConfigId, (table) => buildClientsQuery(table, window)), [] as Row[]);
	const clients = clientRows.map(toClientRow).filter((c) => c.client);
	let client: ClientRow | null = null;
	let isSubject = false;
	for (const c of clients) {
		if (await reader.isSubject(databaseConfigId, detail.id, c).catch(() => false)) {
			client = c;
			isSubject = true;
			break;
		}
	}
	client ??= clients.sort((a, b) => b.score - a.score)[0] ?? null;
	if (!client) return { client: null, isSubject: false, records, computeRate: null, truncated: false, failed };

	const focus = client;
	const requestRows = await attempt(failed, "requests", () => reader.traces(databaseConfigId, (table) => buildClientRequestsQuery(table, window, { value: focus.client, byAddress: focus.byAddress })), [] as Row[]);
	const requests = requestRows.map(toRequestRecord).filter((r): r is RequestRecord => !!r);
	records.push(...requests);
	let truncated = requestRows.length >= STORY_READ_LIMITS.requests;

	const traces = tracesToFollow(requests);
	if (traces.length) {
		const [spanRows, raspRows, aiRows] = await Promise.all([
			attempt(failed, "spans", () => reader.traces(databaseConfigId, (table) => buildTraceSpansQuery(table, window, traces)), [] as Row[]),
			attempt(failed, "rasp", () => reader.collector(databaseConfigId, buildRaspQuery(databaseConfigId, window, traces)), [] as Row[]),
			attempt(failed, "ai_security", () => reader.collector(databaseConfigId, buildAiSecurityQuery(databaseConfigId, window, traces)), [] as Row[]),
		]);
		truncated ||= spanRows.length >= STORY_READ_LIMITS.spans || raspRows.length >= STORY_READ_LIMITS.events || aiRows.length >= STORY_READ_LIMITS.events;
		for (const r of spanRows) {
			const rec = toSpanRecord(r);
			if (rec) records.push(rec);
		}
		for (const r of raspRows) {
			const rec = toRaspRecord(r);
			if (rec) records.push(rec);
		}
		for (const r of aiRows) {
			const rec = toAiSecurityRecord(r);
			if (rec) records.push(rec);
		}
	}
	records.push(...(await attempt(failed, "actions", () => reader.actions(databaseConfigId, window, focus), [] as ActionRecord[])));
	if (reader.hosts) {
		const hosts = await attempt(failed, "hosts", () => reader.hosts!(databaseConfigId, window, focus), { records: [] as HostRecord[], truncated: false });
		records.push(...hosts.records);
		truncated ||= hosts.truncated;
	}

	// Compute: each reached app's cost over its server time in the window.
	let computeRate: Map<string, number> | null = null;
	const services = Array.from(new Set(records.filter((r) => r.kind === "span" && r.server).map((r) => (r as { service: string }).service).filter(Boolean)));
	if (services.length) {
		const costs = await attempt(failed, "compute", () => reader.appCosts(databaseConfigId, window), null as Map<string, number> | null);
		if (costs?.size) {
			const rows = await attempt(failed, "compute", () => reader.traces(databaseConfigId, (table) => buildServiceTimeQuery(table, window, services)), [] as Row[]);
			computeRate = new Map();
			for (const row of rows) {
				const service = String(row.service ?? "");
				const totalMs = Number(row.duration_ns) / 1e6;
				const cost = costs.get(service);
				if (cost && Number.isFinite(totalMs) && totalMs > 0) computeRate.set(service, cost / totalMs);
			}
		}
	}
	return { client: focus, isSubject, records, computeRate, truncated, failed: Array.from(new Set(failed)) };
}

// ------------------------------------------------------------ live reader

export const liveStoryReader: StoryReader = {
	traces: async (databaseConfigId, build) => {
		const { queryScopedTracesSql, traceReadScope } = await import("@/lib/platform/traces/clickhouse-read");
		const { STORY_QUERY_SETTINGS } = await import("./queries");
		const scope = await traceReadScope(databaseConfigId);
		const { sql, params } = build(scope.table);
		const { data, err } = await queryScopedTracesSql(sql, scope, databaseConfigId, { query_params: params, clickhouse_settings: STORY_QUERY_SETTINGS });
		if (err) throw new Error("traces read failed");
		return (Array.isArray(data) ? data : []) as Row[];
	},
	collector: async (databaseConfigId, built) => {
		const { tenantPredicate } = await import("@/lib/platform/collector/tenant");
		if (!built.sql.includes(tenantPredicate(databaseConfigId))) throw new Error("A collector query was about to run without its tenant filter.");
		const { intelligenceDataCollector } = await import("@/lib/platform/common");
		const { isMissingTable } = await import("@/lib/platform/clickhouse/errors");
		const { data, err } = await intelligenceDataCollector({ query: built.sql, query_params: built.params }, "query", databaseConfigId);
		if (err) {
			if (isMissingTable(err)) return [];
			throw new Error("collector read failed");
		}
		return (Array.isArray(data) ? data : []) as Row[];
	},
	actions: async (databaseConfigId, window, client) => {
		const prisma = (await import("@/lib/prisma")).default;
		const { covers } = await import("@/lib/platform/response-rules/decide");
		const rows = await prisma.responseAction.findMany({
			where: { databaseConfigId, targetKind: "client_ip", createdAt: { gte: window.start, lte: window.end } },
			select: { id: true, target: true, createdAt: true, outcome: true, intended: true, trigger: true, decidedBy: true, ruleName: true },
			orderBy: { createdAt: "asc" },
			take: 200,
		});
		return rows
			.filter((r) => covers(r.target, client.client) || covers(client.client, r.target))
			.slice(0, STORY_READ_LIMITS.events)
			.map((r) => ({ kind: "response_action" as const, ref: `response_action:${r.id}`, at: r.createdAt.toISOString(), outcome: r.outcome, intended: r.intended, trigger: r.trigger, decidedBy: r.decidedBy, ruleName: r.ruleName.slice(0, 80) }));
	},
	appCosts: async (databaseConfigId, window) => {
		const { readComputeCosts } = await import("@/lib/platform/compute-cost/read");
		const report = await readComputeCosts(databaseConfigId, window);
		if (report.empty) return null;
		return new Map(report.apps.filter((a) => a.cost > 0).map((a) => [a.app, a.cost]));
	},
	hosts: async (databaseConfigId, window, client) => {
		const { readHostRecords } = await import("./hosts");
		return readHostRecords(databaseConfigId, window, client.byAddress ? { address: client.client } : { network: client.network || client.client });
	},
	isSubject: async (databaseConfigId, caseId, client) => {
		const prisma = (await import("@/lib/prisma")).default;
		const { subjectHash } = await import("@/lib/platform/cases/subjects");
		const row = await prisma.securityCase.findFirst({ where: { id: caseId, databaseConfigId }, select: { subjectHash: true, subjectType: true } });
		if (!row?.subjectHash || row.subjectType !== "machine") return false;
		return [client.client, client.network].filter(Boolean).some((v) => subjectHash(databaseConfigId, "machine", v) === row.subjectHash);
	},
};
