import type { ClientType } from "@/lib/platform/ai-defense/shared";

// SHIELD: AI Defense command center — the seams for parts other work produces.
//
// Three producers are being built beside this command center. Until each one
// lands, its provider here is the "not yet available" one, and the screen says
// so (never a zero it did not read):
//
//   clientTypes   Defend (phase 1): its `client_type` rules-engine source
//                 classifies every external client as human / verified agent
//                 / unverified automation / suspected AI agent. Until then
//                 the split is derived from what exists today (Edge client
//                 kinds and crawler checks, inbound agent decisions).
//   traps         Defend (phase 1): hits on LLM tripwires, fake MCP tools and
//                 the tarpit. Until then only the existing decoys (Edge
//                 deception.* events, RASP decoy paths) are counted.
//   rogue         Rogue score and containment (phase 3): a score per agent
//                 and how many agents automatic containment holds. Until then
//                 the roster's rogue column is empty and "contained" counts
//                 kill switches only.
//
// A producer registers its implementation once, from its own module, with
// the matching register function (or by replacing the default below). Each
// call is bounded by the producer: rollups, recent windows, Postgres. A
// provider that throws leaves its part "failed"; the rest still answers.

export type ProviderScope = { databaseConfigId: string; projectId: string; organisationId: string };
export type ProviderWindow = { start: Date; end: Date };

export type ClientTypeReading = Record<ClientType, number> & { unclassified: number };

export interface ClientTypeProvider {
	readonly available: boolean;
	/** Events per client type over the window, for this environment only. */
	read(scope: ProviderScope, window: ProviderWindow): Promise<ClientTypeReading>;
}

export type TrapReading = { llmTripwires: number; fakeMcpTools: number; tarpit: number };

export interface TrapProvider {
	readonly available: boolean;
	read(scope: ProviderScope, window: ProviderWindow): Promise<TrapReading>;
}

// SHIELD: dynamic honeypots — Edge's crumb and decoy hits (lib/platform/edge/honeypots-provider.ts).
export type HoneypotReading = { hits: number; actors: number; linkedActors: number; blocked: number; tripwires: number; leaks?: { from: string; usedBy: string }[]; tests?: number };

export interface HoneypotProvider {
	readonly available: boolean;
	read(scope: ProviderScope, window: ProviderWindow): Promise<HoneypotReading>;
}

export type RogueScore = { score: number; level: string };

export interface RogueProvider {
	readonly available: boolean;
	/** Scores for these agents (ids in this environment); an agent with none is left out. */
	scores(scope: ProviderScope, agentIds: string[]): Promise<Map<string, RogueScore>>;
	/** Agents automatic containment holds now (beyond kill switches), or null when it does not say. */
	contained(scope: ProviderScope): Promise<number | null>;
}

// SHIELD: host agent — what host agents caught on the machines of the
// environment ("caught on host"): detections by kind, critical ones, and how
// many the hosts or Shield360 acted on.
export type HostReading = { hosts: number; detections: number; critical: number; acted: number; byKind: { kind: string; count: number }[] };

export interface HostProvider {
	readonly available: boolean;
	read(scope: ProviderScope, window: ProviderWindow): Promise<HostReading>;
}

const notYet = (): never => {
	throw new Error("This provider is not available yet.");
};

export const UNAVAILABLE_CLIENT_TYPES: ClientTypeProvider = Object.freeze({ available: false, read: async () => notYet() });
export const UNAVAILABLE_TRAPS: TrapProvider = Object.freeze({ available: false, read: async () => notYet() });
export const UNAVAILABLE_ROGUE: RogueProvider = Object.freeze({ available: false, scores: async () => notYet(), contained: async () => notYet() });
export const UNAVAILABLE_HONEYPOTS: HoneypotProvider = Object.freeze({ available: false, read: async () => notYet() });

export const UNAVAILABLE_HOSTS: HostProvider = Object.freeze({ available: false, read: async () => notYet() });

type Providers = { clientTypes: ClientTypeProvider; traps: TrapProvider; rogue: RogueProvider; honeypots: HoneypotProvider; hosts: HostProvider };

const providers: Providers = { clientTypes: UNAVAILABLE_CLIENT_TYPES, traps: UNAVAILABLE_TRAPS, rogue: UNAVAILABLE_ROGUE, honeypots: UNAVAILABLE_HONEYPOTS, hosts: UNAVAILABLE_HOSTS };

export const aiDefenseProviders = (): Readonly<Providers> => providers;

export function registerClientTypeProvider(provider: ClientTypeProvider) {
	providers.clientTypes = provider;
}
export function registerTrapProvider(provider: TrapProvider) {
	providers.traps = provider;
}
export function registerRogueProvider(provider: RogueProvider) {
	providers.rogue = provider;
}
/** SHIELD: dynamic honeypots — Edge's trap hits, beside Defend's traps. */
export function registerHoneypotProvider(provider: HoneypotProvider) {
	providers.honeypots = provider;
}

export function registerHostProvider(provider: HostProvider) {
	providers.hosts = provider;
}

/** For tests. */
export function resetAiDefenseProviders() {
	providers.clientTypes = UNAVAILABLE_CLIENT_TYPES;
	providers.traps = UNAVAILABLE_TRAPS;
	providers.rogue = UNAVAILABLE_ROGUE;
	providers.honeypots = UNAVAILABLE_HONEYPOTS;
	providers.hosts = UNAVAILABLE_HOSTS;
}
