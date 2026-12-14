import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { QUERY_SECONDS, read, timeOf } from "@/lib/infrastructure/read";
import type { Window } from "@/lib/infrastructure/sql";
import type { DetailTarget } from "@/lib/infrastructure/shared";
import { FRAGMENT_KEYS, MAX_MATCH_VALUES, buildFragmentsQuery, fragmentWindow, type FragmentTable, type Match, type Query } from "@/lib/resources/sql";
import { mergeFragments, sourcesOf, type Fragment, type Resource, type ResourceType } from "@/lib/resources/identity";
import type { ResourceView } from "@/lib/resources/shared";

// SHIELD: resource merging — one host's, node's or pod's merged resource:
// every source that reported it, under any of its names, and its attributes
// with conflicting values kept. Read from the project's own ClickHouse (the
// config the caller is in), at read time, with nothing stored.
//
// Two passes, each three bounded reads (metrics, logs, traces): first by the
// name the page was opened with, then (hosts only) by the strong identifiers
// those fragments carried (host.id, k8s.node.uid), which finds the same
// machine reported under another name. A table that cannot be read is named
// in `partial`; the others still count.

type Row = Record<string, unknown>;

const TABLE_NAMES: Record<Exclude<FragmentTable, "traces">, string> = { metrics: "otel_metrics_gauge", logs: "otel_logs" };

/** A row of a fragments read as a fragment. */
export function fragmentOf(row: Row): Fragment {
	const attrs: Record<string, string> = {};
	for (const key of FRAGMENT_KEYS) {
		const v = row[key];
		if (typeof v === "string" && v !== "") attrs[key] = v;
	}
	const scopes = Array.isArray(row.scopes) ? (row.scopes as unknown[]).map(String) : [];
	const n = Number(row.n);
	return { attrs, sources: sourcesOf(attrs, scopes), lastSeen: timeOf(row.lastSeen), count: Number.isFinite(n) ? n : undefined };
}

async function readTraces(tenantId: string, w: Window, m: Match): Promise<Row[]> {
	const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
	const scope = await traceReadScope(tenantId);
	const q = buildFragmentsQuery("traces", scope.table, w, m);
	if (!q) return [];
	const { err, data } = await queryScopedTracesSql(q.sql, scope, tenantId, { query_params: q.params, clickhouse_settings: { max_execution_time: QUERY_SECONDS } });
	if (err && isMissingTable(err)) return [];
	if (err) throw new Error("Traces could not be read.");
	return Array.isArray(data) ? (data as Row[]) : [];
}

/** The fragments `m` matches in each table; a table that fails is named in `partial`. */
async function fragments(tenantId: string, w: Window, m: Match, partial: Set<FragmentTable>): Promise<Fragment[]> {
	const reads: [FragmentTable, () => Promise<Row[]>][] = [
		["metrics", () => runOrEmpty(tenantId, buildFragmentsQuery("metrics", TABLE_NAMES.metrics, w, m))],
		["logs", () => runOrEmpty(tenantId, buildFragmentsQuery("logs", TABLE_NAMES.logs, w, m))],
		["traces", () => readTraces(tenantId, w, m)],
	];
	const results = await Promise.all(
		reads.map(async ([table, run]) => {
			try {
				return await run();
			} catch {
				partial.add(table);
				return [];
			}
		})
	);
	return results.flat().map(fragmentOf);
}

const runOrEmpty = (tenantId: string, q: Query | null) => (q ? read(tenantId, q) : Promise.resolve([] as Row[]));

/** What the page was opened with, as a match and a resource type. */
export function firstMatch(target: DetailTarget): { type: ResourceType; match: Match } {
	if (target.kind === "pod") return { type: "pod", match: { pods: [{ namespace: target.namespace || "", name: target.name }] } };
	if (target.kind === "node") return { type: "host", match: { nodeNames: [target.name] } };
	return { type: "host", match: { hostNames: [target.name] } };
}

/** The strong host identifiers fragments carry, for the second pass. */
export function secondMatch(found: readonly Fragment[]): Match | null {
	const hostIds = Array.from(new Set(found.map((f) => f.attrs["host.id"]).filter(Boolean))).sort().slice(0, MAX_MATCH_VALUES);
	const nodeUids = Array.from(new Set(found.map((f) => f.attrs["k8s.node.uid"]).filter(Boolean))).sort().slice(0, MAX_MATCH_VALUES);
	return hostIds.length || nodeUids.length ? { hostIds, nodeUids } : null;
}

const key = (f: Fragment) => JSON.stringify(Object.entries(f.attrs).sort());

/** Fragments that read the same twice (both passes, or two tables) as one, keeping every source and the latest time. */
export function dedupe(list: readonly Fragment[]): Fragment[] {
	const out = new Map<string, Fragment>();
	for (const f of list) {
		const k = key(f);
		const seen = out.get(k);
		if (!seen) out.set(k, { ...f, sources: [...f.sources] });
		else {
			seen.sources = Array.from(new Set([...seen.sources, ...f.sources]));
			if (f.lastSeen && (!seen.lastSeen || f.lastSeen > seen.lastSeen)) seen.lastSeen = f.lastSeen;
			seen.count = (seen.count || 0) + (f.count || 0);
		}
	}
	return Array.from(out.values());
}

/** Whether `r` is the resource the page names. */
function names(r: Resource, target: DetailTarget): boolean {
	const wanted = target.name.toLowerCase();
	return r.names.some((n) => n.toLowerCase() === wanted);
}

/** One host's, node's or pod's merged resource, and any other resource reported under the same name. */
export async function resourceOf(tenantId: string, target: DetailTarget, now = new Date()): Promise<ResourceView> {
	const w: Window = { since: new Date(now.getTime() - 3_600_000), until: now };
	const { type, match } = firstMatch(target);
	const partial = new Set<FragmentTable>();
	let found = await fragments(tenantId, w, match, partial);
	if (type === "host") {
		const again = secondMatch(found);
		if (again) found = found.concat(await fragments(tenantId, w, again, partial));
	}
	const merged = mergeFragments(type, dedupe(found));
	const mine = merged.filter((r) => names(r, target));
	const [resource, ...others] = mine.length ? mine : merged;
	return {
		target,
		type,
		resource: resource || null,
		others,
		since: fragmentWindow("logs", w).since.toISOString(),
		until: w.until.toISOString(),
		...(partial.size ? { partial: Array.from(partial).sort() } : {}),
	};
}
