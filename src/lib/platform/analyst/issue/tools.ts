import { jsonSchema, tool, type Tool } from "ai";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { buildServicesQuery } from "@/lib/apm/sql";
import { traceRecordHref, serviceLogsHref, serviceTracesHref } from "@/lib/command/engineering/view";
import { LOGS_PATH, LOGS_TRACES_PATH } from "@/lib/platform/logs/links";
import { investigationWindows, INVESTIGATION_LIMITS, type RootInvestigation, type TraceRef } from "@/lib/problems/investigation-shared";
import { buildExampleTracesQuery } from "@/lib/problems/investigation-sql";
import { buildEdgeInsightQueries } from "@/lib/security/runtime-events/shared";
import { wafWindowHref } from "@/lib/security/drill/record-links";
import { templateSearchText } from "../log-patterns/view";
import { investigationTools } from "../investigation/tools";
import { CONTEXT_MAX_HOURS } from "../investigation/context";
import { scrub, type Pseudonymiser } from "../privacy";
import { neutralize, UNTRUSTED_TAG } from "../untrusted";
import { ISSUE_TOOLS, type IssueToolName } from "./access";
import type { CloudWatchLogDeps, CloudWatchSource } from "./cloudwatch-logs";
import {
	cloudMetricsPlan,
	kubernetesEventsPlan,
	levelOf,
	logTemplatesPlan,
	logTimelinePlan,
	phraseOf,
	rawSpan,
	SERVER_SOURCES,
	sourceOf,
	type LogFilter,
	type Span,
} from "./queries";
import { ReadBudgetSpent, type IssueReader } from "./reader";
import { ISSUE_LIMITS, type EvidenceItem, type IssueScope, type IssueSource, type ProgressLine, type ProgressState, type SourceState } from "./types";

// SHIELD: Investigate an issue — the tools a turn may call. Read-only: each
// one reads, none writes or acts. Around every tool:
//
//   permission  a tool the person's role may not use answers "not allowed"
//               (and is not offered at all: runner.ts); checked again here
//   budget      at most ISSUE_LIMITS.maxToolCalls calls a turn, and the
//               reader's ClickHouse read budget beneath
//   cache       a result already read in this thread, for the same tool and
//               the same fields, is reused instead of read again (a
//               follow-up re-reads nothing it has)
//   evidence    each result gets an id (E1, E2, …) the answer cites, with a
//               label, the query in plain words and a page that opens it
//   untrusted   every string in a result is attacker-writable telemetry: it
//               goes back to the model neutralized (untrusted.ts) inside an
//               <untrusted-data> block
//   progress    a line for the live view as it starts and as it ends
//
// The alert investigation's own tools (recent changes, behavior findings,
// error groups, related alerts, spend) are reused, pointed at the end of the
// window. Data minimization: logs come back as masked templates only, error
// messages only when the organization keeps free text, client addresses as
// networks.

type Row = Record<string, unknown>;
type Json = unknown;

export type ToolCache = {
	get(key: string): Json | undefined;
	set(key: string, value: Json, ttlMs: number): void;
};

export type IssueToolContext = {
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	turnId: string;
	scope: IssueScope;
	allowed: ReadonlySet<IssueToolName>;
	contentAllowed: boolean;
	reader: IssueReader;
	cache: ToolCache;
	cloudWatch: CloudWatchSource[];
	now: Date;
	onProgress: (line: ProgressLine) => void;
	deps?: {
		compare?: (target: { app: string; from: number; to: number }, reader: IssueReader) => Promise<RootInvestigation>;
		cloudWatch?: CloudWatchLogDeps;
		sharedContext?: Parameters<typeof investigationTools>[0];
	};
};

/** What a turn learned along the way: evidence, which sources it could read, calls made. */
export class IssueLedger {
	readonly evidence: EvidenceItem[] = [];
	readonly coverage = new Map<IssueSource, SourceState>();
	calls = 0;

	add(item: Omit<EvidenceItem, "id">): string {
		const id = `E${this.evidence.length + 1}`;
		this.evidence.push({ ...item, id });
		return id;
	}

	/** A source's state: a read anywhere wins over empty, which wins over failed, denied or not connected. */
	mark(source: IssueSource, state: SourceState) {
		const rank: Record<SourceState, number> = { read: 4, empty: 3, failed: 2, denied: 1, not_connected: 0 };
		const current = this.coverage.get(source);
		if (!current || rank[state] > rank[current]) this.coverage.set(source, state);
	}

	ids(): Set<string> {
		return new Set(this.evidence.map((e) => e.id));
	}
}

const HOUR = 3_600_000;
const object = (properties: Record<string, unknown>) => jsonSchema({ type: "object" as const, properties }) as any;
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const iso = (sec: unknown) => (num(sec) ? new Date(num(sec) * 1000).toISOString() : null);
const str = (v: unknown, max = 200) => (v == null ? "" : String(v)).slice(0, max);

/** Every string in a value neutralized, recursively: what the model may read of telemetry. */
export function neutralizeDeep(value: unknown, depth = 0): unknown {
	if (depth > 8) return null;
	if (typeof value === "string") return neutralize(value);
	if (Array.isArray(value)) return value.slice(0, 100).map((v) => neutralizeDeep(v, depth + 1));
	if (value && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[neutralize(k, 80)] = neutralizeDeep(v, depth + 1);
		return out;
	}
	return value;
}

/**
 * A tool result as the model sees it: its evidence id and source, and the
 * data under an "untrusted-data" key, every string in it neutralized. (A
 * structure, not one long string: the analyst service clips each string it
 * passes back to the model.)
 */
export const UNTRUSTED_KEY = UNTRUSTED_TAG;
export function untrustedResult(evidenceId: string, source: IssueSource, data: unknown, note?: string): Record<string, unknown> {
	return { success: true, evidenceId, source, ...(note ? { note } : {}), [UNTRUSTED_KEY]: neutralizeDeep(data) };
}

/** A window inside the scope: the fields the model gave when they parse and fall inside it, else the scope's. */
export function spanOf(scope: IssueScope, params: { from?: unknown; to?: unknown }, maxMs?: number): Span & { clipped: boolean } {
	const sFrom = Date.parse(scope.from);
	const sTo = Date.parse(scope.to);
	const f = typeof params?.from === "string" ? Date.parse(params.from) : NaN;
	const t = typeof params?.to === "string" ? Date.parse(params.to) : NaN;
	// A little either side of the scope, for a baseline or a lead just before it.
	const slack = 6 * HOUR;
	const from = Number.isFinite(f) && f >= sFrom - slack && f < sTo ? f : sFrom;
	const to = Number.isFinite(t) && t > from && t <= sTo + HOUR ? t : sTo;
	return maxMs ? rawSpan({ from, to }, maxMs) : { from, to, clipped: false };
}

const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
const windowText = (span: Span) => `${fmt(span.from)}–${fmt(span.to)} UTC`;

/** An app the scope or the model names: a plain service name, else null. */
function appOf(scope: IssueScope, value: unknown): string | null {
	if (typeof value === "string") {
		const v = value.trim();
		// eslint-disable-next-line no-control-regex
		if (v && v.length <= 256 && !/[\u0000-\u001f]/.test(v)) return v;
	}
	return scope.apps.length === 1 ? scope.apps[0] : null;
}

/** IPv4 to its /24 and IPv6 to its /48: who, without the person. */
export function maskAddress(value: string): string {
	const v = value.trim();
	if (v.includes("/")) return v.slice(0, 64);
	const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/.exec(v);
	if (v4) return `${v4[1]}.${v4[2]}.${v4[3]}.0/24`;
	if (v.includes(":")) return `${v.split(":").slice(0, 3).join(":")}::/48`;
	return "";
}

const traceView = (t: TraceRef) => ({ traceId: t.traceId, operation: t.operation, ms: Math.round(t.ms), error: t.error, at: new Date(t.at).toISOString() });

function stableKey(name: string, params: unknown, scope: IssueScope): string {
	const sorted = (v: unknown): unknown =>
		Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v as Row).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sorted(x)])) : v;
	return `${name}:${JSON.stringify(sorted({ params: params ?? {}, scope: { from: scope.from, to: scope.to, apps: [...scope.apps].sort() } }))}`.slice(0, 2_000);
}

/** SHIELD: drill-down — an explorer address held to a window (tr=CUSTOM). */
function windowed(path: string, span: { from: number; to: number }): string | null {
	if (!Number.isFinite(span.from) || !Number.isFinite(span.to) || span.from >= span.to) return null;
	const q = new URLSearchParams({ tr: "CUSTOM", ts: new Date(span.from).toISOString(), te: new Date(span.to).toISOString() }).toString();
	return `${path}${path.includes("?") ? "&" : "?"}${q}`;
}

type Outcome = { data: unknown; evidence: Omit<EvidenceItem, "id" | "source" | "tool">; empty: boolean; extraEvidence?: Omit<EvidenceItem, "id">[]; note?: string; summary?: string };

export function issueTools(ctx: IssueToolContext, ledger: IssueLedger, p: Pseudonymiser): Record<string, Tool> {
	const m = getMessage();
	const tools: Record<string, Tool> = {};
	const progress = (name: IssueToolName, state: ProgressState, text: string) =>
		ctx.onProgress({ at: new Date().toISOString(), tool: name, source: ISSUE_TOOLS[name].source, state, text: text.slice(0, 240) });

	/** One tool, with the permission, budget, cache, evidence, untrusted and progress wrapping. */
	const define = (name: IssueToolName, description: string, properties: Record<string, unknown>, run: (params: any) => Promise<Outcome>, opts: { cache?: boolean } = {}) => {
		const source = ISSUE_TOOLS[name].source;
		tools[name] = tool<any, any>({
			description,
			inputSchema: object(properties),
			execute: async (params: any) => {
				if (!ctx.allowed.has(name)) {
					ledger.mark(source, "denied");
					progress(name, "denied", m.ISSUE_PROGRESS_DENIED(m.ISSUE_TOOL_LABELS[name]));
					return { success: false, error: "The person's role may not read this. Say so under Could not check." };
				}
				if (ledger.calls >= ISSUE_LIMITS.maxToolCalls) return { success: false, error: "The call budget is spent. Stop and answer from what you have." };
				ledger.calls += 1;
				const key = stableKey(name, params, ctx.scope);
				const cached = opts.cache === false ? undefined : (ctx.cache.get(key) as Outcome | undefined);
				if (!cached) progress(name, "running", m.ISSUE_PROGRESS_RUNNING(m.ISSUE_TOOL_LABELS[name]));
				let outcome: Outcome;
				try {
					outcome = cached ?? (await run(params ?? {}));
				} catch (err) {
					const spent = err instanceof ReadBudgetSpent;
					ledger.mark(source, "failed");
					progress(name, "failed", spent ? m.ISSUE_PROGRESS_BUDGET : m.ISSUE_PROGRESS_FAILED(m.ISSUE_TOOL_LABELS[name]));
					return { success: false, error: spent ? "The read budget is spent. Stop and answer from what you have." : "The read failed. Say so under Could not check." };
				}
				if (!cached && opts.cache !== false) {
					// Past windows do not change; one that reaches the last quarter hour may.
					const recent = Date.parse(ctx.scope.to) > ctx.now.getTime() - 15 * 60_000;
					ctx.cache.set(key, outcome, recent ? 10 * 60_000 : 24 * HOUR);
				}
				ledger.mark(source, outcome.empty ? "empty" : "read");
				const id = ledger.add({ ...outcome.evidence, source, tool: name });
				const extra = (outcome.extraEvidence ?? []).map((e) => ({ ...e, id: ledger.add(e) }));
				progress(name, cached ? "cached" : outcome.empty ? "empty" : "done", outcome.summary ?? (outcome.empty ? m.ISSUE_PROGRESS_EMPTY(m.ISSUE_TOOL_LABELS[name]) : m.ISSUE_PROGRESS_DONE(m.ISSUE_TOOL_LABELS[name])));
				const data = extra.length ? { result: outcome.data, records: extra.map((e) => ({ evidenceId: e.id, what: e.label })) } : outcome.data;
				return untrustedResult(id, source, scrub(data, p), outcome.note);
			},
		});
	};

	const windowParams = {
		from: { type: "string", description: "ISO start inside the scope's window. Defaults to the scope's start." },
		to: { type: "string", description: "ISO end inside the scope's window. Defaults to the scope's end." },
	};
	const appParam = { app: { type: "string", description: "The app (service.name). Defaults to the scope's app when it names one." } };

	define("list_apps", "Apps (services) with traffic in the window: requests, error rate and p50/p95/p99 latency each, busiest first. Use it when the question names no app.", windowParams, async (params) => {
		const span = spanOf(ctx.scope, params, 24 * HOUR);
		const rows = await ctx.reader.traces(buildServicesQuery("__TRACES__", { since: new Date(span.from), until: new Date(span.to) }));
		const apps = rows.slice(0, 30).map((r) => {
			const requests = num(r.requests);
			const lat = Array.isArray(r.latency) ? (r.latency as unknown[]).map(Number) : [];
			return { app: str(r.service), requests, errorRate: requests ? Math.round((num(r.errors) / requests) * 10_000) / 10_000 : 0, p50Ms: lat[0] ?? null, p95Ms: lat[1] ?? null, p99Ms: lat[2] ?? null };
		});
		return {
			data: { window: { from: new Date(span.from).toISOString(), to: new Date(span.to).toISOString() }, apps },
			evidence: { label: m.ISSUE_EVIDENCE_APPS, query: m.ISSUE_QUERY_APPS(windowText(span)), href: "/telemetry/services", alt: windowed(LOGS_TRACES_PATH, span), count: apps.length },
			empty: !apps.length,
			summary: m.ISSUE_PROGRESS_APPS(apps.length),
		};
	});

	define(
		"compare_app",
		"Compares one app in a window (at most 2 hours, the end of the scope by default) with the hour before: requests, errors and latency, the endpoints and dependencies (databases, external hosts) that got worse, new error types, new or growing warning and error log patterns (masked), CPU and memory, restarts, deploys and flag or settings changes nearby, the slowest and failing traces, and the likely causes ranked by a fixed rule.",
		{ ...appParam, ...windowParams },
		async (params) => {
			const app = appOf(ctx.scope, params.app);
			if (!app) throw new Error("NO_APP");
			const span = spanOf(ctx.scope, params);
			const start = Math.max(span.from, span.to - INVESTIGATION_LIMITS.maxDegradedMs);
			const compare = ctx.deps?.compare ?? liveCompare(ctx);
			const inv = await compare({ app, from: start, to: span.to }, ctx.reader);
			const { comparisonFacts } = await import("@/lib/problems/investigation-rex");
			const facts = comparisonFacts(inv);
			const traces = [...inv.traces.slowest.slice(0, 3), ...inv.traces.failing.slice(0, 3)];
			const empty = !inv.red || inv.red.after.requests + inv.red.before.requests === 0;
			return {
				data: { ...facts, notRead: inv.partial, traces: traces.map(traceView), ...(span.to - span.from > INVESTIGATION_LIMITS.maxDegradedMs ? { narrowedTo: { from: new Date(start).toISOString(), to: new Date(span.to).toISOString() } } : {}) },
				evidence: { label: m.ISSUE_EVIDENCE_COMPARE(app), query: m.ISSUE_QUERY_COMPARE(app, windowText({ from: start, to: span.to })), href: serviceTracesHref(app), count: inv.red?.after.requests ?? 0 },
				extraEvidence: traces.map((t) => ({
					source: "traces" as const,
					tool: "compare_app",
					label: t.error ? m.ISSUE_EVIDENCE_FAILING_TRACE(t.operation.slice(0, 80)) : m.ISSUE_EVIDENCE_SLOW_TRACE(t.operation.slice(0, 80), Math.round(t.ms)),
					query: m.ISSUE_QUERY_TRACE(t.traceId.slice(0, 32)),
					href: traceRecordHref(t.spanId, t.traceId),
					count: null,
				})),
				empty,
				note: empty ? "No traces for this app in the window: it may not be instrumented, or the name may differ (list_apps)." : undefined,
				summary: m.ISSUE_PROGRESS_COMPARED(app, inv.causes.length),
			};
		}
	);

	define(
		"get_slow_traces",
		"The slowest requests and the latest failing ones of an app in the window (optionally one operation), each with its trace id, duration and time.",
		{ ...appParam, operation: { type: "string", description: "One operation (span name), optional." }, ...windowParams },
		async (params) => {
			const app = appOf(ctx.scope, params.app);
			if (!app) throw new Error("NO_APP");
			const span = spanOf(ctx.scope, params, 2 * HOUR);
			const op = typeof params.operation === "string" && params.operation.trim() ? params.operation.trim().slice(0, 300) : null;
			const rows = await ctx.reader.traces(buildExampleTracesQuery("__TRACES__", span, app, op));
			const traces = rows.map((r) => ({ traceId: str(r.traceId, 64), spanId: str(r.spanId, 32), operation: str(r.operation, 200), ms: num(r.ms), error: !!num(r.error) || r.error === true, at: num(r.at), sample: str(r.sample, 8) }));
			return {
				data: { app, window: { from: new Date(span.from).toISOString(), to: new Date(span.to).toISOString() }, traces: traces.map((t) => ({ ...traceView(t), kind: t.sample })) },
				evidence: { label: m.ISSUE_EVIDENCE_TRACES(app), query: m.ISSUE_QUERY_TRACES(app, windowText(span)), href: serviceTracesHref(app), count: traces.length },
				extraEvidence: traces.slice(0, 6).map((t) => ({
					source: "traces" as const,
					tool: "get_slow_traces",
					label: t.error ? m.ISSUE_EVIDENCE_FAILING_TRACE(t.operation.slice(0, 80)) : m.ISSUE_EVIDENCE_SLOW_TRACE(t.operation.slice(0, 80), Math.round(t.ms)),
					query: m.ISSUE_QUERY_TRACE(t.traceId.slice(0, 32)),
					href: traceRecordHref(t.spanId, t.traceId),
					count: null,
				})),
				empty: !traces.length,
				summary: m.ISSUE_PROGRESS_TRACES(traces.length),
			};
		}
	);

	const logSearch = async (name: "search_logs" | "get_server_logs", params: any, filter: LogFilter, labelOf: (span: Span) => { label: string; query: string }) => {
		const span = spanOf(ctx.scope, params, 6 * HOUR);
		const [rows, timeline] = await Promise.all([ctx.reader.tables(logTemplatesPlan(span, filter)), ctx.reader.tables(logTimelinePlan(span, filter))]);
		const templates = rows.map((r) => ({
			template: str(r.template, 300),
			level: str(r.level, 10),
			app: str(r.app, 120),
			source: str(r.source, 20),
			host: str(r.host, 120),
			count: num(r.n),
			first: iso(r.first),
			last: iso(r.last),
		}));
		const buckets = timeline.map((r) => ({ at: iso(r.at), lines: num(r.n), errors: num(r.errors) }));
		const total = buckets.reduce((n, b) => n + b.lines, 0);
		const q = new URLSearchParams();
		const search = filter.phrase || (templates[0] ? templateSearchText(templates[0].template) : "");
		if (search) q.set("q", search);
		if (filter.app) q.set("services", filter.app);
		const { label, query } = labelOf(span);
		return {
			data: { window: { from: new Date(span.from).toISOString(), to: new Date(span.to).toISOString(), ...(span.clipped ? { clippedToLast6Hours: true } : {}) }, lines: total, timeline: buckets, templates },
			evidence: { label, query, href: q.toString() ? `${LOGS_PATH}?${q.toString()}` : filter.app ? serviceLogsHref(filter.app) : LOGS_PATH, count: total },
			empty: !total,
			summary: m.ISSUE_PROGRESS_LOGS(total, templates.length),
		} satisfies Outcome;
	};

	define(
		"search_logs",
		"Searches the app logs in a window (at most the last 6 hours of it): the matching lines as masked templates (numbers, ids, emails and secrets replaced) with level, app, count and first and last time, and how many matched in each slice of the window. Never raw lines.",
		{
			...appParam,
			phrase: { type: "string", description: "Text the lines contain (case-insensitive), e.g. 'timeout' or 'connection refused'. Optional." },
			min_level: { type: "string", description: "Lowest level: trace, debug, info, warn, error or fatal. Defaults to warn." },
			source: { type: "string", description: "Only one log source: app, container, system, file, syslog, windows_event. Optional." },
			...windowParams,
		},
		(params) => {
			const app = appOf(ctx.scope, params.app);
			const phrase = phraseOf(params.phrase);
			const source = sourceOf(params.source);
			const filter: LogFilter = { app, phrase, minLevel: levelOf(params.min_level) ?? "warn", ...(source ? { sources: [source] } : { excludeSources: ["k8s_event", "tetragon"] }) };
			return logSearch("search_logs", params, filter, (span) => ({ label: m.ISSUE_EVIDENCE_LOGS(app, phrase), query: m.ISSUE_QUERY_LOGS(app, phrase, filter.minLevel ?? "warn", windowText(span)) }));
		}
	);

	define(
		"get_server_logs",
		"Server logs the Shield360 collector ships from hosts and containers (system, syslog, file, Windows event and container logs) in a window (at most the last 6 hours of it), as masked templates with host, count and times, and a timeline.",
		{
			host: { type: "string", description: "One host (host.name), optional." },
			phrase: { type: "string", description: "Text the lines contain, optional." },
			min_level: { type: "string", description: "Lowest level. Defaults to warn." },
			...windowParams,
		},
		(params) => {
			const host = typeof params.host === "string" && params.host.trim() ? params.host.trim().slice(0, 256) : null;
			const phrase = phraseOf(params.phrase);
			const filter: LogFilter = { host, phrase, minLevel: levelOf(params.min_level) ?? "warn", sources: [...SERVER_SOURCES] };
			return logSearch("get_server_logs", params, filter, (span) => ({ label: m.ISSUE_EVIDENCE_SERVER_LOGS(host, phrase), query: m.ISSUE_QUERY_SERVER_LOGS(host, phrase, windowText(span)) }));
		}
	);

	define(
		"get_log_patterns",
		"Log patterns the AI Defense miner tracks: templates new in the window, ones that burst, and their rate, levels and apps, with the miner's label when it has one. No ClickHouse read.",
		appParam,
		async (params) => {
			const app = appOf(ctx.scope, params.app);
			const from = new Date(ctx.scope.from);
			const to = new Date(ctx.scope.to);
			const rows = await prisma.analystLogTemplate.findMany({
				where: { organisationId: ctx.organisationId, databaseConfigId: ctx.databaseConfigId, lastSeenAt: { gte: from }, firstSeenAt: { lte: to } },
				select: { template: true, levels: true, services: true, firstSeenAt: true, lastSeenAt: true, windowCount: true, ratePerMinute: true, baseline: true, burstAt: true, labelStatus: true, label: true },
				orderBy: { lastSeenAt: "desc" },
				take: 200,
			});
			const services = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x)) : []);
			const patterns = rows
				.filter((r) => !app || services(r.services).includes(app))
				.map((r) => {
					const label = r.labelStatus === "labeled" && r.label && typeof r.label === "object" ? (r.label as Row) : null;
					return {
						template: r.template.slice(0, 300),
						levels: services(r.levels).slice(0, 4),
						apps: services(r.services).slice(0, 5),
						firstSeen: r.firstSeenAt.toISOString(),
						lastSeen: r.lastSeenAt.toISOString(),
						newInWindow: !r.baseline && r.firstSeenAt >= from,
						burstInWindow: !!r.burstAt && r.burstAt >= from && r.burstAt <= to,
						perMinute: Math.round(r.ratePerMinute * 100) / 100,
						label: label ? { summary: str(label.summary, 240), severity: str(label.severity, 20), category: str(label.category, 40) } : null,
					};
				})
				.sort((a, b) => Number(b.burstInWindow) - Number(a.burstInWindow) || Number(b.newInWindow) - Number(a.newInWindow) || b.perMinute - a.perMinute)
				.slice(0, 15);
			const top = patterns.find((x) => x.burstInWindow || x.newInWindow) ?? patterns[0];
			return {
				data: { patterns },
				evidence: {
					label: m.ISSUE_EVIDENCE_PATTERNS(app),
					query: m.ISSUE_QUERY_PATTERNS(app, windowText({ from: from.getTime(), to: to.getTime() })),
					href: top ? `${LOGS_PATH}?${new URLSearchParams({ q: templateSearchText(top.template) }).toString()}` : LOGS_PATH,
					count: patterns.length,
				},
				empty: !patterns.length,
				summary: m.ISSUE_PROGRESS_PATTERNS(patterns.filter((x) => x.burstInWindow || x.newInWindow).length),
			};
		}
	);

	define(
		"search_cloudwatch_logs",
		"Searches the CloudWatch log groups connected for this environment, live, in a window (at most 6 hours): matching events as masked templates with counts and times, and a Logs Insights count per five minutes.",
		{
			groups: { type: "array", items: { type: "string" }, description: "Log group names from the brief's list. Defaults to all (at most 3)." },
			phrase: { type: "string", description: "Text the events contain, optional." },
			...windowParams,
		},
		async (params) => {
			if (!ctx.cloudWatch.length) throw new Error("NOT_CONNECTED");
			const { searchCloudWatchLogs } = await import("./cloudwatch-logs");
			const span = spanOf(ctx.scope, params, 6 * HOUR);
			const phrase = phraseOf(params.phrase);
			// One read against the budget: the call goes to AWS, not ClickHouse, but it is still bounded per turn.
			ctx.reader.charge();
			const wanted = Array.isArray(params.groups) ? params.groups.filter((g: unknown): g is string => typeof g === "string").slice(0, 3) : [];
			const source = ctx.cloudWatch.find((s) => !wanted.length || s.groups.some((g) => wanted.includes(g.name))) ?? ctx.cloudWatch[0];
			const summary = await searchCloudWatchLogs(source, { groups: wanted, phrase, from: span.from, to: span.to }, ctx.deps?.cloudWatch);
			const region = source.groups[0]?.region || source.config.regions[0] || "us-east-1";
			const group = summary.groups[0] ?? "";
			return {
				data: summary,
				evidence: {
					label: m.ISSUE_EVIDENCE_CLOUDWATCH(summary.groups.join(", "), phrase),
					query: m.ISSUE_QUERY_CLOUDWATCH(summary.groups.join(", "), phrase, windowText(span)),
					href: group ? `https://console.aws.amazon.com/cloudwatch/home?region=${encodeURIComponent(region)}#logsV2:log-groups/log-group/${encodeURIComponent(encodeURIComponent(group))}` : null,
					count: summary.events,
				},
				empty: !summary.events,
				summary: m.ISSUE_PROGRESS_CLOUDWATCH(summary.events),
			};
		}
	);

	define(
		"get_cloud_metrics",
		"Cloud metrics (AWS CloudWatch, Azure Monitor, Google Cloud) of the environment's connected cloud resources in the window against the period before it: average and peak now, average before, biggest moves first.",
		{
			service: { type: "string", description: "A cloud service id such as rds, ec2, lambda, elb, sqs. Optional." },
			resource: { type: "string", description: "Part of a resource name. Optional." },
			...windowParams,
		},
		async (params) => {
			const span = spanOf(ctx.scope, params, 24 * HOUR);
			const service = typeof params.service === "string" && /^[a-z0-9_-]{1,40}$/.test(params.service) ? params.service : null;
			const resource = phraseOf(params.resource);
			const rows = await ctx.reader.tables(cloudMetricsPlan(span, { service, resource }));
			const round = (v: unknown) => Math.round(num(v) * 1000) / 1000;
			const metrics = rows.map((r) => ({ cloud: str(r.cloud, 10), service: str(r.service, 40), resource: str(r.resource, 200), region: str(r.region, 40), metric: str(r.metric, 120), avgNow: round(r.avgNow), maxNow: round(r.maxNow), avgBefore: round(r.avgBefore), peakAt: iso(r.peakAt) }));
			return {
				data: { window: { from: new Date(span.from).toISOString(), to: new Date(span.to).toISOString() }, metrics },
				evidence: { label: m.ISSUE_EVIDENCE_CLOUD_METRICS, query: m.ISSUE_QUERY_CLOUD_METRICS(service, resource, windowText(span)), href: "/telemetry/cloud", count: metrics.length },
				empty: !metrics.length,
				summary: m.ISSUE_PROGRESS_METRICS(metrics.length),
			};
		}
	);

	define(
		"get_kubernetes_events",
		"Kubernetes events in the window by reason and object (restarts, OOM kills, back-offs, failed probes, evictions, scheduling failures), warnings first, with counts and times.",
		{
			namespace: { type: "string", description: "One namespace, optional." },
			object: { type: "string", description: "Part of a pod, deployment or node name, optional." },
			...windowParams,
		},
		async (params) => {
			const span = spanOf(ctx.scope, params, 24 * HOUR);
			const namespace = typeof params.namespace === "string" && /^[a-z0-9-]{1,63}$/.test(params.namespace) ? params.namespace : null;
			const objectName = phraseOf(params.object) ?? appOf(ctx.scope, null);
			const rows = await ctx.reader.tables(kubernetesEventsPlan(span, { namespace, object: objectName }));
			const events = rows.map((r) => ({ reason: str(r.reason, 80), type: str(r.type, 20), kind: str(r.kind, 40), object: str(r.object, 200), namespace: str(r.namespace, 80), count: num(r.n), messagePattern: str(r.message, 300), first: iso(r.first), last: iso(r.last) }));
			const warnings = events.filter((e) => e.type === "Warning").reduce((n, e) => n + e.count, 0);
			return {
				data: { window: { from: new Date(span.from).toISOString(), to: new Date(span.to).toISOString() }, events },
				evidence: { label: m.ISSUE_EVIDENCE_KUBERNETES, query: m.ISSUE_QUERY_KUBERNETES(namespace, objectName, windowText(span)), href: "/telemetry/kubernetes", count: events.length },
				empty: !events.length,
				summary: m.ISSUE_PROGRESS_KUBERNETES(warnings),
			};
		}
	);

	define(
		"get_security_events",
		"Edge and WAF security events in the window: counts by kind (WAF, sign-in, bots, rate limits, reputation, …), the routes and apps hit with blocked and monitored counts, client kinds, and the busiest client networks (addresses shown as networks).",
		windowParams,
		async (params) => {
			const span = spanOf(ctx.scope, params, 24 * HOUR);
			const q = buildEdgeInsightQueries("__TRACES__", { start: new Date(span.from), end: new Date(span.to) }, {});
			const [byKind, routes, clientKinds, totals, clients] = await Promise.all([ctx.reader.traces(q.byCategory), ctx.reader.traces(q.routes), ctx.reader.traces(q.clientKinds), ctx.reader.traces(q.totals), ctx.reader.traces(q.clients)]);
			const kinds = byKind.map((r) => ({ kind: str(r.value, 60), events: num(r.count) }));
			const total = kinds.reduce((n, k) => n + k.events, 0);
			const t = totals[0] ?? {};
			return {
				data: {
					window: { from: new Date(span.from).toISOString(), to: new Date(span.to).toISOString() },
					events: total,
					byKind: kinds.slice(0, 15),
					routes: routes.slice(0, 10).map((r) => ({ route: str(r.route, 200), app: str(r.app, 120), events: num(r.count), blocked: num(r.blocked), monitored: num(r.monitored) })),
					clientKinds: clientKinds.map((r) => ({ kind: str(r.value, 20), events: num(r.count) })),
					clientNetworks: clients.slice(0, 10).map((r) => ({ network: maskAddress(str(r.network, 64)), kind: str(r.kind, 20), events: num(r.count), blocked: num(r.blocked), rules: num(r.rules), last: str(r.last, 40) })),
					distinctClients: num(t.clients),
					wouldBlock: num(t.would_block),
				},
				// SHIELD: security drill-down — the chip keeps the window (#22), and each busiest network is its own chip.
				evidence: { label: m.ISSUE_EVIDENCE_SECURITY, query: m.ISSUE_QUERY_SECURITY(windowText(span)), href: wafWindowHref(span), count: total },
				extraEvidence: clients
					.slice(0, 5)
					.map((r) => maskAddress(str(r.network, 64)))
					.filter((network) => /^[0-9a-fA-F:.]{2,45}(\/\d{1,3})?$/.test(network))
					.map((network) => ({
						source: "security" as const,
						tool: "get_security_events",
						label: m.ISSUE_EVIDENCE_SECURITY_CLIENT(network),
						query: m.ISSUE_QUERY_SECURITY_CLIENT(network, windowText(span)),
						href: wafWindowHref(span, { client: network }),
						count: null,
					})),
				empty: !total,
				summary: m.ISSUE_PROGRESS_SECURITY(total),
			};
		}
	);

	// The alert investigation's tools, pointed at the end of the window: changes, anomalies, error groups, alerts, spend.
	const windowHours = Math.min(CONTEXT_MAX_HOURS, Math.max(1, Math.ceil((Date.parse(ctx.scope.to) - Date.parse(ctx.scope.from)) / HOUR)));
	const shared = investigationTools(
		ctx.deps?.sharedContext ?? {
			organisationId: ctx.organisationId,
			projectId: ctx.projectId,
			databaseConfigId: ctx.databaseConfigId,
			alert: { id: `issue-${ctx.turnId}`, kind: "", dedupeKey: "", firedAt: new Date(ctx.scope.to) },
			app: ctx.scope.apps.length === 1 ? ctx.scope.apps[0] : null,
			contentAllowed: ctx.contentAllowed,
			seen: { relatedAlerts: 0, earlierOccurrences: 0 },
		},
		p
	) as Record<string, Tool & { execute?: (input: any, options: any) => Promise<unknown>; inputSchema?: unknown }>;
	const reuse = (name: IssueToolName, description: string, evidence: (params: any, result: Row) => Outcome["evidence"], countOf: (result: Row) => number, opts: { cache?: boolean } = {}) => {
		const inner = shared[name];
		if (!inner?.execute) return;
		const props = ((inner.inputSchema as { jsonSchema?: { properties?: Record<string, unknown> } })?.jsonSchema?.properties ?? {}) as Record<string, unknown>;
		define(
			name,
			description,
			props,
			async (params) => {
				const withHours = props.hours && params.hours === undefined ? { ...params, hours: name === "get_related_alerts" ? Math.ceil(windowHours / 2) : windowHours } : params;
				const result = (await inner.execute!(withHours, {})) as Row;
				if (!result || result.success === false) throw new Error("READ_FAILED");
				const { success: _ok, ...rest } = result;
				const count = countOf(result);
				return { data: rest, evidence: evidence(withHours, result), empty: !count, summary: m.ISSUE_PROGRESS_FOUND(m.ISSUE_TOOL_LABELS[name], count) };
			},
			opts
		);
	};
	const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);
	const hoursText = (h: unknown) => windowText({ from: Date.parse(ctx.scope.to) - num(h) * HOUR, to: Date.parse(ctx.scope.to) });
	reuse(
		"get_recent_changes",
		"Deploys (new releases), feature flag changes and settings changes in the environment in the hours before the end of the window, newest first, each with minutes before the end. Pass an app to keep its changes and the ones naming no app.",
		(params) => ({ label: m.ISSUE_EVIDENCE_CHANGES, query: m.ISSUE_QUERY_CHANGES(appOf(ctx.scope, params.app), hoursText(params.hours)), href: "/releases", count: null }),
		(r) => len(r.changes)
	);
	reuse(
		"get_behavior_findings",
		"The behavior engine's anomalies (spikes, drops, drift, predicted breaches, new error log patterns) overlapping the hours before the end of the window, with the change each was linked to.",
		(params) => ({ label: m.ISSUE_EVIDENCE_BEHAVIOR, query: m.ISSUE_QUERY_BEHAVIOR(appOf(ctx.scope, params.app), hoursText(params.hours)), href: "/telemetry/behavior", count: null }),
		(r) => len(r.findings)
	);
	reuse(
		"get_error_issues",
		"Error groups (exception type, top code frame, count, first and last seen, releases, whether new in the window) seen in the hours before the end of the window, with a trace id of the latest. Messages only when the organization keeps free text.",
		(params) => {
			const app = appOf(ctx.scope, params.app);
			const to = Date.parse(ctx.scope.to);
			// The error log lines of the same hours, for a workspace without the Issues page.
			const alt = windowed(`${LOGS_PATH}?${new URLSearchParams({ severities: "ERROR,FATAL", ...(app ? { services: app } : {}) }).toString()}`, { from: to - num(params.hours) * HOUR, to });
			return { label: m.ISSUE_EVIDENCE_ERRORS, query: m.ISSUE_QUERY_ERRORS(app, hoursText(params.hours)), href: "/telemetry/issues", alt, count: null };
		},
		(r) => len(r.issues)
	);
	reuse(
		"get_related_alerts",
		"Alerts and security detections in the project around the end of the window (hours either side): kind, severity, title, times and occurrences. Credential stuffing, enumeration and other AI Defense detections show here.",
		(params) => ({ label: m.ISSUE_EVIDENCE_ALERTS, query: m.ISSUE_QUERY_ALERTS(hoursText(params.hours)), href: "/alerts", count: null }),
		(r) => len(r.alerts)
	);
	// Spend breaks down by people: never cached, so aliases stay this run's own.
	reuse(
		"get_spend_report",
		"AI spend for a time window, totals and an optional breakdown (by app, model, provider, user or machine). Use it for cost questions.",
		() => ({ label: m.ISSUE_EVIDENCE_SPEND, query: m.ISSUE_QUERY_SPEND(windowText({ from: Date.parse(ctx.scope.from), to: Date.parse(ctx.scope.to) })), href: "/costs", count: null }),
		(r) => (r && typeof r === "object" ? 1 : 0),
		{ cache: false }
	);

	// Only what the person may use is offered.
	for (const name of Object.keys(tools) as IssueToolName[]) if (!ctx.allowed.has(name)) delete tools[name];
	if (!ctx.cloudWatch.length) delete tools.search_cloudwatch_logs;
	return tools;
}

/** The problem investigation's comparison, over this turn's reader (its budget and 10-second reads). */
function liveCompare(ctx: IssueToolContext) {
	return async (target: { app: string; from: number; to: number }, reader: IssueReader): Promise<RootInvestigation> => {
		const { compareTarget } = await import("@/lib/problems/investigation");
		const windows = investigationWindows(target.from, target.to, ctx.now.getTime());
		return compareTarget(
			{ organisationId: ctx.organisationId, projectId: ctx.projectId, databaseConfigId: ctx.databaseConfigId },
			{ node: `service:${target.app}`, label: target.app, service: target.app, start: target.from, windows, storedChange: null },
			{
				traces: (_id, q) => reader.traces(q),
				tenant: async () => (q) => reader.tables(q),
				infra: (_id, q) => reader.tables(q),
				changes: async (t, since, until) => (await import("@/lib/behavior/live")).changes(t, since, until),
				now: () => ctx.now.getTime(),
			},
			{ canReadLogs: ctx.allowed.has("search_logs"), rawLogs: false, charts: false }
		);
	};
}
