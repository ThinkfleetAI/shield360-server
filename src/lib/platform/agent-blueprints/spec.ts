import getMessage from "@/constants/messages";
import { hostListed, matchesPattern, modelListed } from "@/lib/platform/agent-authorization/decide";

// SHIELD: agent Blueprints — the approved design of one agent: the models,
// tools, data and destinations it is meant to use, and what it is meant to
// spend in a month. Pure: what a Blueprint covers and how the agent as it
// stands, or as it behaved, drifts from it. Storage, alerts and routes live
// next door (store.ts, alerts.ts).

export const BLUEPRINT_DIMENSIONS = ["model", "tool", "data", "destination"] as const;
export type BlueprintDimension = (typeof BLUEPRINT_DIMENSIONS)[number];

export type BlueprintSpec = {
	/** Model names or patterns ("gpt-4o-mini", "claude-*", "openai/*"). */
	models: string[];
	/** "<service slug>.<tool>" or "<slug>.*" for every tool of a service. */
	tools: string[];
	/** Tables the agent reads through the data gateway. */
	data: string[];
	/** Hosts it reaches ("api.example.com", "*.example.com"). */
	destinations: string[];
	monthlySpendUsd: number | null;
};

export const BLUEPRINT_LIMITS = { entries: 200, entry: 300, note: 1000, spend: 10_000_000 } as const;

const FIELD: Record<BlueprintDimension, keyof Omit<BlueprintSpec, "monthlySpendUsd">> = { model: "models", tool: "tools", data: "data", destination: "destinations" };
const ENTRY = /^[A-Za-z0-9._:/@*$-]{1,300}$/;

export class BlueprintError extends Error {
	constructor(
		message: string,
		readonly status = 400
	) {
		super(message);
		this.name = "BlueprintError";
	}
}

export const emptySpec = (): BlueprintSpec => ({ models: [], tools: [], data: [], destinations: [], monthlySpendUsd: null });

function entries(v: unknown, lower: boolean): string[] | null {
	if (v === undefined || v === null) return [];
	if (!Array.isArray(v) || v.length > BLUEPRINT_LIMITS.entries) return null;
	const out: string[] = [];
	for (const item of v) {
		if (typeof item !== "string") return null;
		const s = lower ? item.trim().toLowerCase() : item.trim();
		if (!ENTRY.test(s)) return null;
		if (!out.includes(s)) out.push(s);
	}
	return out.sort();
}

/** A spec from stored or posted JSON; throws a BlueprintError when malformed. */
export function parseSpec(v: unknown): BlueprintSpec {
	const m = getMessage();
	if (!v || typeof v !== "object" || Array.isArray(v)) throw new BlueprintError(m.AGENT_BLUEPRINT_INVALID);
	const b = v as Record<string, unknown>;
	const models = entries(b.models, true);
	const tools = entries(b.tools, false);
	const data = entries(b.data, false);
	const destinations = entries(b.destinations, true);
	if (!models || !tools || !data || !destinations) throw new BlueprintError(m.AGENT_BLUEPRINT_INVALID);
	let monthlySpendUsd: number | null = null;
	if (b.monthlySpendUsd !== undefined && b.monthlySpendUsd !== null) {
		if (typeof b.monthlySpendUsd !== "number" || !Number.isFinite(b.monthlySpendUsd) || b.monthlySpendUsd < 0 || b.monthlySpendUsd > BLUEPRINT_LIMITS.spend) throw new BlueprintError(m.AGENT_BLUEPRINT_INVALID);
		monthlySpendUsd = Math.round(b.monthlySpendUsd * 100) / 100;
	}
	return { models, tools, data, destinations, monthlySpendUsd };
}

/** Stored JSON back to a spec; anything unreadable is an empty one. */
export function readSpec(v: unknown): BlueprintSpec {
	try {
		return parseSpec(v);
	} catch {
		return emptySpec();
	}
}

const isPattern = (s: string) => s.includes("*");

/** Whether the Blueprint covers one target the agent used or was given. */
export function covers(spec: BlueprintSpec, dimension: BlueprintDimension, target: string): boolean {
	const t = target.trim();
	if (!t) return true;
	const list = spec[FIELD[dimension]];
	if (list.some((e) => e.toLowerCase() === t.toLowerCase())) return true;
	// A pattern the agent holds is covered only by the same pattern (above).
	if (isPattern(t) && dimension !== "tool") return false;
	switch (dimension) {
		case "model":
			return modelListed(list, t);
		case "destination":
			return hostListed(list, t);
		case "tool": {
			const dot = t.indexOf(".");
			const slug = dot > 0 ? t.slice(0, dot) : "";
			// "<slug>.*" covers every tool of the service, including a held "<slug>.*".
			return !!slug && list.includes(`${slug}.*`);
		}
		case "data":
			return list.some((e) => isPattern(e) && matchesPattern(e, t));
	}
}

/** What the agent holds now, in Blueprint terms. */
export type CurrentAccess = { models: string[]; tools: string[]; data: string[]; destinations: string[]; monthlySpendUsd: number | null; monthUsd: number };

/** Decisions of the window, grouped: what was used (allowed) or only attempted. */
export type ObservedTarget = { dimension: string; target: string; outcome: string; count: number; lastAt: string };

export type DriftItem = {
	/** permission: the agent holds it; used: it did it; attempted: it tried and was refused; spend: over the monthly amount. */
	kind: "permission" | "used" | "attempted" | "spend";
	dimension: BlueprintDimension | "spend";
	target: string;
	count?: number;
	lastAt?: string;
};

/** How the agent drifts from its Blueprint: permissions it holds, things it did or tried, and spend. */
export function driftOf(spec: BlueprintSpec, current: CurrentAccess | null, observed: ObservedTarget[]): DriftItem[] {
	const out: DriftItem[] = [];
	const seen = new Set<string>();
	const push = (item: DriftItem) => {
		const key = `${item.kind}\u0000${item.dimension}\u0000${item.target.toLowerCase()}`;
		if (seen.has(key)) return;
		seen.add(key);
		out.push(item);
	};
	if (current) {
		for (const dimension of BLUEPRINT_DIMENSIONS) {
			for (const target of current[FIELD[dimension]]) if (!covers(spec, dimension, target)) push({ kind: "permission", dimension, target });
		}
		if (spec.monthlySpendUsd !== null && current.monthlySpendUsd !== null && current.monthlySpendUsd > spec.monthlySpendUsd) {
			push({ kind: "permission", dimension: "spend", target: String(current.monthlySpendUsd) });
		}
		if (spec.monthlySpendUsd !== null && current.monthUsd > spec.monthlySpendUsd) {
			push({ kind: "spend", dimension: "spend", target: current.monthUsd.toFixed(2) });
		}
	}
	const byTarget = new Map<string, { used?: ObservedTarget; attempted?: ObservedTarget }>();
	for (const o of observed) {
		if (!(BLUEPRINT_DIMENSIONS as readonly string[]).includes(o.dimension) || covers(spec, o.dimension as BlueprintDimension, o.target)) continue;
		const key = `${o.dimension}\u0000${o.target}`;
		const entry = byTarget.get(key) ?? {};
		const slot = o.outcome === "allow" ? "used" : "attempted";
		const prev = entry[slot];
		entry[slot] = prev ? { ...prev, count: prev.count + o.count, lastAt: prev.lastAt > o.lastAt ? prev.lastAt : o.lastAt } : o;
		byTarget.set(key, entry);
	}
	for (const { used, attempted } of byTarget.values()) {
		// Used outweighs attempted: one line per target.
		const o = used ?? attempted!;
		push({ kind: used ? "used" : "attempted", dimension: o.dimension as BlueprintDimension, target: o.target, count: o.count, lastAt: o.lastAt });
	}
	return out;
}

/** The spec with drift items taken in (approve into the Blueprint). */
export function withDrift(spec: BlueprintSpec, items: DriftItem[], current: CurrentAccess | null): BlueprintSpec {
	const next: BlueprintSpec = { models: [...spec.models], tools: [...spec.tools], data: [...spec.data], destinations: [...spec.destinations], monthlySpendUsd: spec.monthlySpendUsd };
	for (const item of items) {
		if (item.dimension === "spend") {
			const wanted = Math.max(current?.monthlySpendUsd ?? 0, Math.ceil(current?.monthUsd ?? 0));
			next.monthlySpendUsd = Math.max(next.monthlySpendUsd ?? 0, wanted);
			continue;
		}
		const field = FIELD[item.dimension];
		const value = item.dimension === "model" || item.dimension === "destination" ? item.target.toLowerCase() : item.target;
		if (!next[field].includes(value)) next[field].push(value);
	}
	return parseSpec(next);
}

/** A first draft: what the agent holds now, plus what it used in the window. */
export function draftSpec(current: CurrentAccess | null, observed: ObservedTarget[]): BlueprintSpec {
	const spec = emptySpec();
	if (current) {
		spec.models = [...current.models];
		spec.tools = [...current.tools];
		spec.data = [...current.data];
		spec.destinations = [...current.destinations];
		spec.monthlySpendUsd = current.monthlySpendUsd ?? (current.monthUsd > 0 ? Math.ceil(current.monthUsd * 1.5) : null);
	}
	const used = observed.filter((o) => o.outcome === "allow");
	return withDrift(spec, driftOf(spec, null, used), current);
}

/** A stable signature of drift items, for raising an alert once per change. */
export function driftSignature(items: DriftItem[]): string {
	return items
		.filter((i) => i.kind !== "attempted")
		.map((i) => `${i.kind}:${i.dimension}:${i.kind === "spend" ? "" : i.target.toLowerCase()}`)
		.sort()
		.join("|");
}
