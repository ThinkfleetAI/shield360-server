// SHIELD: Command center — live connections as a flow: app or agent -> kind -> target, weighted by calls.
//
// One measure (calls in the live window) end to end. A target is keyed with
// its kind, so a host and a tool of the same name stay apart. An app is keyed
// with its project; when two projects have an app of the same name, its label
// names the project too.

import { buildFlow, flowMatches, type FlowGraph, type FlowRecord, type FlowSelection } from "@/lib/charts/flow";
import type { CommandLiveConnection } from "./shared";

/** Each kind keeps its color slot whatever is on screen. */
export const LIVE_KIND_TONES: Record<string, number> = { model: 1, tool: 2, database: 3, host: 4, service: 5, agent: 6 };

const appStepKey = (c: Pick<CommandLiveConnection, "projectId" | "app">) => `${c.projectId}:${c.app}`;

export function liveFlowRecords(connections: CommandLiveConnection[], kindLabels: Record<string, string>): FlowRecord[] {
	const projectsByApp = new Map<string, Set<string>>();
	for (const c of connections) projectsByApp.set(c.app, (projectsByApp.get(c.app) ?? new Set()).add(c.projectId));
	return connections.map((c) => {
		const tone = LIVE_KIND_TONES[c.kind] ?? null;
		const shared = (projectsByApp.get(c.app)?.size ?? 0) > 1;
		return {
			steps: [
				{ key: appStepKey(c), label: shared ? `${c.app} · ${c.projectName}` : c.app, detail: c.projectName },
				{ key: c.kind, label: kindLabels[c.kind] ?? c.kind, tone },
				{ key: `${c.kind}:${c.target}`, label: c.target, tone },
			],
			value: c.calls,
			flagged: c.errors,
		};
	});
}

export const liveFlow = (connections: CommandLiveConnection[], kindLabels: Record<string, string>, otherLabel: string) =>
	buildFlow(liveFlowRecords(connections, kindLabels), { maxPerColumn: 8, otherLabel });

/** The connections under a selection on the flow. */
export const filterLiveByFlow = (connections: CommandLiveConnection[], graph: FlowGraph, selection: FlowSelection | null) =>
	selection
		? connections.filter((c) => flowMatches(graph, [{ key: appStepKey(c) }, { key: c.kind }, { key: `${c.kind}:${c.target}` }], selection))
		: connections;
