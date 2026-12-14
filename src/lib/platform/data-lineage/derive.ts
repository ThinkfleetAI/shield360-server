import type { DataClass, DictionaryTable } from "@/lib/platform/data-gateway/types";
import {
	LINEAGE_LIMITS,
	LINEAGE_OUTCOMES,
	classOfKind,
	emptyOutcomes,
	isKind,
	isSensitive,
	nodeId,
	type LineageFilters,
	type LineageFlow,
	type LineageLink,
	type LineageNode,
	type LineageNodeRef,
	type LineageNodeRole,
	type LineageOrigin,
	type LineageReport,
	type LineageSummary,
	type OutcomeCounts,
} from "./types";

// SHIELD: data lineage — turning the aggregate rows each origin returns into
// flows, and flows into the graph, the table and the summary. Pure: the
// readers (sources.ts) hand in rows, nothing here touches a database.
//
// Minimisation is structural: each row type below names the only fields an
// origin may hand in — identifiers, counts and times. A value, prompt,
// argument, subject or filter value has nowhere to go.

const num = (value: unknown) => {
	const n = Number(value);
	return Number.isFinite(n) && n > 0 ? n : 0;
};

const name = (value: unknown) => (typeof value === "string" ? value.trim().slice(0, LINEAGE_LIMITS.nameChars) : "");

/** A ClickHouse "YYYY-MM-DD hh:mm:ss.sss" (UTC), or an ISO string, as ISO; empty when unreadable. */
export function isoTime(value: unknown): string {
	if (value instanceof Date) return Number.isNaN(value.getTime()) ? "" : value.toISOString();
	if (typeof value !== "string" || !value) return "";
	const text = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(value) ? `${value.replace(" ", "T")}${/[zZ]|[+-]\d{2}:?\d{2}$/.test(value) ? "" : "Z"}` : value;
	const t = Date.parse(text);
	return Number.isFinite(t) ? new Date(t).toISOString() : "";
}

function flowId(origin: LineageOrigin, source: LineageNodeRef | null, consumer: LineageNodeRef, destination: LineageNodeRef | null): string {
	return [origin, source ? nodeId(source) : "-", nodeId(consumer), destination ? nodeId(destination) : "-"].join("|");
}

function makeFlow(
	origin: LineageOrigin,
	source: LineageNodeRef | null,
	consumer: LineageNodeRef,
	destination: LineageNodeRef | null,
	init: Partial<Omit<LineageFlow, "id" | "origin" | "source" | "consumer" | "destination">> = {}
): LineageFlow {
	return {
		id: flowId(origin, source, consumer, destination),
		origin,
		source,
		consumer,
		destination,
		classes: init.classes ?? [],
		kinds: init.kinds ?? {},
		events: init.events ?? 0,
		rows: init.rows ?? 0,
		people: init.people ?? 0,
		outcomes: init.outcomes ?? emptyOutcomes(),
		firstSeen: init.firstSeen ?? "",
		lastSeen: init.lastSeen ?? "",
	};
}

const earlier = (a: string, b: string) => (!a ? b : !b ? a : a < b ? a : b);
const later = (a: string, b: string) => (!a ? b : !b ? a : a > b ? a : b);
const sortedClasses = (list: Iterable<DataClass>) => Array.from(new Set(list)).sort();

/**
 * Flows with the same id folded into one. People are distinct per row, so the
 * folded count is the largest row's: a lower bound, never an inflated sum.
 */
export function mergeFlows(flows: LineageFlow[]): LineageFlow[] {
	const byId = new Map<string, LineageFlow>();
	for (const flow of flows) {
		const prior = byId.get(flow.id);
		if (!prior) {
			byId.set(flow.id, { ...flow, kinds: { ...flow.kinds }, outcomes: { ...flow.outcomes }, classes: [...flow.classes] });
			continue;
		}
		prior.events += flow.events;
		prior.rows += flow.rows;
		prior.people = Math.max(prior.people, flow.people);
		for (const o of LINEAGE_OUTCOMES) prior.outcomes[o] += flow.outcomes[o];
		for (const [kind, n] of Object.entries(flow.kinds)) prior.kinds[kind] = (prior.kinds[kind] ?? 0) + n;
		prior.classes = sortedClasses([...prior.classes, ...flow.classes]);
		prior.firstSeen = earlier(prior.firstSeen, flow.firstSeen);
		prior.lastSeen = later(prior.lastSeen, flow.lastSeen);
	}
	return Array.from(byId.values());
}

// ---------------------------------------------------------------- guard decisions

/** One aggregate of guard decisions: grouped by channel, what was checked, tool or app, and model. */
export type GuardFlowRow = {
	source: string;
	target: string;
	client: string;
	model: string;
	events: number | string;
	allowed: number | string;
	warned: number | string;
	redacted: number | string;
	blocked: number | string;
	people: number | string;
	first_seen: string;
	last_seen: string;
};

/** Events per sensitive-data kind for the same grouping. */
export type GuardKindRow = { source: string; target: string; client: string; model: string; kind: string; events: number | string };

const GUARD_CHANNELS = new Set(["coding_agent", "sdk", "extension", "proxy"]);

/**
 * Where a guard decision says data came from, who used it and where it went.
 *
 *   source       the channel and what was checked: prompts or files in a
 *                managed browser, a coding agent's prompts, tool input or
 *                files, the AI proxy's prompts, an app's requests (SDK)
 *   consumer     the coding agent or app that held the data; for browsers and
 *                the proxy, the people behind them (counted, never named)
 *   destination  the model when recorded, else the AI site or API the browser
 *                or proxy sent to; unknown for coding agents and apps that do
 *                not report a model
 */
export function guardRefs(row: Pick<GuardFlowRow, "source" | "target" | "client" | "model">): { source: LineageNodeRef; consumer: LineageNodeRef; destination: LineageNodeRef | null } {
	const channel = GUARD_CHANNELS.has(row.source) ? row.source : "other";
	const target = name(row.target) || "prompt";
	const client = name(row.client);
	const model = name(row.model);
	const source: LineageNodeRef = { type: "channel", name: `${channel}/${target}` };
	let consumer: LineageNodeRef;
	if (channel === "extension" || channel === "proxy") consumer = { type: "ai_tool", name: channel };
	else if (channel === "sdk") consumer = { type: "app", name: client || "unknown" };
	else consumer = { type: "ai_tool", name: client || channel };
	let destination: LineageNodeRef | null = null;
	if (model) destination = { type: "model", name: model };
	else if ((channel === "extension" || channel === "proxy") && client) destination = { type: "ai_service", name: client };
	return { source, consumer, destination };
}

const groupKey = (r: Pick<GuardFlowRow, "source" | "target" | "client" | "model">) => [r.source, r.target, r.client, r.model].join("\u0000");

export function guardFlows(rows: GuardFlowRow[], kindRows: GuardKindRow[]): LineageFlow[] {
	const kindsByGroup = new Map<string, Record<string, number>>();
	for (const k of kindRows) {
		const kind = name(k.kind);
		if (!isKind(kind)) continue;
		const key = groupKey(k);
		const kinds = kindsByGroup.get(key) ?? {};
		kinds[kind] = (kinds[kind] ?? 0) + num(k.events);
		kindsByGroup.set(key, kinds);
	}
	return mergeFlows(
		rows.map((r) => {
			const { source, consumer, destination } = guardRefs(r);
			const kinds = kindsByGroup.get(groupKey(r)) ?? {};
			const classes = sortedClasses(Object.keys(kinds).map(classOfKind).filter((c): c is DataClass => !!c));
			const outcomes: OutcomeCounts = { allowed: num(r.allowed), warned: num(r.warned), masked: num(r.redacted), blocked: num(r.blocked), error: 0 };
			return makeFlow("guard", source, consumer, destination, {
				classes,
				kinds,
				events: num(r.events),
				people: num(r.people),
				outcomes,
				firstSeen: isoTime(r.first_seen),
				lastSeen: isoTime(r.last_seen),
			});
		})
	);
}

// ---------------------------------------------------------------- MCP gateway tool calls

/** One aggregate of an agent's tool calls through the gateway, by tool and resource. */
export type ToolCallFlowRow = {
	agent_id: string;
	agent_name: string;
	tool: string;
	resource_kind: string;
	resource_id: string;
	events: number | string;
	ok: number | string;
	redacted: number | string;
	denied: number | string;
	errors: number | string;
	first_seen: string;
	last_seen: string;
};

/**
 * A gateway tool call moves data between a connected system (an MCP server or
 * API, or Shield360's documents and contexts) and the agent, through the tool.
 * A call whose result had sensitive values redacted counts as masked.
 */
export function toolCallFlows(rows: ToolCallFlowRow[], resourceNames: Map<string, string>): LineageFlow[] {
	return mergeFlows(
		rows.map((r) => {
			const kind = name(r.resource_kind);
			const id = name(r.resource_id);
			const resourceName = (id && resourceNames.get(id)) || (kind === "documents" || kind === "contexts" ? kind : id || kind || "unknown");
			const source: LineageNodeRef = { type: "connected_system", name: resourceName };
			const consumer: LineageNodeRef = { type: "agent", name: name(r.agent_name) || name(r.agent_id) || "unknown" };
			const destination: LineageNodeRef = { type: "mcp_tool", name: name(r.tool) || "unknown" };
			const ok = num(r.ok);
			const masked = Math.min(ok, num(r.redacted));
			return makeFlow("mcp_gateway", source, consumer, destination, {
				events: num(r.events),
				outcomes: { allowed: ok - masked, warned: 0, masked, blocked: num(r.denied), error: num(r.errors) },
				firstSeen: isoTime(r.first_seen),
				lastSeen: isoTime(r.last_seen),
			});
		})
	);
}

// ---------------------------------------------------------------- data gateway access records

/** The fields of an access record lineage reads: names and counts, never a value. */
export type AccessRecordRow = {
	principalId: string;
	principalName: string;
	channel: string;
	tableName: string;
	fieldsClear: string[];
	fieldsMasked: string[];
	fieldsDenied: string[];
	rowCount: number;
	outcome: string;
	createdAt: Date | string;
};

/**
 * A governed read moves rows of a dictionary table to an agent, through
 * data.query on the MCP gateway (or to a person's screen, on Try it). The
 * classes are those the dictionary gives the fields asked for, whether they
 * came back clear, masked or were denied.
 */
export function accessFlows(records: AccessRecordRow[], dictionary: DictionaryTable[]): LineageFlow[] {
	const classOf = new Map<string, DataClass>();
	for (const t of dictionary) for (const c of t.columns) classOf.set(`${t.tableName}.${c.name}`, c.dataClass);
	return mergeFlows(
		records.map((r) => {
			const table = name(r.tableName) || "unknown";
			const fields = [...r.fieldsClear, ...r.fieldsMasked, ...r.fieldsDenied];
			const classes = sortedClasses(fields.map((f) => classOf.get(`${table}.${f}`)).filter((c): c is DataClass => !!c));
			const outcomes = emptyOutcomes();
			if (r.outcome === "denied") outcomes.blocked = 1;
			else if (r.outcome === "error") outcomes.error = 1;
			else if (r.fieldsMasked.length) outcomes.masked = 1;
			else outcomes.allowed = 1;
			const at = isoTime(r.createdAt);
			return makeFlow(
				"data_gateway",
				{ type: "dataset", name: table },
				{ type: "agent", name: name(r.principalName) || name(r.principalId) || "unknown" },
				r.channel === "try_it" ? { type: "output", name: "try_it" } : { type: "mcp_tool", name: "data.query" },
				{ classes, events: 1, rows: r.outcome === "ok" ? num(r.rowCount) : 0, outcomes, firstSeen: at, lastSeen: at }
			);
		})
	);
}

// ---------------------------------------------------------------- traces

/** One aggregate of spans: the service that emitted them and what they reached. */
export type TraceFlowRow = {
	app: string;
	kind: string;
	target: string;
	provider: string;
	events: number | string;
	errors: number | string;
	first_seen: string;
	last_seen: string;
};

/**
 * Spans say which service read a database and which called a model or a tool.
 * Spans carry no classification: these flows are unclassified, which is not
 * the same as holding no sensitive data.
 */
export function traceFlows(rows: TraceFlowRow[]): LineageFlow[] {
	return mergeFlows(
		rows.flatMap((r) => {
			const app: LineageNodeRef = { type: "app", name: name(r.app) || "unknown" };
			const target = name(r.target);
			if (!target) return [];
			const events = num(r.events);
			const errors = Math.min(events, num(r.errors));
			const init = { events, outcomes: { ...emptyOutcomes(), allowed: events - errors, error: errors }, firstSeen: isoTime(r.first_seen), lastSeen: isoTime(r.last_seen) };
			if (r.kind === "database") return [makeFlow("traces", { type: "database", name: target }, app, null, init)];
			if (r.kind === "model") {
				const provider = name(r.provider);
				return [makeFlow("traces", null, app, { type: "model", name: provider ? `${provider}/${target}` : target }, init)];
			}
			if (r.kind === "tool") return [makeFlow("traces", null, app, { type: "mcp_tool", name: target }, init)];
			return [];
		})
	);
}

// ---------------------------------------------------------------- filters, graph and summary

export function matchesClassification(flow: LineageFlow, classification: string): boolean {
	if (classification === "unclassified") return !flow.classes.length && !Object.keys(flow.kinds).length;
	return flow.classes.includes(classification as DataClass) || classification in flow.kinds;
}

export function filterFlows(flows: LineageFlow[], filters: LineageFilters): LineageFlow[] {
	return flows.filter(
		(f) =>
			(!filters.origin || f.origin === filters.origin) &&
			(!filters.source || (f.source && nodeId(f.source) === filters.source)) &&
			(!filters.consumer || nodeId(f.consumer) === filters.consumer) &&
			(!filters.destination || (f.destination && nodeId(f.destination) === filters.destination)) &&
			(!filters.classification || matchesClassification(f, filters.classification))
	);
}

/** Busiest first; ties by id, so the order is stable. */
export function sortFlows(flows: LineageFlow[]): LineageFlow[] {
	return [...flows].sort((a, b) => b.events - a.events || a.id.localeCompare(b.id));
}

export function buildGraph(flows: LineageFlow[]): { nodes: LineageNode[]; links: LineageLink[] } {
	const nodes = new Map<string, LineageNode>();
	const links = new Map<string, LineageLink>();
	const observed = new Set<string>();
	const touch = (ref: LineageNodeRef, role: LineageNodeRole, flow: LineageFlow) => {
		const id = `${role}/${nodeId(ref)}`;
		const node = nodes.get(id) ?? { ...ref, id, role, events: 0, flows: 0, classes: [] };
		node.events += flow.events;
		node.flows += 1;
		node.classes = sortedClasses([...node.classes, ...flow.classes]);
		nodes.set(id, node);
		return id;
	};
	const link = (from: string, to: string, flow: LineageFlow) => {
		const key = `${from}>${to}`;
		const l = links.get(key) ?? { from, to, events: 0, flows: 0, sensitive: false };
		l.events += flow.events;
		l.flows += 1;
		l.sensitive = l.sensitive || isSensitive(flow);
		// SHIELD: dataset registry — a line is declared only while no observed flow is behind it.
		if (!flow.declared) observed.add(key);
		links.set(key, l);
	};
	for (const flow of flows) {
		const consumer = touch(flow.consumer, "consumer", flow);
		if (flow.source) link(touch(flow.source, "source", flow), consumer, flow);
		if (flow.destination) link(consumer, touch(flow.destination, "destination", flow), flow);
	}
	return {
		nodes: Array.from(nodes.values()).sort((a, b) => b.events - a.events || a.id.localeCompare(b.id)),
		links: Array.from(links.entries())
			.map(([key, l]) => (observed.has(key) ? l : { ...l, declared: true }))
			.sort((a, b) => b.events - a.events || `${a.from}>${a.to}`.localeCompare(`${b.from}>${b.to}`)),
	};
}

export function summarise(flows: LineageFlow[]): LineageSummary {
	const outcomes = emptyOutcomes();
	const sources = new Set<string>();
	const consumers = new Set<string>();
	const destinations = new Set<string>();
	const byKey = new Map<string, { key: string; family: "class" | "kind"; flows: number; events: number }>();
	const byOrigin = { data_gateway: 0, mcp_gateway: 0, guard: 0, traces: 0, registry: 0 };
	let events = 0;
	let sensitiveFlows = 0;
	const add = (key: string, family: "class" | "kind", n: number) => {
		const entry = byKey.get(`${family}/${key}`) ?? { key, family, flows: 0, events: 0 };
		entry.flows += 1;
		entry.events += n;
		byKey.set(`${family}/${key}`, entry);
	};
	for (const f of flows) {
		events += f.events;
		byOrigin[f.origin] += 1;
		for (const o of LINEAGE_OUTCOMES) outcomes[o] += f.outcomes[o];
		if (f.source) sources.add(nodeId(f.source));
		consumers.add(nodeId(f.consumer));
		if (f.destination) destinations.add(nodeId(f.destination));
		if (isSensitive(f)) sensitiveFlows += 1;
		for (const c of f.classes) add(c, "class", f.events);
		for (const [kind, n] of Object.entries(f.kinds)) add(kind, "kind", n);
	}
	return {
		flows: flows.length,
		events,
		sources: sources.size,
		consumers: consumers.size,
		destinations: destinations.size,
		outcomes,
		sensitiveFlows,
		byClassification: Array.from(byKey.values()).sort((a, b) => b.events - a.events || a.key.localeCompare(b.key)),
		byOrigin,
	};
}

const uniqueRefs = (refs: (LineageNodeRef | null)[]) => {
	const seen = new Map<string, LineageNodeRef>();
	for (const r of refs) if (r) seen.set(nodeId(r), r);
	return Array.from(seen.values()).sort((a, b) => nodeId(a).localeCompare(nodeId(b)));
};

/** The whole report: filters applied, busiest flows kept, graph and summary built from what is kept. */
export function buildReport(
	all: LineageFlow[],
	window: { start: Date; end: Date },
	filters: LineageFilters,
	unavailable: LineageOrigin[],
	maxFlows: number = LINEAGE_LIMITS.maxFlows
): LineageReport {
	const matched = sortFlows(filterFlows(all, filters));
	const flows = matched.slice(0, maxFlows);
	const { nodes, links } = buildGraph(flows);
	const classifications = new Set<string>();
	for (const f of all) {
		for (const c of f.classes) classifications.add(c);
		for (const k of Object.keys(f.kinds)) classifications.add(k);
	}
	return {
		window: { start: window.start.toISOString(), end: window.end.toISOString() },
		filters,
		flows,
		nodes,
		links,
		summary: summarise(matched),
		options: {
			sources: uniqueRefs(all.map((f) => f.source)),
			consumers: uniqueRefs(all.map((f) => f.consumer)),
			destinations: uniqueRefs(all.map((f) => f.destination)),
			classifications: Array.from(classifications).sort(),
		},
		truncated: matched.length > flows.length,
		unavailable,
	};
}
