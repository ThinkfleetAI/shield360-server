// SHIELD: inbound agents — the receiver side of agent passports.
//
// A business that receives calls from other organisations' AI agents checks
// the agent passport each call carries (the `Shield360-Agent` header) with
// the SDK verifier (`shield360/agents`, `shield360.agents`). The verifier
// follows this environment's policy and reports each check to the inbound
// decision log. Types and limits shared by the routes, the library and the
// console; nothing here reads a database.

export const INBOUND_MODES = ["observe", "enforce"] as const;
export type InboundMode = (typeof INBOUND_MODES)[number];

export const INBOUND_STATUSES = ["verified", "absent", "invalid"] as const;
export type InboundStatus = (typeof INBOUND_STATUSES)[number];

export const INBOUND_DECISIONS = ["allow", "deny"] as const;
export type InboundDecisionValue = (typeof INBOUND_DECISIONS)[number];

/**
 * How strongly a passport ties the agent to a person, weakest first:
 * unverified (named by the agent, not a member of its organisation), named (a
 * member of the agent's organisation, named by it), delegated (the person,
 * signed in, gave this agent a mandate).
 */
export const ASSURANCE_LEVELS = ["unverified", "named", "delegated"] as const;
export type Assurance = (typeof ASSURANCE_LEVELS)[number];
/** The least assurance a receiver accepts; "none" asks for nothing. */
export const MIN_ASSURANCE_LEVELS = ["none", ...ASSURANCE_LEVELS] as const;
export type MinAssurance = (typeof MIN_ASSURANCE_LEVELS)[number];

/** What identified a caller: its Shield360 passport, or a Web Bot Auth signature (RFC 9421). */
export const INBOUND_VIA = ["passport", "web-bot-auth"] as const;
export type InboundVia = (typeof INBOUND_VIA)[number];

export const AGENT_STATUSES = ["enrolled", "not_enrolled"] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

/** The receiver policy, exactly as the SDK verifiers read it. */
export type InboundPolicy = {
	mode: InboundMode;
	requireAgent: boolean;
	operators: string[];
	requireOnBehalfOf: boolean;
	online: boolean;
	minAssurance: MinAssurance;
};

export const DEFAULT_INBOUND_POLICY: Readonly<InboundPolicy> = Object.freeze({
	mode: "observe",
	requireAgent: false,
	operators: [],
	requireOnBehalfOf: false,
	online: false,
	minAssurance: "none",
});

export const INBOUND_LIMITS = {
	/** Results in one report. */
	batch: 100,
	/** Bytes in one report. */
	bodyBytes: 256 * 1024,
	/** Entries in the policy's operators list. */
	operators: 100,
	/** Scopes on one result (the passport's own limit). */
	scopes: 32,
	id: 128,
	name: 200,
	purpose: 500,
	domain: 253,
	issuer: 200,
	route: 300,
	receiver: 253,
	reason: 64,
	/** How far ahead of the server's clock a check may say it happened. */
	futureSkewMs: 5 * 60_000,
	/** How old a reported check may be. */
	maxAgeDays: 7,
	/** Records one export carries, newest first. */
	exportRecords: 10_000,
	pageSize: 25,
	pageSizeMax: 100,
	/** The window the summary and operators seen cover. */
	summaryDays: 30,
	/** Inbound decisions older than this are deleted by the daily job (as the agent authorization decision log). */
	retentionDays: 400,
} as const;

/** One row of the inbound decision log, as the console reads it. */
export type InboundDecisionRow = {
	id: string;
	checkedAt: string;
	status: InboundStatus;
	decision: InboundDecisionValue;
	blocked: boolean;
	reason: string;
	agentId: string;
	agentName: string;
	operatorId: string;
	operatorName: string;
	operatorDomain: string;
	onBehalfOfId: string;
	onBehalfOfDomain: string;
	/** "" when the passport named no person. */
	assurance: Assurance | "";
	mandateId: string;
	mandateExpiresAt: string | null;
	/** What the issuer said about the agent: "" when it said nothing. */
	agentStatus: AgentStatus | "";
	agentEnvironment: string;
	agentRisk: string;
	agentOwnerDomain: string;
	agentReviewedAt: string | null;
	agentEnrolledAt: string | null;
	scopes: string[];
	issuer: string;
	passportId: string;
	/** "" for a call that carried neither, or a verifier older than Web Bot Auth. */
	via: InboundVia | "";
	signatureAgent: string;
	signatureKeyId: string;
	expiresAt: string | null;
	route: string;
	method: string;
	receiver: string;
};

export type OperatorSeen = {
	id: string;
	name: string;
	domain: string;
	checks: number;
	denied: number;
	/** Checks by the assurance of the person behind the agent (checks naming no person are not counted here). */
	assurance: Record<Assurance, number>;
	lastSeenAt: string;
};

export type InboundSummary = {
	total: number;
	verified: number;
	absent: number;
	invalid: number;
	denied: number;
	blocked: number;
};
