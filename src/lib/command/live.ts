import { computeAgentKey, normalizeDeploymentEnvironment } from "@/lib/platform/agents/agent-key";
import { buildLiveEdgesQuery, LIVE_WINDOWS, liveTargetKind, type LiveTargetKind, type TrafficSource } from "@/lib/platform/traffic/organisation";
import { COMMAND_LIMITS, eachProject, may, projectStatus, type CommandProject } from "@/lib/command/projects";
import { readConfig, ReadLimiter, type ReadContext } from "@/lib/command/clickhouse";
import { COMMAND_LIVE_WINDOW, type CommandActivitySection, type CommandLive, type CommandLiveConnection } from "@/lib/command/shared";

// SHIELD: Command — live connections across the organization: what every
// SDK-instrumented agent of every project the caller may read is talking to
// right now, the same edges Live traffic draws (buildLiveEdgesQuery), summed
// into the busiest connections.
//
// One query per environment, read straight from the listed config on its
// reader login (lib/command/clickhouse.ts), only where the caller's role in
// that project allows Live traffic (observability.read). Spans an enrolled
// computer sent (a coding agent on a laptop) are left out in the query, so
// they never crowd agents out of the row limit: they name machines and people,
// which Live traffic shows only to those who may view computers. When an
// environment has more connections than are read, `totalsCapped` says the
// totals are a floor. Names and counts only.

export const LIVE_SUMMARY_LIMITS = {
	/** Connections returned; the totals count them all. */
	connections: 25,
	/** Edge rows read per environment (one more is asked for, to tell the cap was reached). */
	edgesPerSource: 800,
} as const;

/** Who may see live connections in a project: Live traffic's permission. */
export const LIVE_ACCESS = "observability.read";

const LIVE_SECTIONS: CommandActivitySection[] = ["live"];

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => {
	const n = Number(v);
	return Number.isFinite(n) ? n : 0;
};

async function readProject(project: CommandProject, context: ReadContext): Promise<{ source: TrafficSource; rows: Row[] }[]> {
	if (!may(project, LIVE_ACCESS)) return [];
	const query = buildLiveEdgesQuery(LIVE_WINDOWS[COMMAND_LIVE_WINDOW], { agentsOnly: true, limit: LIVE_SUMMARY_LIMITS.edgesPerSource + 1 });
	// One environment failing fails the project, so its numbers are never half there.
	return Promise.all(project.sources.map(async (source) => ({ source, rows: await readConfig(source, query, context) })));
}

/** Sums the edge rows of every project into connections, busiest first. */
export function mergeLive(outcomes: { project: CommandProject; reads: { source: TrafficSource; rows: Row[] }[] | null }[]) {
	const connections = new Map<string, CommandLiveConnection>();
	const agents = new Set<string>();
	const targets = new Set<string>();
	let calls = 0;
	let errors = 0;
	let totalsCapped = false;
	for (const { project, reads } of outcomes) {
		for (const { source, rows } of reads || []) {
			if (rows.length > LIVE_SUMMARY_LIMITS.edgesPerSource) totalsCapped = true;
			for (const row of rows.slice(0, LIVE_SUMMARY_LIMITS.edgesPerSource)) {
				// A computer's spans (coding agents on enrolled machines) are not shown here.
				if (str(row.collector_id)) continue;
				const service = str(row.service);
				const target = str(row.target);
				if (!service || !target) continue;
				const environment = normalizeDeploymentEnvironment(str(row.environment));
				const kind = liveTargetKind(str(row.kind) as LiveTargetKind, target);
				const agentKey = computeAgentKey(str(row.cluster) || "default", environment, service);
				const id = JSON.stringify([source.id, agentKey, kind, target]);
				const rowCalls = num(row.calls);
				const rowErrors = num(row.errors);
				const lastMs = num(row.last_ms);
				calls += rowCalls;
				errors += rowErrors;
				agents.add(JSON.stringify([source.id, agentKey]));
				targets.add(JSON.stringify([kind, target]));
				const known = connections.get(id);
				if (known) {
					known.calls += rowCalls;
					known.errors += rowErrors;
					if (lastMs && new Date(lastMs).toISOString() > known.lastSeenAt) known.lastSeenAt = new Date(lastMs).toISOString();
					continue;
				}
				connections.set(id, {
					id,
					projectId: project.projectId,
					projectName: project.projectName,
					app: service,
					databaseConfigId: source.id,
					environment: source.environment,
					agentKey,
					kind,
					target,
					calls: rowCalls,
					errors: rowErrors,
					lastSeenAt: lastMs ? new Date(lastMs).toISOString() : "",
				});
			}
		}
	}
	const all = Array.from(connections.values()).sort(
		(a, b) => b.calls - a.calls || b.errors - a.errors || a.projectName.localeCompare(b.projectName) || a.app.localeCompare(b.app) || a.target.localeCompare(b.target)
	);
	return {
		totals: { agents: agents.size, targets: targets.size, connections: all.length, calls, errors },
		connections: all.slice(0, LIVE_SUMMARY_LIMITS.connections),
		connectionsTruncated: totalsCapped || all.length > LIVE_SUMMARY_LIMITS.connections,
		totalsCapped,
	};
}

export async function getCommandLive(params: {
	projects: CommandProject[];
	now?: Date;
	limits?: { parallel: number; projectTimeoutMs: number };
	limiter?: ReadLimiter;
}): Promise<CommandLive> {
	const now = params.now ?? new Date();
	const limiter = params.limiter ?? new ReadLimiter();
	const outcomes = await eachProject(params.projects, (project, signal) => readProject(project, { signal, limiter }), params.limits ?? COMMAND_LIMITS);
	const merged = mergeLive(outcomes.map((o) => ({ project: o.project, reads: o.ok ? o.value : null })));
	return {
		window: COMMAND_LIVE_WINDOW,
		generatedAt: now.toISOString(),
		...merged,
		visible: params.projects.some((p) => may(p, LIVE_ACCESS)),
		projects: outcomes.map((o) => projectStatus(o, may(o.project, LIVE_ACCESS) ? [] : LIVE_SECTIONS)),
	};
}
