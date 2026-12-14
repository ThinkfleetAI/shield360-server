import { traceIdOf } from "@/lib/platform/collector/trace-ids";
import { CAP, DATA_ACCESS_ATTACKS, emptyState, mergeState, type ChainState } from "./classify";

// SHIELD: AI Defense — chain counts taken straight from rows Shield360 is
// already handling, so the event path never reads ClickHouse to learn what it
// was just given:
//
//   spanDeltas   the Edge request spans ingest is writing (otlp/write.ts):
//                one delta per client, with the trace ids it used
//   raspDeltas   the RASP findings the SDK just reported (guard/events), per
//                trace id: joined to a client through spanDeltas' traces
//                (an in-memory map of recent traces), else one tiny read of
//                the Edge spans of those traces only (engine.ts)
//
// Pure. Only enums and shaped values are kept: a path's first segment as
// Edge reports it, rule ids, attack categories, client kinds. Never a request
// value.

export const EDGE_EVENT = "shield360.edge.event";

const DECOY_RULES = new Set(["deception.hit", "deception.suspicious", "honeypot.hit"]);
const AUTH_STATUSES = new Set(["401", "403"]);
const SHAPED = /^[A-Za-z0-9_./:@%+-]{1,80}$/;

export type SpanRow = Record<string, unknown>;
export type Delta = { actor: string; state: ChainState };

const attrs = (v: unknown): Record<string, string> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, string>) : {});
const shaped = (v: unknown) => (typeof v === "string" && SHAPED.test(v) ? v : "");
const list = (v: unknown) => (typeof v === "string" ? v.split(",").map((x) => x.trim()).filter((x) => SHAPED.test(x)) : []);

/** A DateTime64 literal ("2026-11-19 12:00:00.123456789") or ISO time to epoch ms; 0 when unreadable. */
export function timeOf(v: unknown): number {
	if (typeof v !== "string" || !v) return 0;
	const t = Date.parse(v.includes("T") ? v : `${v.replace(" ", "T").slice(0, 23)}Z`);
	return Number.isFinite(t) ? t : 0;
}

/** The actor of an Edge request span: its full address where Edge reports one, else its network. */
export function actorOf(a: Record<string, string>): string {
	const ip = shaped(a["shield360.edge.client.ip"]);
	return ip || shaped(a["shield360.edge.client.network"]);
}

/** Per-actor deltas from Edge request spans (spans of other kinds are ignored), and the trace each used. */
export function spanDeltas(rows: readonly SpanRow[]): { deltas: Map<string, ChainState>; traces: Map<string, string> } {
	const deltas = new Map<string, ChainState>();
	const traces = new Map<string, string>();
	for (const row of rows) {
		const a = attrs(row.SpanAttributes);
		if (!a["shield360.edge.request_id"]) continue;
		const actor = actorOf(a);
		if (!actor) continue;
		const ms = timeOf(row.Timestamp);
		const status = String(a["http.response.status_code"] ?? "");
		const path = shaped(a["shield360.edge.path"]);
		const kind = shaped(a["shield360.edge.client.kind"]);
		const trace = traceIdOf(row.TraceId);
		const d: ChainState = {
			...emptyState(),
			requests: 1,
			notFound: status === "404" ? 1 : 0,
			authFailures: AUTH_STATUSES.has(status) && a["shield360.edge.answered"] === "false" ? 1 : 0,
			paths: path ? [path] : [],
			kinds: kind ? [kind] : [],
			seconds: ms ? [Math.floor(ms / 1000)] : [],
			firstMs: ms,
			lastMs: ms,
			traces: trace ? [trace] : [],
		};
		const names = Array.isArray(row["Events.Name"]) ? (row["Events.Name"] as unknown[]) : [];
		const evAttrs = Array.isArray(row["Events.Attributes"]) ? (row["Events.Attributes"] as unknown[]) : [];
		names.forEach((name, i) => {
			if (name !== EDGE_EVENT) return;
			const e = attrs(evAttrs[i]);
			const rule = String(e["shield360.edge.rule"] ?? "");
			if (rule.startsWith("waf.") && rule !== "waf.failed") {
				d.wafEvents += 1;
				if (rule === "waf.blocked") d.wafBlocked += 1;
				d.wafRules = Array.from(new Set([...d.wafRules, ...list(e["shield360.edge.waf.rules"])])).slice(0, CAP.rules);
				d.wafCategories = Array.from(new Set([...d.wafCategories, ...list(e["shield360.edge.waf.attacks"])])).slice(0, CAP.categories);
			} else if (DECOY_RULES.has(rule)) d.decoyHits += 1;
			else if (rule === "bot.fake") d.fakeBot = true;
		});
		deltas.set(actor, mergeState(deltas.get(actor) ?? emptyState(), d));
		if (trace) traces.set(trace, actor);
	}
	return { deltas, traces };
}

export type RaspFinding = { traceId: string; attack: string; rule: string; decision: string; count: number; at: number };

/** RASP findings as reported (checked attributes), keyed by trace; those without a trace cannot be attributed. */
export function raspFindingsOf(events: readonly { name: string; time?: unknown; attrs: Record<string, unknown> }[], eventName: string): RaspFinding[] {
	const out: RaspFinding[] = [];
	for (const e of events) {
		if (e.name !== eventName) continue;
		const a = e.attrs;
		const traceId = traceIdOf(a["shield360.rasp.trace_id"]);
		const attack = shaped(a["shield360.rasp.attack"]);
		if (!traceId || !attack || attack === "baseline") continue;
		const count = Math.max(1, Math.min(100_000, Number(a["shield360.rasp.count"]) || 1));
		const at = typeof e.time === "number" ? e.time : timeOf(e.time) || Date.now();
		out.push({ traceId, attack, rule: shaped(a["shield360.rasp.rule"]), decision: shaped(a["shield360.rasp.decision"]), count, at });
	}
	return out;
}

/** One finding as chain counts. An SDK decoy (attack "deception") is a trap. */
export function raspDelta(f: RaspFinding): ChainState {
	const s = emptyState();
	if (f.attack === "deception") {
		s.decoyHits = f.count;
	} else {
		s.raspFindings = f.count;
		s.raspBlocked = f.decision === "blocked" ? f.count : 0;
		s.raspAttacks = [f.attack];
		s.raspRules = f.rule ? [f.rule] : [];
		s.dataAccess = DATA_ACCESS_ATTACKS.has(f.attack) && f.decision !== "blocked" ? f.count : 0;
	}
	s.traces = [f.traceId];
	s.firstMs = f.at;
	s.lastMs = f.at;
	return s;
}
