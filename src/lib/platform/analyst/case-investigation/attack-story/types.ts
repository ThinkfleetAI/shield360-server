// SHIELD: AI attack story — the shapes the case's Attack story screen reads.
// Safe to import from the browser.
//
// A story is the path an attack on a security case took, step by step:
// entry, reconnaissance, exploitation attempts, what was reached, data
// touched, agents and tools involved, and the outcome. Every step points at
// the records it rests on (an Edge request, an app span, a RASP or AI
// security event, a response-rule action, a detection); a step with none is
// never kept. Addresses are masked to their network (/24, /48) in what is
// stored; the client's own address is kept sealed apart, for "Block this".

export const STORY_STAGES = ["entry", "recon", "exploit", "reached", "data", "agents", "outcome"] as const;
export type StoryStage = (typeof STORY_STAGES)[number];
export const isStoryStage = (v: unknown): v is StoryStage => typeof v === "string" && (STORY_STAGES as readonly string[]).includes(v);

// SHIELD: investigation — "host": a host agent detection (the OS layer).
export const STORY_RECORD_KINDS = ["request", "span", "rasp", "ai_security", "response_action", "detection", "host"] as const;
export type StoryRecordKind = (typeof STORY_RECORD_KINDS)[number];

export const STORY_CONFIDENCES = ["high", "medium", "low"] as const;
export type StoryConfidence = (typeof STORY_CONFIDENCES)[number];
export const isStoryConfidence = (v: unknown): v is StoryConfidence => typeof v === "string" && (STORY_CONFIDENCES as readonly string[]).includes(v);

export const STORY_WINDOW_HOURS = { min: 1, max: 12, fallback: 2 } as const;

export const STORY_LIMITS = {
	steps: 20,
	evidencePerStep: 12,
	title: 120,
	narrative: 600,
	summary: 800,
	/** Records the model is shown. */
	promptRecords: 80,
} as const;

/** What a step's records cost: what the attacker's traffic consumed. Always an estimate. */
export type StoryCost = {
	/** AI spend on the cost ledger (gen_ai.usage.cost, Edge AI usage events). */
	aiUsd: number;
	aiTokens: number;
	/** The app's compute cost for the server time these requests used; null when no compute cost was available. */
	computeUsd: number | null;
	serverMs: number;
};

export type StoryEvidence = {
	/** The record's id: `request:<trace>:<span>`, `span:<trace>:<span>`, `rasp:<event>`, `ai_security:<event>`, `response_action:<id>`, `detection:<id>`, `host:<detection>`. */
	ref: string;
	kind: StoryRecordKind;
	at: string;
	/** What it is, in metadata only: method, route, status, rule names. Never a value or a body. */
	label: string;
};

export type MitreRef = { id: string; name: string };

export type StoryStep = {
	id: string;
	stage: StoryStage;
	title: string;
	narrative: string;
	/** The earliest of its evidence. */
	at: string;
	evidence: StoryEvidence[];
	tactic: MitreRef;
	technique: MitreRef;
	confidence: StoryConfidence;
	cost: StoryCost;
};

export type PathNodeKind = "client" | "edge" | "service" | "data" | "agent" | "tool" | "host";
export type PathNode = { id: string; kind: PathNodeKind; label: string };
export type PathEdge = { from: string; to: string; count: number };

export type StoryClient = {
	/** The client's network (/24, /48), or "client" when Edge reported neither. */
	network: string;
	kind: string;
	country: string;
	/** Edge reported the full address (not only the network). */
	byAddress: boolean;
	/** The client is who the case is about: never shown in full here; the audited reveal is the way to it. */
	isSubject: boolean;
};

export type AttackStory = {
	version: 1;
	builtAt: string;
	window: { start: string; end: string };
	client: StoryClient | null;
	summary: string;
	/** "ai" when the investigator narrated it; "records" when it was built from the records alone. */
	narratedBy: "ai" | "records";
	steps: StoryStep[];
	path: { nodes: PathNode[]; edges: PathEdge[] };
	totals: StoryCost;
	/** Steps the model proposed that pointed at no real record, and were dropped. */
	dropped: number;
	/** A read hit its row limit: there may be more than is shown. */
	truncated: boolean;
};

export type AttackStoryStatus = "pending" | "running" | "done" | "skipped" | "failed";

export type AttackStoryView = {
	status: AttackStoryStatus | "none";
	reason: string | null;
	trigger: "auto" | "manual" | null;
	windowHours: number;
	queuedAt: string | null;
	finishedAt: string | null;
	story: AttackStory | null;
	/** The client's full address, only for those who may change the firewall, and never when the client is who the case is about. */
	clientAddress: string | null;
	/** May block or challenge from a step (cases.manage and collector.manage). */
	canAct: boolean;
	/** May build or rebuild the story (cases.manage). */
	canBuild: boolean;
};

export const STORY_ACTIONS = ["block", "challenge"] as const;
export type StoryAction = (typeof STORY_ACTIONS)[number];

/** A step id as stored: `s1` … `s20`. */
export const STORY_STEP_ID = /^s\d{1,2}$/;
/** An evidence ref as stored. */
export const STORY_REF = /^(request|span|rasp|ai_security|response_action|detection|host):[A-Za-z0-9_:-]{1,140}$/;
export const isStoryRef = (v: unknown): v is string => typeof v === "string" && STORY_REF.test(v);

export const kindOfRef = (ref: string): StoryRecordKind | null => {
	const kind = ref.split(":")[0];
	return (STORY_RECORD_KINDS as readonly string[]).includes(kind) ? (kind as StoryRecordKind) : null;
};

export const ZERO_COST: StoryCost = { aiUsd: 0, aiTokens: 0, computeUsd: null, serverMs: 0 };
