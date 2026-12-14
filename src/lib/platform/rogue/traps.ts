// SHIELD: AI Defense — the seam for trap hits (LLM tripwires, fake MCP tools,
// the tarpit), which Defend (phase 1) produces. Until it registers a source,
// there are none: the rogue score's trap factor reads 0 and the view says
// traps are not reporting (never a zero it did not read).
//
// Two directions:
//   read      setTrapHitSource(source): the score asks for one agent's hits
//             in its window (bounded by the producer).
//   push      reportTrapHit(hit): the fast path. A trap is never touched by
//             anything legitimate, so a hit is confirmed at once: an agent is
//             re-scored and considered for containment, an external actor's
//             chain is confirmed, without waiting for the debounce.

export const TRAP_KINDS = ["llm_tripwire", "fake_mcp_tool", "tarpit", "decoy"] as const;
export type TrapKind = (typeof TRAP_KINDS)[number];

export type TrapHit = {
	/** The producer's id for the hit (an evidence reference). */
	id: string;
	databaseConfigId: string;
	kind: TrapKind;
	/** The trap's name (a fake tool's name, a tripwire id). */
	trap: string;
	/** Who touched it: an agent identity id, or a client address. */
	actorKind: "agent" | "client_ip";
	actor: string;
	at: Date;
};

export interface TrapHitSource {
	readonly available: boolean;
	/** One agent's hits between `since` and `until`, at most `limit`. */
	agentHits(databaseConfigId: string, agentId: string, since: Date, until: Date, limit: number): Promise<TrapHit[]>;
}

export const NO_TRAPS: TrapHitSource = Object.freeze({ available: false, agentHits: async () => [] });

let source: TrapHitSource = NO_TRAPS;

export const trapHitSource = (): TrapHitSource => source;

export function setTrapHitSource(next: TrapHitSource) {
	source = next;
}

/** For tests. */
export function resetTrapHitSource() {
	source = NO_TRAPS;
}

const ID = /^[A-Za-z0-9_.:-]{1,128}$/;

/** Whether a pushed hit is well formed (the producer is trusted code, but its fields reach storage). */
export function isTrapHit(v: unknown): v is TrapHit {
	if (!v || typeof v !== "object") return false;
	const h = v as Record<string, unknown>;
	return (
		typeof h.id === "string" &&
		ID.test(h.id) &&
		typeof h.databaseConfigId === "string" &&
		ID.test(h.databaseConfigId) &&
		(TRAP_KINDS as readonly string[]).includes(String(h.kind)) &&
		typeof h.trap === "string" &&
		h.trap.length > 0 &&
		h.trap.length <= 200 &&
		(h.actorKind === "agent" || h.actorKind === "client_ip") &&
		typeof h.actor === "string" &&
		h.actor.length > 0 &&
		h.actor.length <= 80 &&
		h.at instanceof Date &&
		!Number.isNaN(h.at.getTime())
	);
}

/**
 * The fast path for a trap hit. Never throws and never waits on the
 * containment it starts. Answers whether the hit was taken.
 */
export function reportTrapHit(hit: TrapHit): boolean {
	if (!isTrapHit(hit)) return false;
	void import("./trigger").then(({ noteTrapHit }) => noteTrapHit(hit)).catch(() => undefined);
	return true;
}
