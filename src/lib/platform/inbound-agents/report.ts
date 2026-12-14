import prisma from "@/lib/prisma";
import { AGENT_STATUSES, ASSURANCE_LEVELS, INBOUND_DECISIONS, INBOUND_LIMITS, INBOUND_STATUSES, INBOUND_VIA, type AgentStatus, type Assurance, type InboundDecisionValue, type InboundStatus, type InboundVia } from "./types";

// SHIELD: inbound agents — what an SDK verifier reports.
//
// POST /api/inbound-agents/decisions carries up to INBOUND_LIMITS.batch check
// results, each the SDK's "result of a check" plus when it happened and the
// route it was for. Every field is checked and capped; a batch with one bad
// result is refused whole, so a verifier never half-delivers. Only the
// fields below are kept: anything else a result carries (a passport, a
// header, a body) is never read, and a route loses its query string.

export type InboundReport = {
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
	assurance: Assurance | "";
	mandateId: string;
	mandateExpiresAt: Date | null;
	agentStatus: AgentStatus | "";
	agentEnvironment: string;
	agentRisk: string;
	agentOwnerDomain: string;
	agentReviewedAt: Date | null;
	agentEnrolledAt: Date | null;
	scopes: string[];
	issuer: string;
	passportId: string;
	via: InboundVia | "";
	signatureAgent: string;
	signatureKeyId: string;
	expiresAt: Date | null;
	route: string;
	method: string;
	receiver: string;
	checkedAt: Date;
};

export type ReportParse = { ok: true; reports: InboundReport[] } | { ok: false; error: string; index?: number };

const REASON = /^[a-z][a-z0-9_]{0,63}$/;
const IDENT = /^[A-Za-z0-9_.:@-]{1,128}$/;
const PAIRWISE = /^[A-Za-z0-9_-]{1,64}$/;
const SCOPE = /^[A-Za-z0-9_.:-]{1,64}$/;
/** A risk tier or an environment name as the issuer states it ("high", "Production EU"). */
const LABEL_MAX = 64;
const METHOD = /^[A-Za-z]{1,16}$/;
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
// Control characters: never in a name or a route.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

class Refused extends Error {}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function text(value: unknown, max: number, field: string, required = false): string {
	if (value === undefined || value === null) {
		if (required) throw new Refused(field);
		return "";
	}
	if (typeof value !== "string" || value.length > max || CONTROL.test(value)) throw new Refused(field);
	const v = value.trim();
	if (required && !v) throw new Refused(field);
	return v;
}

function matching(value: unknown, pattern: RegExp, field: string, required = false): string {
	if (value === undefined || value === null || value === "") {
		if (required) throw new Refused(field);
		return "";
	}
	if (typeof value !== "string" || !pattern.test(value)) throw new Refused(field);
	return value;
}

function domain(value: unknown, field: string): string {
	if (value === undefined || value === null || value === "") return "";
	if (typeof value !== "string") throw new Refused(field);
	const v = value.trim().toLowerCase();
	if (!HOST.test(v)) throw new Refused(field);
	return v;
}

function oneOf<T extends string>(value: unknown, values: readonly T[], field: string): T | "" {
	if (value === undefined || value === null) return "";
	if (!(values as readonly unknown[]).includes(value)) throw new Refused(field);
	return value as T;
}

function date(value: unknown, field: string, required = false): Date | null {
	if (value === undefined || value === null) {
		if (required) throw new Refused(field);
		return null;
	}
	if (typeof value !== "string" || value.length > 40) throw new Refused(field);
	const d = new Date(value);
	if (Number.isNaN(d.getTime())) throw new Refused(field);
	return d;
}

/** An https (or, for local development, http) origin, kept without a path. */
function origin(value: unknown, field: string): string {
	if (value === undefined || value === null || value === "") return "";
	if (typeof value !== "string" || value.length > INBOUND_LIMITS.issuer) throw new Refused(field);
	try {
		const u = new URL(value);
		if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) throw new Refused(field);
		return u.origin;
	} catch {
		throw new Refused(field);
	}
}

const KEY_THUMBPRINT = /^[A-Za-z0-9_-]{1,128}$/;

/** A Web Bot Auth signer's Signature-Agent: an https URL, kept without query or fragment. */
function signatureAgentOf(value: unknown): string {
	if (value === undefined || value === null || value === "") return "";
	if (typeof value !== "string" || value.length > INBOUND_LIMITS.issuer) throw new Refused("signature.agent");
	try {
		const u = new URL(value);
		if (u.protocol !== "https:" || u.username || u.password) throw new Refused("signature.agent");
		return `${u.origin}${u.pathname === "/" ? "" : u.pathname}`;
	} catch {
		throw new Refused("signature.agent");
	}
}

/** The receiver: a host name or an https origin, as the passport's aud. */
function receiverOf(value: unknown): string {
	if (value === undefined || value === null || value === "") return "";
	if (typeof value !== "string" || value.length > INBOUND_LIMITS.receiver) throw new Refused("receiver");
	if (value.includes("://")) return origin(value, "receiver");
	return domain(value, "receiver");
}

/** The path only: a query string or fragment can carry tokens, so it is never kept. */
function routeOf(value: unknown): string {
	const raw = text(value, 2048, "route");
	if (!raw) return "";
	let path = raw.split(/[?#]/, 1)[0];
	if (path.includes("://")) {
		try {
			path = new URL(path).pathname;
		} catch {
			throw new Refused("route");
		}
	}
	return path.slice(0, INBOUND_LIMITS.route);
}

function oneResult(item: unknown, envelope: Record<string, unknown>, now: Date): InboundReport {
	if (!isObject(item)) throw new Refused("result");
	if (!(INBOUND_STATUSES as readonly unknown[]).includes(item.status)) throw new Refused("status");
	if (!(INBOUND_DECISIONS as readonly unknown[]).includes(item.decision)) throw new Refused("decision");
	if (typeof item.blocked !== "boolean") throw new Refused("blocked");
	const status = item.status as InboundStatus;
	const decision = item.decision as InboundDecisionValue;
	// What the contract makes impossible: a block that was allowed, or an invalid passport allowed.
	if (item.blocked && decision !== "deny") throw new Refused("blocked");
	if (status === "invalid" && decision !== "deny") throw new Refused("decision");

	let agentId = "";
	let agentName = "";
	let agentStatus: AgentStatus | "" = "";
	let agentEnvironment = "";
	let agentRisk = "";
	let agentOwnerDomain = "";
	let agentReviewedAt: Date | null = null;
	let agentEnrolledAt: Date | null = null;
	if (item.agent !== undefined && item.agent !== null) {
		if (!isObject(item.agent)) throw new Refused("agent");
		const a = item.agent;
		agentId = matching(a.id, IDENT, "agent.id", true);
		agentName = text(a.name, INBOUND_LIMITS.name, "agent.name");
		// The purpose is checked like the rest but not kept: the issuer's agent profile holds it.
		text(a.purpose, INBOUND_LIMITS.purpose, "agent.purpose");
		// What the issuer says about the agent (all optional; older verifiers send none of it).
		agentStatus = oneOf(a.status, AGENT_STATUSES, "agent.status");
		agentEnvironment = text(a.environment, LABEL_MAX, "agent.environment");
		agentRisk = text(a.risk, LABEL_MAX, "agent.risk");
		if (a.owner !== undefined && a.owner !== null) {
			if (!isObject(a.owner)) throw new Refused("agent.owner");
			agentOwnerDomain = domain(a.owner.domain, "agent.owner.domain");
		}
		agentReviewedAt = date(a.reviewedAt, "agent.reviewedAt");
		agentEnrolledAt = date(a.enrolledAt, "agent.enrolledAt");
	}
	let operatorId = "";
	let operatorName = "";
	let operatorDomain = "";
	if (item.operator !== undefined && item.operator !== null) {
		if (!isObject(item.operator)) throw new Refused("operator");
		operatorId = matching(item.operator.id, IDENT, "operator.id", true);
		operatorName = text(item.operator.name, INBOUND_LIMITS.name, "operator.name");
		operatorDomain = domain(item.operator.domain, "operator.domain");
	}
	let onBehalfOfId = "";
	let onBehalfOfDomain = "";
	let assurance: Assurance | "" = "";
	let mandateId = "";
	let mandateExpiresAt: Date | null = null;
	if (item.onBehalfOf !== undefined && item.onBehalfOf !== null) {
		if (!isObject(item.onBehalfOf)) throw new Refused("onBehalfOf");
		const o = item.onBehalfOf;
		onBehalfOfId = matching(o.id, PAIRWISE, "onBehalfOf.id", true);
		onBehalfOfDomain = domain(o.domain, "onBehalfOf.domain");
		assurance = oneOf(o.assurance, ASSURANCE_LEVELS, "onBehalfOf.assurance");
		if (o.mandate !== undefined && o.mandate !== null) {
			if (!isObject(o.mandate)) throw new Refused("onBehalfOf.mandate");
			mandateId = matching(o.mandate.id, IDENT, "onBehalfOf.mandate.id", true);
			mandateExpiresAt = date(o.mandate.expiresAt, "onBehalfOf.mandate.expiresAt");
		}
	}
	let scopes: string[] = [];
	if (item.scopes !== undefined && item.scopes !== null) {
		if (!Array.isArray(item.scopes) || item.scopes.length > INBOUND_LIMITS.scopes) throw new Refused("scopes");
		scopes = item.scopes.map((s) => matching(s, SCOPE, "scopes", true));
	}
	const pick = (key: string) => (item[key] !== undefined ? item[key] : envelope[key]);
	const checkedAt = date(pick("at"), "at") ?? now;
	if (checkedAt.getTime() > now.getTime() + INBOUND_LIMITS.futureSkewMs) throw new Refused("at");
	if (checkedAt.getTime() < now.getTime() - INBOUND_LIMITS.maxAgeDays * 86_400_000) throw new Refused("at");
	const method = matching(pick("method"), METHOD, "method").toUpperCase();
	// What identified the caller (verifiers older than Web Bot Auth send nothing).
	const via = oneOf(item.via, INBOUND_VIA, "via");
	let signatureAgent = "";
	let signatureKeyId = "";
	if (item.signature !== undefined && item.signature !== null) {
		if (!isObject(item.signature) || via !== "web-bot-auth") throw new Refused("signature");
		signatureAgent = signatureAgentOf(item.signature.agent);
		signatureKeyId = matching(item.signature.keyId, KEY_THUMBPRINT, "signature.keyId");
	}
	return {
		status,
		decision,
		blocked: item.blocked,
		reason: matching(item.reason, REASON, "reason"),
		agentId,
		agentName,
		operatorId,
		operatorName,
		operatorDomain,
		onBehalfOfId,
		onBehalfOfDomain,
		assurance,
		mandateId,
		mandateExpiresAt,
		agentStatus,
		agentEnvironment,
		agentRisk,
		agentOwnerDomain,
		agentReviewedAt,
		agentEnrolledAt,
		scopes,
		issuer: origin(item.issuer, "issuer"),
		passportId: matching(item.passportId, IDENT, "passportId"),
		via,
		signatureAgent,
		signatureKeyId,
		expiresAt: date(item.expiresAt, "expiresAt"),
		route: routeOf(pick("route")),
		method,
		receiver: receiverOf(pick("receiver")),
		checkedAt,
	};
}

/**
 * Reads a report. The canonical body is `{ "decisions": [result, …] }`; a
 * bare array and `{ "results": […] }` are read the same way. `at`, `route`,
 * `method` and `receiver` may be on each result or once on the body for all.
 */
export function parseReport(body: unknown, now = new Date()): ReportParse {
	let items: unknown;
	let envelope: Record<string, unknown> = {};
	if (Array.isArray(body)) items = body;
	else if (isObject(body)) {
		envelope = body;
		items = body.decisions !== undefined ? body.decisions : body.results;
	}
	if (!Array.isArray(items)) return { ok: false, error: "decisions" };
	if (items.length === 0) return { ok: true, reports: [] };
	if (items.length > INBOUND_LIMITS.batch) return { ok: false, error: "batch" };
	const reports: InboundReport[] = [];
	for (let i = 0; i < items.length; i++) {
		try {
			reports.push(oneResult(items[i], envelope, now));
		} catch (e) {
			if (e instanceof Refused) return { ok: false, error: e.message, index: i };
			throw e;
		}
	}
	return { ok: true, reports };
}

/** Writes a parsed report to one environment's log; the tenant is the caller's key, never the body. */
export async function writeReports(tenantId: string, reports: InboundReport[]): Promise<number> {
	if (!reports.length) return 0;
	const { count } = await prisma.inboundAgentDecision.createMany({ data: reports.map((r) => ({ ...r, databaseConfigId: tenantId })) });
	return count;
}
