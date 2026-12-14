import prisma from "@/lib/prisma";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { TACTICS, type TacticId } from "@/lib/platform/analyst/case-investigation/attack-story/mitre";
import { maskAddress, maskAddressesIn } from "@/lib/platform/analyst/case-investigation/attack-story/assemble";
import { getFindingRow, toFindingViewFor } from "@/lib/platform/analyst/findings";
import { edgeFiltersFor, responseTarget } from "@/lib/platform/analyst/response";
import { isFindingSeverity } from "@/lib/platform/analyst/types";
import { ch } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { covers } from "@/lib/platform/response-rules/decide";
import { ACTIVE_OUTCOMES } from "@/lib/platform/response-rules/shared";
import type { Environment } from "@/lib/platform/response-rules/store";
import { sccCache } from "@/lib/platform/security-command/cache";
import {
	SCC_DETAIL_LIMITS,
	type SccActive,
	type SccAttackDecision,
	type SccAttackDetail,
	type SccAttackGroup,
	type SccDetailQuery,
	type SccDetailSeverity,
	type SccDetectionList,
	type SccDetectionRow,
	type SccEvidenceRow,
	type SccFindingDetail,
	type SccFindingSource,
	type SccRaspAttackGroup,
} from "@/lib/platform/security-command/detail-shared";
import { defaultTrafficReader, isoOf, networkOf, trafficTtl, type SccAccess } from "@/lib/platform/security-command/read";
import { SCC_WINDOW_MS, tacticOfAttack, tacticSources } from "@/lib/platform/security-command/shared";
import { buildEdgeActorsQuery, buildEdgeAttackQueries, buildWafQueries, EDGE_RULES_OF, stepFor, toWafRow, type EdgeAttackMatch, type RuntimeWindow } from "@/lib/security/runtime-events/shared";
import { consoleLog } from "@/utils/log";

// SHIELD: Security command center — the reads behind the drill-downs of
// question 4 (detail-shared.ts). Each is bounded: the command center's window
// (or, for one detection, at most a day around its alert), a LIMIT on every
// read, a page of clients or detections at a time, and the breakdown of a
// page read in one query, never one per row. ClickHouse answers are cached
// for everyone in the environment as long as the command center's own.
//
// What the caller sees is decided per request, after the cache: a client is
// its network unless the caller may block it (canSeeClientIps), and an
// address in a model's text is masked the same way; people stay aliases; no
// request value, body or secret is read, only rule names, attack names and
// the names of the inputs that matched.

type Row = Record<string, unknown>;
type Built = { sql: string; params: Record<string, unknown> };

export type DetailReader = {
	traces: (databaseConfigId: string, build: (table: string) => Built) => Promise<Row[]>;
	collector: (databaseConfigId: string, query: string, params?: Record<string, unknown>) => Promise<Row[]>;
};

export const defaultDetailReader: DetailReader = {
	traces: defaultTrafficReader.traces,
	collector: async (databaseConfigId, query, params = {}) => {
		if (!query.includes(tenantPredicate(databaseConfigId))) throw new Error("A collector query was about to run without its tenant filter.");
		const { data, err } = await intelligenceDataCollector({ query, query_params: params }, "query", databaseConfigId);
		if (err) throw new Error("Collector events could not be read.");
		return (Array.isArray(data) ? data : []) as Row[];
	},
};

export type DetailOptions = { reader?: DetailReader; now?: () => Date };

const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => {
	const x = Number(v);
	return Number.isFinite(x) ? x : 0;
};
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);
const decisionOf = (v: unknown): SccAttackDecision => (v === "blocked" ? "blocked" : v === "challenged" ? "challenged" : "allowed");

async function attempt<T>(name: string, work: () => Promise<T>): Promise<T | null> {
	try {
		return await work();
	} catch (err) {
		consoleLog(`Security command center detail read failed (${name}): ${err instanceof Error ? err.name : "error"}`);
		return null;
	}
}

/** Challenges and blocks in force in this environment, to mark the clients they cover. */
async function activeActions(databaseConfigId: string, now: Date) {
	return prisma.responseAction.findMany({
		where: { databaseConfigId, targetKind: "client_ip", outcome: { in: [...ACTIVE_OUTCOMES] }, expiresAt: { gt: now } },
		orderBy: { createdAt: "desc" },
		take: 50,
		select: { id: true, target: true, outcome: true, expiresAt: true },
	});
}

function activeFor(client: string, active: { id: string; target: string; outcome: string; expiresAt: Date | null }[]): SccActive | null {
	const hit = active.find((a) => covers(a.target, client) || covers(client, a.target));
	return hit ? { id: hit.id, outcome: hit.outcome === "blocked" ? "blocked" : "challenged", expiresAt: hit.expiresAt ? hit.expiresAt.toISOString() : null } : null;
}

// ------------------------------------------------------------------ tactic / attack

export function edgeMatchOf(q: Extract<SccDetailQuery, { kind: "tactic" | "attack" }>): EdgeAttackMatch | null {
	if (q.kind === "attack") return { kind: "attack", attack: q.attack };
	const src = tacticSources(q.tactic);
	const categoryRules = src.categories.flatMap((c) => EDGE_RULES_OF[c]);
	const waf = src.known.length || src.inject || src.scan || src.fallback ? { known: src.known, all: src.all, inject: src.inject, scan: src.scan, fallback: src.fallback } : null;
	if (!categoryRules.length && !waf) return null;
	return { kind: "tactic", categoryRules, waf };
}

export function raspAttackQuery(databaseConfigId: string, window: RuntimeWindow, attack: string | null): { query: string; params: Record<string, unknown> } {
	return {
		query: `SELECT app, attack, route, rule, decision, sum(count) AS events, toString(min(occurred_at)) AS first, toString(max(occurred_at)) AS last
			FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${tenantPredicate(databaseConfigId)} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}${attack ? " AND attack = {attack:String}" : ""}
			GROUP BY app, attack, route, rule, decision ORDER BY last DESC LIMIT ${SCC_DETAIL_LIMITS.rasp}`,
		params: attack ? { attack } : {},
	};
}

type AttackRaw = { groups: Row[] | null; rows: Row[] | null; rasp: Row[] | null; from: string; to: string; hasMore: boolean };

async function readAttackRaw(db: string, q: Extract<SccDetailQuery, { kind: "tactic" | "attack" }>, byAddress: boolean, reader: DetailReader, now: Date): Promise<AttackRaw> {
	const window = { start: new Date(now.getTime() - SCC_WINDOW_MS[q.window]), end: now };
	const match = edgeMatchOf(q);
	const opts = { byAddress, limit: SCC_DETAIL_LIMITS.groups, offset: q.page * SCC_DETAIL_LIMITS.groups, rows: SCC_DETAIL_LIMITS.rows };
	const edge = async () => {
		if (!match) return { groups: [] as Row[], rows: [] as Row[], hasMore: false };
		const groups = await reader.traces(db, (t) => buildEdgeAttackQueries(t, window, match, opts)!.groups);
		const page = groups.slice(0, SCC_DETAIL_LIMITS.groups);
		const keys = page.map((g) => str(g.client)).filter(Boolean);
		// The breakdown of every client on the page in one read.
		const rows = keys.length ? await reader.traces(db, (t) => buildEdgeAttackQueries(t, window, match, opts)!.rows(keys)) : [];
		return { groups: page, rows, hasMore: groups.length > SCC_DETAIL_LIMITS.groups };
	};
	const rasp = async () => {
		if (q.page > 0) return [] as Row[];
		const { query, params } = raspAttackQuery(db, window, q.kind === "attack" ? q.attack : null);
		return reader.collector(db, query, params);
	};
	const [e, r] = await Promise.all([attempt("edge", edge), attempt("rasp", rasp)]);
	return { groups: e?.groups ?? null, rows: e?.rows ?? null, rasp: r, from: window.start.toISOString(), to: window.end.toISOString(), hasMore: e?.hasMore ?? false };
}

/** Clients as the caller may see them; masked ones on one network become one. Pure. */
export function attackGroupsFor(groups: Row[], rows: Row[], clientIps: boolean, active: { id: string; target: string; outcome: string; expiresAt: Date | null }[]): SccAttackGroup[] {
	const out = new Map<string, SccAttackGroup>();
	const keyOf = new Map<string, string>();
	for (const g of groups) {
		const raw = str(g.client);
		if (!raw) continue;
		const shown = clientIps ? raw : networkOf(raw, str(g.network)) || maskAddress(raw);
		if (!shown) continue;
		keyOf.set(raw, shown);
		const prev = out.get(shown);
		const first = isoOf(g.first);
		const last = isoOf(g.last);
		if (prev) {
			prev.events += num(g.events);
			prev.blocked += num(g.blocked);
			prev.challenged += num(g.challenged);
			prev.allowed += num(g.allowed);
			prev.apps = Array.from(new Set([...prev.apps, ...strs(g.apps)])).slice(0, 5);
			prev.routes = Array.from(new Set([...prev.routes, ...strs(g.routes)])).slice(0, 5);
			prev.rules = Array.from(new Set([...prev.rules, ...strs(g.rules)])).slice(0, 8);
			if (first && (!prev.first || first < prev.first)) prev.first = first;
			if (last && (!prev.last || last > prev.last)) prev.last = last;
			continue;
		}
		out.set(shown, {
			client: shown,
			masked: !clientIps,
			kind: str(g.kind) || "unknown",
			events: num(g.events),
			blocked: num(g.blocked),
			challenged: num(g.challenged),
			allowed: num(g.allowed),
			apps: strs(g.apps).slice(0, 5),
			routes: strs(g.routes).slice(0, 5),
			rules: strs(g.rules).slice(0, 8),
			first,
			last,
			active: null,
			rows: [],
		});
	}
	for (const r of rows) {
		const group = out.get(keyOf.get(str(r.client)) ?? "");
		if (!group) continue;
		const row = { app: str(r.app), route: str(r.route), rule: str(r.rule), ruleIds: strs(r.rule_ids).slice(0, 5), decision: decisionOf(r.decision), events: num(r.events), last: isoOf(r.last) };
		const same = group.rows.find((x) => x.app === row.app && x.route === row.route && x.rule === row.rule && x.decision === row.decision);
		if (same) {
			same.events += row.events;
			same.ruleIds = Array.from(new Set([...same.ruleIds, ...row.ruleIds])).slice(0, 5);
			if (row.last && (!same.last || row.last > same.last)) same.last = row.last;
		} else if (group.rows.length < SCC_DETAIL_LIMITS.rowsPerGroup) group.rows.push(row);
	}
	for (const g of Array.from(out.values())) g.active = activeFor(g.client, active);
	return Array.from(out.values()).sort((a, b) => (b.last ?? "").localeCompare(a.last ?? ""));
}

/** RASP events by app; for a tactic, only the attacks filed under it. Pure. */
export function raspGroupsFor(rows: Row[], tactic: TacticId | null): SccRaspAttackGroup[] {
	const out = new Map<string, SccRaspAttackGroup>();
	for (const r of rows) {
		const attack = str(r.attack);
		if (tactic && tacticOfAttack(attack) !== tactic) continue;
		const app = str(r.app);
		const g = out.get(app) ?? { app, events: 0, blocked: 0, allowed: 0, first: null, last: null, rows: [] };
		const events = num(r.events);
		const decision: SccAttackDecision = str(r.decision) === "blocked" ? "blocked" : "allowed";
		const first = isoOf(r.first);
		const last = isoOf(r.last);
		g.events += events;
		if (decision === "blocked") g.blocked += events;
		else g.allowed += events;
		if (first && (!g.first || first < g.first)) g.first = first;
		if (last && (!g.last || last > g.last)) g.last = last;
		if (g.rows.length < SCC_DETAIL_LIMITS.rowsPerGroup) g.rows.push({ attack, route: str(r.route), rule: str(r.rule), decision, events, last });
		out.set(app, g);
	}
	return Array.from(out.values()).sort((a, b) => (b.last ?? "").localeCompare(a.last ?? ""));
}

/** A tactic bar or an attack chip: the events behind it in the window, by client. */
export async function attackDetail(env: Environment, q: Extract<SccDetailQuery, { kind: "tactic" | "attack" }>, access: SccAccess, options: DetailOptions = {}): Promise<SccAttackDetail> {
	const now = options.now ?? (() => new Date());
	const reader = options.reader ?? defaultDetailReader;
	const db = env.databaseConfigId;
	const key = `${db}|detail|${q.kind}|${q.kind === "tactic" ? q.tactic : q.attack}|${q.window}|${q.page}|${access.clientIps ? "ip" : "net"}`;
	const [raw, active] = await Promise.all([
		sccCache.get(key, trafficTtl(q.window), () => readAttackRaw(db, q, access.clientIps, reader, now())),
		access.rules ? attempt("active", () => activeActions(db, now())) : Promise.resolve([]),
	]);
	const r = raw.value;
	const tactic = q.kind === "tactic" ? q.tactic : (tacticOfAttack(q.attack) ?? "TA0001");
	return {
		kind: q.kind,
		tactic,
		attack: q.kind === "attack" ? q.attack : null,
		window: q.window,
		from: r.from,
		to: r.to,
		page: q.page,
		hasMore: r.hasMore,
		groups: attackGroupsFor(r.groups ?? [], r.rows ?? [], access.clientIps, active ?? []),
		rasp: raspGroupsFor(r.rasp ?? [], q.kind === "tactic" ? q.tactic : null),
		failed: { edge: r.groups === null, rasp: r.rasp === null },
		can: { act: access.act, cases: access.casesManage, clientIps: access.clientIps },
	};
}

// ------------------------------------------------------------------ alerts (shared)

/** The labels an alert's attributes may show: names and counts, never a value someone sent. */
export function alertLabels(attributes: unknown) {
	const a = attributes && typeof attributes === "object" && !Array.isArray(attributes) ? (attributes as Record<string, unknown>) : {};
	const text = (k: string) => (typeof a[k] === "string" ? (a[k] as string).slice(0, 120) : "");
	const count = Number(a.count);
	return {
		app: text("app"),
		route: text("route"),
		attack: text("attack"),
		rule: text("rule") || text("ruleId"),
		decision: text("decision") || text("action"),
		sink: text("sink"),
		source: text("source"),
		tool: text("tool"),
		client: text("client"),
		kinds: (Array.isArray(a.kinds) ? a.kinds : typeof a.kinds === "string" ? String(a.kinds).split(",") : []).map((k) => str(k).trim().slice(0, 60)).filter(Boolean).slice(0, 8),
		count: Number.isFinite(count) && count > 0 ? count : null,
	};
}

/** The MITRE tactic a detection's alert points to: its attack's, and a guard leak's is exfiltration. */
export function tacticOfAlert(kind: string, attack: string): TacticId | null {
	if (attack) return tacticOfAttack(attack);
	if (kind.startsWith("guard.")) return "TA0010";
	return null;
}

// ------------------------------------------------------------------ severity

/** The open detections of one severity, newest first, a page at a time, with the app and rule their alerts name. */
export async function detectionList(env: Environment, q: Extract<SccDetailQuery, { kind: "severity" }>, access: SccAccess & { canSeePeople: boolean }): Promise<SccDetectionList> {
	const db = env.databaseConfigId;
	const where = { databaseConfigId: db, severity: q.severity, status: { in: ["new", "acknowledged"] } };
	const [rows, total] = await Promise.all([
		prisma.analystFinding.findMany({
			where,
			orderBy: [{ createdAt: "desc" }, { id: "desc" }],
			take: SCC_DETAIL_LIMITS.findings + 1,
			...(q.cursor ? { cursor: { id: q.cursor }, skip: 1 } : {}),
		}),
		prisma.analystFinding.count({ where }),
	]);
	const page = rows.slice(0, SCC_DETAIL_LIMITS.findings);
	const alertIds = Array.from(new Set(page.map((r) => r.alertEventId).filter((v): v is string => !!v)));
	// Every alert on the page in one read.
	const alerts = alertIds.length
		? await prisma.alertEvent.findMany({ where: { id: { in: alertIds }, organisationId: env.organisationId }, select: { id: true, kind: true, attributes: true, firedAt: true, lastSeenAt: true, occurrences: true } })
		: [];
	const byId = new Map(alerts.map((a) => [a.id, a]));
	const out: SccDetectionRow[] = page.map((row) => {
		const view = toFindingViewFor(row, access.canSeePeople);
		const alert = row.alertEventId ? byId.get(row.alertEventId) : undefined;
		const labels = alert ? alertLabels(alert.attributes) : null;
		return {
			id: row.id,
			title: access.clientIps ? view.title : maskAddressesIn(view.title),
			kind: view.kind,
			severity: (isFindingSeverity(row.severity) ? row.severity : "warning") as SccDetailSeverity,
			status: view.status,
			app: labels?.app || null,
			rule: labels ? labels.rule || labels.attack || labels.kinds.join(", ") || null : null,
			first: alert ? alert.firedAt.toISOString() : (view.evidence.timeRange?.start ?? null),
			last: alert ? alert.lastSeenAt.toISOString() : (view.evidence.timeRange?.end ?? null),
			count: alert ? Math.max(alert.occurrences, labels?.count ?? 0) : null,
			createdAt: row.createdAt.toISOString(),
		};
	});
	return { severity: q.severity, total, rows: out, nextCursor: rows.length > SCC_DETAIL_LIMITS.findings ? (page[page.length - 1]?.id ?? null) : null };
}

// ------------------------------------------------------------------ one detection

/** The window one detection's evidence is read over: from an hour before it fired, at most a day, never past now. */
export function evidenceWindow(firedAt: Date, lastSeenAt: Date, now: Date): RuntimeWindow {
	const end = new Date(Math.min(lastSeenAt.getTime() + 5 * 60_000, now.getTime()));
	const start = new Date(Math.max(firedAt.getTime() - 3_600_000, end.getTime() - SCC_DETAIL_LIMITS.detailWindowMs));
	return { start: start < end ? start : new Date(end.getTime() - 3_600_000), end };
}

export function raspEvidenceQueries(databaseConfigId: string, window: RuntimeWindow) {
	const from = `FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${tenantPredicate(databaseConfigId)} AND app = {app:String} AND attack = {attack:String} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}`;
	const step = Math.max(60, stepFor(window));
	return {
		recent: `SELECT toString(occurred_at) AS occurred, route, method, rule, attack, sink, decision, count ${from} ORDER BY occurred_at DESC, event_id LIMIT ${SCC_DETAIL_LIMITS.evidence}`,
		series: `SELECT toString(toStartOfInterval(occurred_at, toIntervalSecond(${step}))) AS at, sumIf(count, decision = 'blocked') AS blocked, sumIf(count, decision != 'blocked') AS allowed ${from} GROUP BY at ORDER BY at LIMIT ${SCC_DETAIL_LIMITS.timeline}`,
	};
}

/** One detection, as the caller may see it. Null when it is not in this environment. */
export async function findingDetail(
	env: Environment,
	id: string,
	access: SccAccess & { canSeePeople: boolean; triage: boolean },
	options: DetailOptions = {}
): Promise<SccFindingDetail | null> {
	const now = (options.now ?? (() => new Date()))();
	const reader = options.reader ?? defaultDetailReader;
	const db = env.databaseConfigId;
	const row = await getFindingRow(db, id);
	if (!row) return null;
	const view = toFindingViewFor(row, access.canSeePeople);
	const mask = (text: string) => (access.clientIps ? text : maskAddressesIn(text));
	const alert = row.alertEventId
		? await prisma.alertEvent.findFirst({
				where: { id: row.alertEventId, organisationId: env.organisationId },
				select: { id: true, kind: true, attributes: true, firedAt: true, lastSeenAt: true, occurrences: true },
			})
		: null;
	const labels = alert ? alertLabels(alert.attributes) : null;
	const target = alert ? responseTarget(alert) : null;
	const edgeFilters = target ? edgeFiltersFor(target) : null;
	const window = alert ? evidenceWindow(alert.firedAt, alert.lastSeenAt, now) : null;

	const caseRef = [row.id, ...(alert ? [alert.id] : [])];
	const [related, edgeRows, actors, raspRows, series, active] = await Promise.all([
		access.cases
			? attempt("case", () =>
					prisma.securityCaseEvidence.findFirst({
						where: { databaseConfigId: db, ref: { in: caseRef } },
						orderBy: { createdAt: "desc" },
						select: { case: { select: { id: true, title: true, status: true, severity: true } } },
					})
				)
			: Promise.resolve(null),
		edgeFilters && window ? attempt("edge", () => reader.traces(db, (t) => buildWafQueries(t, window, edgeFilters, SCC_DETAIL_LIMITS.evidence).list)) : Promise.resolve(null),
		edgeFilters && window ? attempt("actors", () => reader.traces(db, (t) => buildEdgeActorsQuery(t, window, edgeFilters))) : Promise.resolve(null),
		target && window ? attempt("rasp", () => reader.collector(db, raspEvidenceQueries(db, window).recent, { app: target.app, attack: target.attack })) : Promise.resolve(null),
		target && window ? attempt("series", () => reader.collector(db, raspEvidenceQueries(db, window).series, { app: target.app, attack: target.attack })) : Promise.resolve(null),
		access.rules ? attempt("active", () => activeActions(db, now)) : Promise.resolve([]),
	]);

	const shownClient = (ip: string, network: string) => (access.clientIps ? ip || network : networkOf(ip, network) || maskAddress(ip));
	const evidence: SccEvidenceRow[] = [];
	for (const r of edgeRows ?? []) {
		const w = toWafRow(r);
		evidence.push({
			source: "edge",
			at: isoOf(w.time),
			client: shownClient(w.clientIp, w.clientNetwork) || null,
			app: w.app,
			route: w.route,
			method: w.method,
			status: w.statusCode,
			rule: w.rule,
			ruleIds: w.ruleIds.slice(0, 8),
			attacks: w.attacks.slice(0, 8),
			targets: w.targets.slice(0, 8),
			decision: w.decision === "blocked" ? "blocked" : "allowed",
		});
	}
	for (const r of raspRows ?? []) {
		evidence.push({
			source: "rasp",
			at: isoOf(r.occurred),
			app: target?.app ?? "",
			route: str(r.route),
			method: str(r.method),
			rule: str(r.rule),
			attack: str(r.attack),
			sink: str(r.sink),
			decision: str(r.decision) === "blocked" ? "blocked" : "allowed",
			events: Math.max(1, num(r.count)),
		});
	}
	if (alert && labels && alert.kind.startsWith("guard.")) {
		evidence.push({ source: "guard", at: alert.lastSeenAt.toISOString(), action: labels.decision, kinds: labels.kinds, via: labels.source, tool: labels.tool, client: labels.client });
	}

	const sources = new Map<string, SccFindingSource>();
	for (const a of actors ?? []) {
		const address = str(a.address);
		const shown = access.clientIps ? address : maskAddress(address);
		if (!shown) continue;
		const prev = sources.get(shown);
		const last = isoOf(a.last);
		if (prev) {
			prev.events += num(a.events);
			if (last && (!prev.last || last > prev.last)) prev.last = last;
		} else sources.set(shown, { client: shown, masked: !access.clientIps, kind: str(a.kind) || "unknown", events: num(a.events), last, active: activeFor(shown, active ?? []) });
	}

	const tacticId = alert ? tacticOfAlert(alert.kind, labels?.attack ?? "") : null;
	const severity = (isFindingSeverity(row.severity) ? row.severity : "warning") as SccDetailSeverity;
	return {
		finding: {
			id: view.id,
			title: mask(view.title),
			summary: mask(view.summary),
			kind: view.kind,
			severity,
			confidence: view.confidence,
			status: view.status,
			feedback: view.feedback,
			createdAt: view.createdAt,
			investigated: !!row.model && view.kind === "investigation",
		},
		alert:
			alert && labels
				? {
						id: alert.id,
						kind: alert.kind,
						app: labels.app,
						route: labels.route,
						attack: labels.attack,
						rule: labels.rule,
						decision: labels.decision,
						firstSeen: alert.firedAt.toISOString(),
						lastSeen: alert.lastSeenAt.toISOString(),
						attempts: Math.max(alert.occurrences, labels.count ?? 0),
					}
				: null,
		tactic: tacticId ? { id: tacticId, name: TACTICS[tacticId] } : null,
		subjects: view.subjects.map((s) => ({ alias: s.alias, type: s.type })),
		sources: Array.from(sources.values())
			.sort((a, b) => b.events - a.events)
			.slice(0, SCC_DETAIL_LIMITS.sources),
		timeline: (series ?? []).map((r) => ({ at: isoOf(r.at) ?? "", blocked: num(r.blocked), allowed: num(r.allowed) })).filter((p) => p.at),
		evidence,
		from: window ? window.start.toISOString() : null,
		to: window ? window.end.toISOString() : null,
		relatedCase: related?.case ? { id: related.case.id, title: related.case.title, status: related.case.status, severity: related.case.severity } : null,
		failed: (!!edgeFilters && (edgeRows === null || actors === null)) || (!!target && (raspRows === null || series === null)),
		can: { triage: access.triage, act: access.act, cases: access.casesManage, investigate: access.triage && !!alert && !row.model, clientIps: access.clientIps },
	};
}
