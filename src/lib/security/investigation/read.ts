import { caseReferenceTime } from "@/lib/platform/analyst/case-investigation/prompt";
import { detectionRecords, liveStoryReader, tracesToFollow, type StoryReader } from "@/lib/platform/analyst/case-investigation/attack-story/gather";
import { liveHostReader, readHostRecords, type HostMatch, type HostReader } from "@/lib/platform/analyst/case-investigation/attack-story/hosts";
import {
	buildAiSecurityQuery,
	buildClientRequestsQuery,
	buildRaspQuery,
	buildTraceRequestsQuery,
	buildTraceSpansQuery,
	buildUserTracesQuery,
	STORY_READ_LIMITS,
	type StoryWindow,
} from "@/lib/platform/analyst/case-investigation/attack-story/queries";
import { toAiSecurityRecord, toRaspRecord, toRequestRecord, toSpanRecord, type ClientRow, type RequestRecord, type StoryRecord } from "@/lib/platform/analyst/case-investigation/attack-story/records";
import type { AttackStory, StoryConfidence } from "@/lib/platform/analyst/case-investigation/attack-story/types";
import { isoOfClickHouse } from "@/lib/security/event-replay/shared";
import { INVESTIGATION_LIMITS, INVESTIGATION_WINDOW, type InvestigationWindow, type Layer, type Subject } from "./shared";
import type { AppLogRecord, GatewayRecord, InvestigationRaw, LayerReads, SystemLogRecord } from "./timeline";

// SHIELD: investigation — every read behind the Investigation screen, for one
// subject in the caller's own environment (the route resolves it; nothing in
// the request names one). It reuses the attack story's reads:
//
//   Edge      the client's requests through Edge (by address or network), or
//             the requests of a signed-in user's traces: LIMIT 300
//   App       the app's spans, RASP and AI security events under those
//             requests' traces (at most 100 traces; LIMIT 400 / 50 / 50), and
//             the app's own log lines in them (otel_logs, LIMIT 100)
//   OS/host   the host agent's detections joined to the client or on one host
//             (Postgres, take 200), and the server's system logs (otel_logs,
//             log.source system | syslog | file; LIMIT 150): one host's, or
//             the lines that name the client's address
//   Identity  derived: sign-in requests and sign-in lines in the system logs
//   Agents    derived from the spans and AI security events; an agent's own
//             gateway calls (Postgres, take 100)
//
// Every ClickHouse read is bounded by the window (at most 12 hours) and a
// LIMIT, runs under max_execution_time 15, and names the environment (the
// traces scope, the collector's tenant predicate, or dataCollector's config).
// A read that fails leaves its layer marked failed; the rest still answer.

type Row = Record<string, unknown>;
type Built = { sql: string; params: Record<string, unknown> };

export type CaseContext = {
	detail: Parameters<typeof detectionRecords>[0] & { id: string; title: string; status: string; severity: string; createdAt: string };
	/** The story's client, unsealed for the reads only. Never answered. */
	target: string | null;
	story: AttackStory | null;
	finding: { id: string; summary: string; confidence: StoryConfidence; severity: string } | null;
	/** The address a viewer who may change the firewall may block (the attack story's rule). */
	blockTarget: string | null;
};

export type InvestigationReader = {
	story: Pick<StoryReader, "traces" | "collector" | "actions">;
	hosts: HostReader;
	/** Rows of otel_logs in the environment's own database. */
	logs: (databaseConfigId: string, built: Built) => Promise<Row[]>;
	findHost: (databaseConfigId: string, host: string) => Promise<{ id: string; hostname: string } | null>;
	agent: (databaseConfigId: string, agentId: string, window: StoryWindow) => Promise<{ name: string; calls: GatewayRecord[] } | null>;
	case: (databaseConfigId: string, caseId: string, access: { clientIps: boolean; canAct: boolean }, now: Date) => Promise<CaseContext | null>;
};

export type ReadAccess = { hosts: boolean; agents: boolean; clientIps: boolean; act: boolean };

export type ReadResult = { ok: true; raw: InvestigationRaw } | { ok: false; reason: "not_found" };

const LOG_SETTINGS = { max_execution_time: 15 };
const TIME = "Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9)";
const seconds = (w: StoryWindow) => ({ start: Math.floor(w.start.getTime() / 1000), end: Math.ceil(w.end.getTime() / 1000) });
const R = (k: string) => `ResourceAttributes['${k}']`;
const L = (k: string) => `LogAttributes['${k}']`;
const SYSTEM_SOURCES = ["system", "syslog", "file"];
const HOST_NAME = `if(${R("host.name")} != '', ${R("host.name")}, ${R("k8s.node.name")})`;

/** The app's own log lines in the traces followed. Never a log of another source. */
export function buildAppLogsQuery(table: string, w: StoryWindow, traceIds: string[]): Built {
	return {
		sql: `SELECT toString(Timestamp) AS time, TraceId AS trace_id, SpanId AS span_id, ServiceName AS service, SeverityText AS severity, substring(Body, 1, 600) AS body
			FROM ${table}
			WHERE ${TIME} AND TraceId IN {traces:Array(String)} AND ${R("log.source")} = ''
			ORDER BY Timestamp LIMIT ${INVESTIGATION_LIMITS.appLogs}`,
		params: { ...seconds(w), traces: traceIds.slice(0, STORY_READ_LIMITS.traces) },
	};
}

/** A server's system log lines: one host's, or those naming an address or a network's prefix (or a user, on sign-in lines). */
export function buildSystemLogsQuery(table: string, w: StoryWindow, by: { host?: string; text?: string; signInOnly?: boolean }): Built {
	const params: Record<string, unknown> = { ...seconds(w), sources: SYSTEM_SOURCES };
	const parts = [TIME, `${R("log.source")} IN {sources:Array(String)}`];
	if (by.host) {
		params.host = by.host;
		parts.push(`${HOST_NAME} = {host:String}`);
	}
	if (by.text) {
		params.text = by.text;
		parts.push("position(Body, {text:String}) > 0");
	}
	if (by.signInOnly) {
		params.idents = ["sshd", "sshd-session", "sudo", "su", "login", "systemd-logind"];
		parts.push(`${L("syslog.identifier")} IN {idents:Array(String)}`);
	}
	return {
		sql: `SELECT toString(Timestamp) AS time, ${HOST_NAME} AS host, ${R("log.source")} AS source, ${L("syslog.identifier")} AS identifier, ${L("systemd.unit")} AS unit,
				SeverityText AS severity, substring(Body, 1, 600) AS body, cityHash64(Timestamp, Body) AS h
			FROM ${table}
			WHERE ${parts.join(" AND ")}
			ORDER BY Timestamp LIMIT ${INVESTIGATION_LIMITS.systemLogs}`,
		params,
	};
}

const str = (v: unknown, max = 200) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v)).slice(0, max);
const HEX = /^[a-f0-9]{8,64}$/;

export function toSystemLogRecord(r: Row): SystemLogRecord | null {
	const at = isoOfClickHouse(r.time);
	const h = str(r.h, 24);
	if (!at || !/^\d{1,20}$/.test(h)) return null;
	return { kind: "system_log", ref: `syslog:${h}`, at, host: str(r.host, 120), source: str(r.source, 20), identifier: str(r.identifier, 60), unit: str(r.unit, 80), severity: str(r.severity, 16), message: str(r.body, 600) };
}

export function toAppLogRecord(r: Row, i: number): AppLogRecord | null {
	const at = isoOfClickHouse(r.time);
	const traceId = str(r.trace_id, 64).toLowerCase();
	if (!at || !HEX.test(traceId)) return null;
	const spanId = str(r.span_id, 32).toLowerCase();
	return { kind: "app_log", ref: `log:${traceId}:${i}`, at, service: str(r.service, 120), severity: str(r.severity, 16), message: str(r.body, 600), traceId, spanId: HEX.test(spanId) ? spanId : "" };
}

/** The text a network's addresses start with ("203.0.113."), for a system log search; null when it is not a /24 or /48. */
export function networkPrefix(network: string): string | null {
	const [ip, bits] = network.split("/");
	if (!ip.includes(":") && bits === "24") return `${ip.split(".").slice(0, 3).join(".")}.`;
	if (ip.includes(":") && bits === "48") return `${ip.replace(/::$/, "").split(":").slice(0, 3).join(":")}:`;
	return null;
}

export const liveInvestigationReader: InvestigationReader = {
	story: liveStoryReader,
	hosts: liveHostReader,
	logs: async (databaseConfigId, built) => {
		const { dataCollector } = await import("@/lib/platform/common");
		const { isMissingTable } = await import("@/lib/platform/clickhouse/errors");
		const { data, err } = await dataCollector({ query: built.sql, query_params: built.params, clickhouse_settings: LOG_SETTINGS }, "query", databaseConfigId);
		if (err) {
			if (isMissingTable(err)) return [];
			throw new Error("logs read failed");
		}
		return (Array.isArray(data) ? data : []) as Row[];
	},
	findHost: async (databaseConfigId, host) => {
		const prisma = (await import("@/lib/prisma")).default;
		return prisma.hostAgent.findFirst({ where: { databaseConfigId, OR: [{ id: host }, { hostname: host }] }, select: { id: true, hostname: true } });
	},
	agent: async (databaseConfigId, agentId, window) => {
		const prisma = (await import("@/lib/prisma")).default;
		const identity = await prisma.agentIdentity.findFirst({ where: { id: agentId, databaseConfigId }, select: { id: true, name: true } });
		if (!identity) return null;
		const calls = await prisma.gatewayAction.findMany({
			where: { databaseConfigId, agentId, createdAt: { gte: window.start, lte: window.end } },
			orderBy: { createdAt: "asc" },
			take: INVESTIGATION_LIMITS.gateway,
			select: { id: true, createdAt: true, tool: true, action: true, status: true, reasonCodes: true, resourceKind: true },
		});
		return {
			name: identity.name ?? agentId,
			calls: calls.map((c) => ({ kind: "gateway" as const, ref: `gateway:${c.id}`, at: c.createdAt.toISOString(), agentId, tool: c.tool.slice(0, 80), action: c.action.slice(0, 40), status: c.status.slice(0, 20), reasons: c.reasonCodes.slice(0, 5), resource: c.resourceKind.slice(0, 40) })),
		};
	},
	case: async (databaseConfigId, caseId, access, now) => {
		const { getCase } = await import("@/lib/platform/cases/records");
		const detail = await getCase(databaseConfigId, caseId, now);
		if (!detail) return null;
		const prisma = (await import("@/lib/prisma")).default;
		const { parseStory } = await import("@/lib/platform/analyst/case-investigation/attack-story/view");
		const { unsealSubject } = await import("@/lib/platform/cases/subjects");
		const [storyRow, inv] = await Promise.all([
			prisma.analystAttackStory.findFirst({ where: { caseId, databaseConfigId }, select: { story: true, targetSealed: true } }),
			prisma.analystCaseInvestigation.findFirst({ where: { caseId, databaseConfigId }, select: { findingId: true } }),
		]);
		const story = parseStory(storyRow?.story);
		const finding = inv?.findingId ? await prisma.analystFinding.findFirst({ where: { id: inv.findingId, databaseConfigId }, select: { id: true, summary: true, confidence: true, severity: true } }) : null;
		const target = unsealSubject(storyRow?.targetSealed ?? null);
		const confidence = finding && ["low", "medium", "high"].includes(finding.confidence) ? (finding.confidence as StoryConfidence) : "low";
		return {
			detail,
			target,
			story,
			finding: finding ? { id: finding.id, summary: finding.summary.slice(0, 800), confidence, severity: finding.severity } : null,
			// The attack story's rule: a full address only for those who may change the firewall, never when the client is who the case is about.
			blockTarget: target && access.clientIps && access.canAct && story?.client && !story.client.isSubject ? target : null,
		};
	},
};

const attempt = async <T>(failed: Set<Layer>, layer: Layer, fn: () => Promise<T>, fallback: T): Promise<T> => {
	try {
		return await fn();
	} catch {
		failed.add(layer);
		return fallback;
	}
};

/** A client to follow from an address or a network, with what its first request says about it. */
function clientOf(value: string, requests: RequestRecord[]): ClientRow {
	const byAddress = !value.includes("/");
	return { client: value, network: byAddress ? "" : value, byAddress, requests: requests.length, notFound: 0, authFailures: 0, waf: 0, edgeEvents: 0, kind: requests[0]?.clientKind ?? "", country: requests[0]?.country ?? "", score: 0 };
}

/** The window of a case: hours either side of its reference time, unless one was given. */
export function caseWindow(reference: Date, window: InvestigationWindow, now: number): StoryWindow {
	if (window.given) return { start: new Date(window.from), end: new Date(window.to) };
	const span = INVESTIGATION_WINDOW.caseHours * 3_600_000;
	return { start: new Date(reference.getTime() - span), end: new Date(Math.max(Math.min(reference.getTime() + span, now), reference.getTime())) };
}

export async function readInvestigation(databaseConfigId: string, subject: Subject, window: InvestigationWindow, access: ReadAccess, reader: InvestigationReader = liveInvestigationReader, now: Date = new Date()): Promise<ReadResult> {
	const failed = new Set<Layer>();
	const reads: LayerReads = {};
	const records: StoryRecord[] = [];
	let w: StoryWindow = { start: new Date(window.from), end: new Date(window.to) };
	let truncated = false;
	let client: string | null = null;
	let hostMatch: HostMatch | null = null;
	let systemBy: Parameters<typeof buildSystemLogsQuery>[2] | null = null;
	let caseCtx: CaseContext | null = null;
	let agentName: string | null = null;
	const gateway: GatewayRecord[] = [];
	let traces: string[] = [];
	let appLogs: AppLogRecord[] = [];

	switch (subject.kind) {
		case "case": {
			caseCtx = await reader.case(databaseConfigId, subject.value, { clientIps: access.clientIps, canAct: access.act }, now);
			if (!caseCtx) return { ok: false, reason: "not_found" };
			w = caseWindow(caseReferenceTime(caseCtx.detail), window, now.getTime());
			records.push(...detectionRecords(caseCtx.detail, w));
			client = caseCtx.target;
			break;
		}
		case "ip":
		case "network":
			client = subject.value;
			break;
		case "host": {
			if (!access.hosts) {
				reads.os = "denied";
				break;
			}
			const host = await reader.findHost(databaseConfigId, subject.value);
			if (!host) return { ok: false, reason: "not_found" };
			hostMatch = { hostAgentId: host.id };
			systemBy = { host: host.hostname };
			break;
		}
		case "user": {
			reads.app = "read";
			const rows = await attempt(failed, "app", () => reader.story.traces(databaseConfigId, (table) => buildUserTracesQuery(table, w, subject.value)), [] as Row[]);
			traces = rows.map((r) => str(r.trace_id, 64).toLowerCase()).filter((t) => HEX.test(t));
			truncated ||= rows.length >= STORY_READ_LIMITS.traces;
			if (access.hosts) systemBy = { text: subject.value, signInOnly: true };
			break;
		}
		case "agent": {
			if (!access.agents) {
				reads.agents = "denied";
				break;
			}
			const found = await attempt(failed, "agents", () => reader.agent(databaseConfigId, subject.value, w), undefined as Awaited<ReturnType<InvestigationReader["agent"]>> | undefined);
			if (found === null) return { ok: false, reason: "not_found" };
			reads.agents = "read";
			if (found) {
				agentName = found.name;
				gateway.push(...found.calls);
				truncated ||= found.calls.length >= INVESTIGATION_LIMITS.gateway;
			}
			break;
		}
	}

	// Edge: the client's requests, or the requests of the user's traces.
	let requests: RequestRecord[] = [];
	if (client || traces.length) {
		reads.edge = "read";
		reads.identity = "read";
		const focus = client;
		const rows = await attempt(
			failed,
			"edge",
			() => reader.story.traces(databaseConfigId, (table) => (focus ? buildClientRequestsQuery(table, w, { value: focus, byAddress: !focus.includes("/") }) : buildTraceRequestsQuery(table, w, traces))),
			[] as Row[]
		);
		requests = rows.map(toRequestRecord).filter((r): r is RequestRecord => !!r);
		records.push(...requests);
		truncated ||= rows.length >= STORY_READ_LIMITS.requests;
		traces = Array.from(new Set([...traces, ...tracesToFollow(requests)])).slice(0, STORY_READ_LIMITS.traces);
	}

	// App and agents: what ran under those traces.
	if (traces.length) {
		reads.app = "read";
		reads.agents = reads.agents === "denied" ? "denied" : "read";
		const [spanRows, raspRows, aiRows, logRows] = await Promise.all([
			attempt(failed, "app", () => reader.story.traces(databaseConfigId, (table) => buildTraceSpansQuery(table, w, traces)), [] as Row[]),
			attempt(failed, "app", () => reader.story.collector(databaseConfigId, buildRaspQuery(databaseConfigId, w, traces)), [] as Row[]),
			attempt(failed, "agents", () => reader.story.collector(databaseConfigId, buildAiSecurityQuery(databaseConfigId, w, traces)), [] as Row[]),
			attempt(failed, "app", () => reader.logs(databaseConfigId, buildAppLogsQuery("otel_logs", w, traces)), [] as Row[]),
		]);
		truncated ||= spanRows.length >= STORY_READ_LIMITS.spans || raspRows.length >= STORY_READ_LIMITS.events || aiRows.length >= STORY_READ_LIMITS.events || logRows.length >= INVESTIGATION_LIMITS.appLogs;
		for (const r of spanRows) {
			const rec = toSpanRecord(r);
			// An agent's spans need the agent read permission, as on the live map.
			if (rec && (access.agents || !(rec.tool || rec.mcpMethod || rec.agentName || rec.agentKey || rec.model))) records.push(rec);
		}
		for (const r of raspRows) {
			const rec = toRaspRecord(r);
			if (rec) records.push(rec);
		}
		if (access.agents)
			for (const r of aiRows) {
				const rec = toAiSecurityRecord(r);
				if (rec) records.push(rec);
			}
		appLogs = logRows.map(toAppLogRecord).filter((r): r is AppLogRecord => !!r);
	}

	// Response rules on the client.
	const followed = client ? clientOf(client, requests) : null;
	if (followed) records.push(...(await attempt(failed, "edge", () => reader.story.actions(databaseConfigId, w, followed), [])));

	// OS: the host agent's detections and the server's own logs.
	if (followed) {
		hostMatch = followed.byAddress ? { address: followed.client } : { network: followed.client };
		if (access.hosts) {
			const prefix = followed.byAddress ? followed.client : networkPrefix(followed.client);
			if (prefix) systemBy = { text: prefix };
		}
	}
	const systemLogs: SystemLogRecord[] = [];
	if (hostMatch || systemBy) {
		if (!access.hosts) reads.os = "denied";
		else {
			reads.os = "read";
			reads.identity = "read";
			if (hostMatch) {
				const match = hostMatch;
				const hosts = await attempt(failed, "os", () => readHostRecords(databaseConfigId, w, match, reader.hosts), { records: [], truncated: false });
				records.push(...hosts.records);
				truncated ||= hosts.truncated;
			}
			if (systemBy) {
				const by = systemBy;
				const rows = await attempt(failed, "os", () => reader.logs(databaseConfigId, buildSystemLogsQuery("otel_logs", w, by)), [] as Row[]);
				systemLogs.push(...rows.map(toSystemLogRecord).filter((r): r is SystemLogRecord => !!r));
				truncated ||= rows.length >= INVESTIGATION_LIMITS.systemLogs;
			}
		}
	}

	for (const layer of failed) reads[layer] = "failed";
	const d = caseCtx?.detail;
	return {
		ok: true,
		raw: {
			subject,
			label: "",
			window: w,
			client: followed,
			isSubject: !!caseCtx?.story?.client?.isSubject,
			records,
			systemLogs,
			appLogs,
			gateway,
			reads,
			truncated,
			case: d ? { id: d.id, title: d.title, status: d.status, severity: d.severity } : null,
			aiFinding: caseCtx?.finding ?? null,
			storedStory: caseCtx?.story ?? null,
			blockTarget: caseCtx ? caseCtx.blockTarget : subject.kind === "network" ? subject.value : subject.kind === "ip" && access.clientIps ? subject.value : null,
			agentName,
			now,
		},
	};
}
