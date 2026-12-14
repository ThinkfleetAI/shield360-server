// SHIELD: security overview charts — the daily driver of Security → Overview
// → Charts. Shapes, limits and the pure compose; reads live in read.ts.
//
// Every chart covers the last hour. Longer windows wait for a security rollup
// (none exists yet; prod ClickHouse is too small for long raw scans), so the
// overview never offers them. Every figure says what it measures, over which
// window and for which scope, and states that are not a real zero (a source
// not read, hidden from the role, or not installed) say so.

export const SOV_API = "/api/security/overview";
export const SOV_WINDOW_MS = 60 * 60_000;
/** Time buckets of the charts over time: 12 of five minutes. */
export const SOV_STEP_MS = 5 * 60_000;
export const SOV_CACHE_MS = { traffic: 30_000, live: 15_000, stale: 60_000 } as const;
export const SOV_POLL_MS = 30_000;
export const SOV_MAX_BACKOFF_MS = 300_000;
export const SOV_MAX_EXECUTION_TIME = 10;
export const SOV_LIMITS = { series: 2000, networks: 10, countries: 10, agentCalls: 2000, blocks: 500, repeatLookup: 400, top: 8, blocksShown: 50 } as const;
/** How far back a client counts as "seen before" (an automatic response acted on it). */
export const SOV_REPEAT_LOOKBACK_MS = 30 * 86_400_000;

export const SOV_LAYERS = ["edge_waf", "edge_rules", "rasp", "defend"] as const;
export type SovLayer = (typeof SOV_LAYERS)[number];

/** Edge categories that are Defend (deception and client classification), and the rest of Edge's own rules. */
const DEFEND_CATEGORIES = new Set(["decoy", "bots", "agent_keys"]);
export function layerOfEdgeCategory(category: string): SovLayer {
	if (category === "waf") return "edge_waf";
	return DEFEND_CATEGORIES.has(category) ? "defend" : "edge_rules";
}
export const layerOfRaspAttack = (attack: string): SovLayer => (attack === "deception" ? "defend" : "rasp");

/** Time-to-block buckets, in seconds (upper bounds; the last is open). */
export const TTB_BUCKETS = [10, 30, 60, 300, 900, Infinity] as const;

export type SovPart<T> = { state: "ok"; data: T } | { state: "denied" } | { state: "failed" } | { state: "not_installed" };

export type SovBucket = { at: string; blocked: Record<SovLayer, number>; allowed: Record<SovLayer, number> };
export type SovCategory = { key: string; layer: SovLayer; source: "edge" | "rasp"; blocked: number; allowed: number };
export type SovTop = { key: string; label: string; events: number; blocked: number; detail?: string; href?: string };
/** One block or challenge the time-to-block chart matched: its target, how long it took, and when. */
export type SovBlock = { target: string; seconds: number; at: string };
export type SovCallout = { id: string; tone: "attack" | "blocked" | "suspicious"; kind: "rasp_blocked" | "rasp_through" | "edge_blocked" | "edge_through" | "traps" | "agent_denied"; count: number; subject: string; attack: string; ratio: number };

export type SovSnapshot = {
	generatedAt: string;
	windowSeconds: number;
	stepSeconds: number;
	callouts: SovCallout[];
	attacks: SovPart<{ buckets: SovBucket[]; categories: SovCategory[]; byCategory: Record<string, SovBucket[]> }>;
	targets: SovPart<{ apps: SovTop[]; routes: SovTop[] }>;
	actors: SovPart<{ clients: SovTop[]; networks: SovTop[]; countries: SovTop[]; masked: boolean }>;
	/** SHIELD: drill-down — `blocks`: each matched block (its target as the viewer may see it), so a bin opens the clients in it. */
	timeToBlock: SovPart<{ buckets: { upTo: number; count: number }[]; matched: number; unmatched: number; medianSeconds: number | null; blocks?: SovBlock[] }>;
	agents: SovPart<{ buckets: { at: string; calls: number; denied: number }[]; top: SovTop[]; calls: number; denied: number }>;
	traps: SovPart<{ total: number; buckets: { at: string; count: number }[]; clients: SovTop[] }>;
	/** SHIELD: drill-down — the busiest new and repeat attackers (as the viewer may see them), so each part opens its clients. */
	attackers: SovPart<{ total: number; fresh: number; repeat: number; sample: number; freshClients?: SovTop[]; repeatClients?: SovTop[] }>;
	/** Sources that did not answer: a chart drawn without one says it is partial. */
	failed: SovSource[];
	can: { clientIps: boolean };
	cachedSeconds: number;
};

export type SovSource = "shared" | "edge_series" | "rasp_series" | "networks" | "countries" | "blocks" | "agent_calls" | "repeat";

export const emptyLayers = (): Record<SovLayer, number> => ({ edge_waf: 0, edge_rules: 0, rasp: 0, defend: 0 });

/** Twelve five-minute buckets ending at `end`, zero-filled. */
export function bucketStarts(end: number): number[] {
	const last = Math.floor(end / SOV_STEP_MS) * SOV_STEP_MS;
	const count = SOV_WINDOW_MS / SOV_STEP_MS;
	return Array.from({ length: count }, (_, i) => last - (count - 1 - i) * SOV_STEP_MS);
}

export function bucketOf(iso: string | null, starts: number[]): number | null {
	if (!iso) return null;
	const t = Math.floor(Date.parse(iso) / SOV_STEP_MS) * SOV_STEP_MS;
	return starts.includes(t) ? t : null;
}

/** The last ten minutes against the hour's average rate: "4× usual". 0 when there is no baseline. */
export function recentRatio(series: number[]): number {
	const total = series.reduce((a, b) => a + b, 0);
	if (total <= 0 || series.length < 4) return 0;
	const recent = series.slice(-2).reduce((a, b) => a + b, 0) / 2;
	const avg = total / series.length;
	return avg > 0 ? recent / avg : 0;
}

/** The time-to-block histogram, and its median. */
/** SHIELD: drill-down — the bin (index into timeToBlock's buckets) a block of `seconds` falls in. */
export function ttbBin(seconds: number): number {
	const i = TTB_BUCKETS.findIndex((upTo) => seconds <= upTo);
	return i < 0 ? TTB_BUCKETS.length - 1 : i;
}

export function timeToBlock(seconds: number[]): { buckets: { upTo: number; count: number }[]; medianSeconds: number | null } {
	const buckets = TTB_BUCKETS.map((upTo) => ({ upTo, count: 0 }));
	for (const s of seconds) {
		const b = buckets.find((x) => s <= x.upTo) ?? buckets[buckets.length - 1];
		b.count += 1;
	}
	const sorted = [...seconds].sort((a, b) => a - b);
	const median = sorted.length ? (sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2) : null;
	return { buckets: buckets.map((b) => ({ ...b, upTo: Number.isFinite(b.upTo) ? b.upTo : -1 })), medianSeconds: median };
}
