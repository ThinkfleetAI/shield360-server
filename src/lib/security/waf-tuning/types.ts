import type { SecurityRule } from "@/lib/security/rules/model";

// SHIELD: AI Defense — WAF tuning and replay: what the Rules page and the AI
// Defense command center show. Client-safe.
//
// A proposal is never applied by Shield360. It opens as a draft in the rule
// editor; a person who may manage policies reviews and saves it through the
// rules route, which authorizes, checks guardrails and records the change.

export const PROPOSAL_KINDS = ["exclusion", "virtual_patch", "attack_block"] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

export type ProposalSeverity = "critical" | "warning" | "info";

/** What a rule would have done over the last 24 hours, in counts a sentence can carry. */
export type ReplayView = {
	/** "edge": request spans (clients told apart); "rasp": runtime events (no client address, so every match is an attack attempt). */
	layer: "edge" | "rasp";
	windowHours: number;
	matched: number;
	/** Requests from clients that do not look like real users. */
	attacks: number;
	/** Distinct clients that look like real users (succeed often, steady, signed in, or our own people). */
	realUsers: number;
	realUserRequests: number;
	/** A few of those clients, masked to their network, for "see them". */
	realUserSamples: { client: string; requests: number; country: string }[];
	/** One sentence: "would have blocked 412 attacks and 3 likely real users". */
	sentence: string;
};

export type Proposal = {
	id: string;
	kind: ProposalKind;
	severity: ProposalSeverity;
	/** What happened, where, how bad and why it matters, in one plain sentence. */
	headline: string;
	/** Why the analyst proposes this, in a sentence or two. */
	reason: string;
	/** The evidence counts behind it. */
	evidence: { label: string; value: number }[];
	/** The draft rule, as the editor opens it: nothing is saved until a person saves. */
	rule: SecurityRule;
	replay: ReplayView | null;
	/** The Rules page with this draft open (draftRule=). */
	draftHref: string;
	/** Where the evidence is (Edge traffic, RASP attacks). */
	evidenceHref: string;
};

export type ProposalsView = {
	generatedAt: string;
	windowHours: number;
	proposals: Proposal[];
	/** Parts that could not be read, so the page can say what is missing and why. */
	unavailable: ("edge" | "rasp" | "components")[];
	/** One sentence for the AI Defense command center. */
	headline: string;
};
