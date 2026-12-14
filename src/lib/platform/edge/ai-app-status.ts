import type { EdgeAIAppSettings } from "@/lib/platform/edge/ai-app-settings";
import { isOldEdgeInstance } from "@/lib/platform/edge/instance-groups";
import type { EdgeAiAppMode, EdgeInstanceRow } from "@/lib/platform/edge/store";

// SHIELD: AI app prompt checks — where they are on, route by route, wherever
// they were set. Production routes are often set in Edge's own file, which the
// console's settings do not show; Edge 1.0.11+ reports the mode in force on
// each route in its heartbeat, and this puts that next to the console's own
// choice. Pure: the WAF tab renders it.

export type AiAppCheckRow = {
	route: string;
	/** What the newest reporting instance has in force; null when no instance says (older Edge). */
	mode: EdgeAiAppMode | null;
	/** Where it was set: the console's override, else Edge's own file. */
	setIn: "console" | "edge_file" | "unknown";
	/** Instances reporting the route, and those that disagree with the newest. */
	instances: number;
	mismatch: boolean;
};

const consoleSet = (a: EdgeAIAppSettings | null | undefined) => Boolean(a && (a.enabled !== null || a.mode !== null));

/** The first Edge that reports each route's checks in its heartbeat. */
const REPORTS_AI_APP = [1, 0, 11] as const;

/**
 * SHIELD: Edge WAF sub-tabs — true only when the instance says it runs a
 * version before 1.0.11. A version it does not state, or one that does not
 * parse, is not called older: guessing put the upgrade note on every page.
 */
export function edgeOlderThanAiAppReport(version: string): boolean {
	const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(version.trim());
	if (!match) return false;
	const parts = match.slice(1, 4).map(Number);
	for (let i = 0; i < 3; i++) if (parts[i] !== REPORTS_AI_APP[i]) return parts[i] < REPORTS_AI_APP[i];
	return false;
}

/**
 * Every route with prompt checks on, or set in the console, sorted by name.
 * `olderEdge` says a running instance reports a version older than 1.0.11,
 * which does not report its checks, so a route set only in its file cannot be
 * shown. Old instances (silent over an hour, or revoked) do not count.
 */
export function aiAppChecks(instances: EdgeInstanceRow[], consoleRoutes: Record<string, { aiApp: EdgeAIAppSettings | null } | undefined>): { rows: AiAppCheckRow[]; olderEdge: boolean } {
	const live = instances.filter((i) => !i.revokedAt).sort((a, b) => String(b.lastSeenAt ?? "").localeCompare(String(a.lastSeenAt ?? "")));
	const olderEdge = live.some((i) => !isOldEdgeInstance(i) && edgeOlderThanAiAppReport(i.version ?? ""));
	const reported = new Map<string, EdgeAiAppMode[]>();
	for (const i of live) for (const r of i.routes) if (r.aiApp) reported.set(r.name, [...(reported.get(r.name) ?? []), r.aiApp]);

	const names = new Set<string>([...reported.keys(), ...Object.keys(consoleRoutes).filter((n) => consoleSet(consoleRoutes[n]?.aiApp))]);
	const rows: AiAppCheckRow[] = [];
	for (const route of names) {
		const modes = reported.get(route) ?? [];
		const a = consoleRoutes[route]?.aiApp;
		const mode = modes[0] ?? null;
		const viaConsole = consoleSet(a);
		// Off everywhere and not chosen in the console: nothing to show.
		if (!viaConsole && modes.every((m) => m === "off")) continue;
		rows.push({ route, mode, setIn: viaConsole ? "console" : modes.length ? "edge_file" : "unknown", instances: modes.length, mismatch: modes.some((m) => m !== mode) });
	}
	return { rows: rows.sort((x, y) => x.route.localeCompare(y.route)), olderEdge };
}
