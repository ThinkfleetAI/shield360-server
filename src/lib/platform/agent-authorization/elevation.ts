import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { actorRefusal } from "@/lib/platform/governance/intake/workflow";
import { catalogOf } from "@/lib/platform/agent-gateway/resources";
import { consoleLog } from "@/utils/log";
import { actionOfTool } from "./actions";
import { alertElevationRequested } from "./alerts";
import { lockAgent } from "./lock";
import { ELEVATABLE, LIMITS, RISK_TIERS, isToolAction, type Delegator, type RequestKind, type RiskTier, type ToolAction } from "./types";

// SHIELD: agent authorization — just-in-time elevation.
//
//   submitted ─approve→ approved (for N hours: a time-bound grant)
//   submitted ─reject→  rejected (with a reason)
//   submitted ─withdraw→ withdrawn (the requester)
//   submitted ─(kill switch)→ cancelled
//
// An agent asks for a scope it lacks (the MCP gateway's request_access tool,
// or the check API); a person can ask for an agent from its page. The
// request belongs to an accountable person: the agent's owner, or a person
// the caller proved it acts for (an OAuth-verified caller). The person named
// in the X-Shield360-On-Behalf-Of header is only asserted — anyone holding
// the agent's token can name anyone — so it is kept apart, as "on behalf of
// (asserted)", and never makes that person the requester.
//
// Approving follows AI intake's separation of duties (intake/workflow.ts
// actorRefusal: a reviewer step needs the permission and is never the
// requester's), and goes further: nobody approves an elevation for an agent
// they own, created, enrolled, or that would act for them (verified or
// asserted) — whoever is likeliest to hold its token. Approval creates a
// grant that lapses with the elevation when the agent held no live grant on
// that service; otherwise the decision function reads the approved elevation
// itself until it lapses (decide.ts), so a standing grant is never widened or
// shortened by one. Approval and its grant are made under the agent's lock,
// re-reading the kill switch, so an approval cannot slip past a kill.
//
// What is asked for is a literal name: one tool, one model, one host. A
// pattern ("*", "claude-*", "*.example.com") is refused, so approving a
// request never grants more than it names.
//
// Approval channels plug in through onElevationRequested / onElevationDecided
// (a Teams adaptive card, a Copilot Studio approval): they are told, and they
// call decideElevation with the approver's Shield360 user id, which applies
// every rule here again.

export class ElevationError extends Error {
	constructor(message: string, readonly status: 400 | 403 | 404 | 409 = 400) {
		super(message);
	}
}

export type ElevationView = {
	id: string;
	agentId: string;
	agentName: string;
	requesterUserId: string;
	requestedVia: string;
	onBehalfOfUserId: string | null;
	/** The person the header named, as the agent asserted it: unverified. */
	onBehalfOfAssertedUserId: string | null;
	dimension: RequestKind;
	resourceId: string | null;
	tool: string | null;
	action: string;
	target: string;
	justification: string;
	requestedHours: number;
	status: string;
	riskRating: string | null;
	reviewerUserId: string | null;
	rejectionReason: string;
	decidedAt: string | null;
	grantExpiresAt: string | null;
	grantId: string | null;
	createdAt: string;
};

type Row = Omit<ElevationView, "decidedAt" | "grantExpiresAt" | "createdAt" | "agentName" | "dimension" | "onBehalfOfAssertedUserId"> & {
	onBehalfOfAssertedUserId?: string | null;
	dimension: string;
	decidedAt: Date | null;
	grantExpiresAt: Date | null;
	createdAt: Date;
	agent?: { name: string } | null;
};

export function toElevationView(row: Row): ElevationView {
	return {
		id: row.id,
		agentId: row.agentId,
		agentName: row.agent?.name ?? "",
		requesterUserId: row.requesterUserId,
		requestedVia: row.requestedVia,
		onBehalfOfUserId: row.onBehalfOfUserId,
		onBehalfOfAssertedUserId: row.onBehalfOfAssertedUserId ?? null,
		dimension: row.dimension as RequestKind,
		resourceId: row.resourceId,
		tool: row.tool,
		action: row.action,
		target: row.target,
		justification: row.justification,
		requestedHours: row.requestedHours,
		status: row.status,
		riskRating: row.riskRating,
		reviewerUserId: row.reviewerUserId,
		rejectionReason: row.rejectionReason,
		decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
		grantExpiresAt: row.grantExpiresAt ? row.grantExpiresAt.toISOString() : null,
		grantId: row.grantId,
		createdAt: row.createdAt.toISOString(),
	};
}

// ---------------------------------------------------------------- plug-in channels

export type ElevationListener = (tenantId: string, elevation: ElevationView) => Promise<void> | void;
const requestedListeners: ElevationListener[] = [];
const decidedListeners: ElevationListener[] = [];

/** Tells an approval channel about every new request. A listener that throws is logged and skipped. */
export function onElevationRequested(listener: ElevationListener): () => void {
	requestedListeners.push(listener);
	return () => void requestedListeners.splice(requestedListeners.indexOf(listener), 1);
}

/** Tells an approval channel about every decision, wherever it was made. */
export function onElevationDecided(listener: ElevationListener): () => void {
	decidedListeners.push(listener);
	return () => void decidedListeners.splice(decidedListeners.indexOf(listener), 1);
}

async function notify(listeners: ElevationListener[], tenantId: string, elevation: ElevationView) {
	for (const listener of [...listeners]) {
		try {
			await listener(tenantId, elevation);
		} catch (err) {
			consoleLog(`Agent elevation listener failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`);
		}
	}
}

// ---------------------------------------------------------------- input

export type ElevationAsk = {
	dimension: RequestKind;
	/** tool: "<service slug>.<tool>"; model: a model name; destination: a host. */
	target: string;
	action: ToolAction | "";
	justification: string;
	hours: number;
};

const clampHours = (value: unknown) => {
	const n = Math.floor(Number(value));
	return Number.isFinite(n) && n > 0 ? Math.min(LIMITS.maxElevationHours, n) : LIMITS.defaultElevationHours;
};

/** Literal names only: no wildcard or pattern character can reach a decision through an approval. */
const LITERAL = {
	tool: /^[A-Za-z0-9_-]{1,64}\.[A-Za-z0-9_.:@\/-]{1,200}$/,
	model: /^[A-Za-z0-9][A-Za-z0-9._:@\/-]{0,199}$/,
	// profiles.ts HOST without its "*." form.
	destination: /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)+$/,
} as const;

/** Whether `target` is one literal name of its dimension. */
export function literalTarget(dimension: RequestKind, target: string): boolean {
	if (dimension !== "tool" && dimension !== "model" && dimension !== "destination") return false;
	return target.length <= LIMITS.entry && LITERAL[dimension].test(target);
}

/** Reads { dimension, target, action?, justification, hours? }. */
export function parseElevationAsk(body: unknown): [string | null, ElevationAsk | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.MALFORMED_INPUTS, null];
	const raw = body as Record<string, unknown>;
	const dimension = (ELEVATABLE as readonly string[]).includes(String(raw.dimension)) ? (raw.dimension as RequestKind) : null;
	if (!dimension) return [m.AGENT_AUTHZ_ELEVATION_DIMENSION, null];
	const given = typeof raw.target === "string" ? raw.target.trim() : "";
	if (!given) return [m.AGENT_AUTHZ_ELEVATION_TARGET, null];
	const target = dimension === "destination" ? given.toLowerCase().replace(/\.$/, "") : given;
	if (!literalTarget(dimension, target)) return [m.AGENT_AUTHZ_ELEVATION_TARGET_LITERAL, null];
	const action = raw.action === undefined || raw.action === "" ? (dimension === "model" ? "" : "read") : raw.action;
	if (dimension !== "model" && !isToolAction(action)) return [m.AGENT_AUTHZ_INVALID_ACTION, null];
	const justification = typeof raw.justification === "string" ? raw.justification.trim().slice(0, LIMITS.justification) : "";
	if (justification.length < 10) return [m.AGENT_AUTHZ_JUSTIFICATION_REQUIRED, null];
	return [null, { dimension, target, action: (dimension === "model" ? "" : action) as ToolAction | "", justification, hours: clampHours(raw.hours) }];
}

/** A gateway tool by the name agents see ("github.create_issue"), in this environment. */
export async function resolveToolByName(tenantId: string, name: string): Promise<{ resourceId: string; tool: string; action: ToolAction } | null> {
	const dot = name.indexOf(".");
	if (dot <= 0) return null;
	const slug = name.slice(0, dot);
	const own = name.slice(dot + 1);
	const resource = await prisma.toolResource.findFirst({ where: { databaseConfigId: tenantId, slug, enabled: true }, select: { id: true, toolCatalog: true } });
	if (!resource) return null;
	const entry = catalogOf(resource).find((t) => t.name === own);
	if (!entry) return null;
	return { resourceId: resource.id, tool: own, action: actionOfTool({ name: own, http: entry.http, annotations: (entry as { annotations?: Record<string, unknown> }).annotations }) };
}

// ---------------------------------------------------------------- requesting

export type Requester = { via: "agent"; delegator: Delegator | null } | { via: "user"; userId: string };

/** The most requests one agent may have waiting at once; more are refused until some are decided. */
export const MAX_OPEN_AGENT_REQUESTS = 20;

/**
 * Files a request, or returns the open one for the same scope. Refused for an
 * agent that is not enrolled (nobody is accountable for it), killed, that
 * may not ask (its profile turns elevation off), or with too many waiting.
 */
export async function requestElevation(tenantId: string, agentId: string, ask: ElevationAsk, requester: Requester, now = new Date()): Promise<{ elevation: ElevationView; created: boolean }> {
	const m = getMessage();
	const agent = await prisma.agentIdentity.findFirst({
		where: { id: agentId, databaseConfigId: tenantId },
		select: { id: true, name: true, revokedAt: true, authorizationProfile: { select: { ownerUserId: true, killedAt: true, elevationAllowed: true } } },
	});
	if (!agent) throw new ElevationError(m.AGENT_AUTHZ_AGENT_NOT_FOUND, 404);
	const profile = agent.authorizationProfile;
	if (!profile) throw new ElevationError(m.AGENT_AUTHZ_NOT_ENROLLED, 409);
	if (profile.killedAt || agent.revokedAt) throw new ElevationError(m.AGENT_AUTHZ_REASONS.kill_switch, 409);
	if (!profile.elevationAllowed) throw new ElevationError(m.AGENT_AUTHZ_ELEVATION_OFF, 409);

	let resourceId: string | null = null;
	let tool: string | null = null;
	let action = ask.action;
	let target = ask.target.toLowerCase();
	if (ask.dimension === "tool") {
		const resolved = await resolveToolByName(tenantId, ask.target);
		if (!resolved) throw new ElevationError(m.AGENT_AUTHZ_TOOL_NOT_FOUND, 404);
		resourceId = resolved.resourceId;
		tool = resolved.tool;
		action = ask.action || resolved.action;
		target = ask.target;
	}
	const open = await prisma.agentElevationRequest.findFirst({
		where: { databaseConfigId: tenantId, agentId, status: "submitted", dimension: ask.dimension, target, action },
		include: { agent: { select: { name: true } } },
	});
	if (open) return { elevation: toElevationView(open), created: false };
	if (requester.via === "agent") {
		const waiting = await prisma.agentElevationRequest.count({ where: { databaseConfigId: tenantId, agentId, status: "submitted" } });
		if (waiting >= MAX_OPEN_AGENT_REQUESTS) throw new ElevationError(m.AGENT_AUTHZ_ELEVATION_TOO_MANY_OPEN(MAX_OPEN_AGENT_REQUESTS), 409);
	}

	// A verified person is accountable; an asserted one is only recorded as such; otherwise the owner.
	const delegator = requester.via === "agent" ? requester.delegator : null;
	const verified = delegator?.verified && delegator.userId ? delegator.userId : null;
	const onBehalfOfUserId = verified;
	const onBehalfOfAssertedUserId = delegator && !verified ? delegator.userId : null;
	const requesterUserId = requester.via === "user" ? requester.userId : (verified ?? profile.ownerUserId);
	const row = await prisma.agentElevationRequest.create({
		data: {
			databaseConfigId: tenantId,
			agentId,
			requesterUserId,
			requestedVia: requester.via,
			onBehalfOfUserId,
			onBehalfOfAssertedUserId,
			dimension: ask.dimension,
			resourceId,
			tool,
			action,
			target,
			justification: ask.justification,
			requestedHours: ask.hours,
			status: "submitted",
			createdAt: now,
		},
		include: { agent: { select: { name: true } } },
	});
	const view = toElevationView(row);
	await alertElevationRequested(tenantId, { id: view.id, agentId, agentName: agent.name, dimension: view.dimension, action: view.action, requestedHours: view.requestedHours });
	await notify(requestedListeners, tenantId, view);
	return { elevation: view, created: true };
}

// ---------------------------------------------------------------- deciding

export type Approver = { userId: string; canApprove: boolean };
export type ElevationDecisionInput =
	| { decision: "approve"; hours?: number; riskRating?: RiskTier }
	| { decision: "reject"; reason: string }
	| { decision: "withdraw" };

export function parseElevationDecision(body: unknown): [string | null, ElevationDecisionInput | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.MALFORMED_INPUTS, null];
	const raw = body as Record<string, unknown>;
	if (raw.decision === "approve") {
		const riskRating = raw.riskRating === undefined ? undefined : (RISK_TIERS as readonly string[]).includes(String(raw.riskRating)) ? (raw.riskRating as RiskTier) : null;
		if (riskRating === null) return [m.AGENT_AUTHZ_INVALID_RISK, null];
		return [null, { decision: "approve", hours: raw.hours === undefined ? undefined : clampHours(raw.hours), riskRating }];
	}
	if (raw.decision === "reject") {
		const reason = typeof raw.reason === "string" ? raw.reason.trim().slice(0, LIMITS.reason) : "";
		if (reason.length < 5) return [m.AGENT_AUTHZ_REJECT_REASON_REQUIRED, null];
		return [null, { decision: "reject", reason }];
	}
	if (raw.decision === "withdraw") return [null, { decision: "withdraw" }];
	return [m.AGENT_AUTHZ_INVALID_DECISION, null];
}

/**
 * Who may decide: AI intake's rule (the permission, and never the requester),
 * then never anyone close to the agent: its owner, whoever created it or
 * enrolled it (`closeTo`: the people likeliest to hold its token), nor the
 * person it would act for, verified or asserted. Pure.
 */
export function approverRefusal(
	elevation: { requesterUserId: string; onBehalfOfUserId: string | null; onBehalfOfAssertedUserId?: string | null },
	closeTo: string | (string | null | undefined)[],
	approver: Approver
): { err: string; status: 403 } | null {
	const m = getMessage();
	const base = actorRefusal("approve", elevation.requesterUserId, { userId: approver.userId, canReview: approver.canApprove });
	if (base) return { err: base.status === 403 && approver.canApprove ? m.AGENT_AUTHZ_SELF_APPROVAL : m.AGENT_AUTHZ_APPROVE_NOT_ALLOWED, status: 403 };
	const excluded = new Set([...(Array.isArray(closeTo) ? closeTo : [closeTo]), elevation.onBehalfOfUserId, elevation.onBehalfOfAssertedUserId].filter((id): id is string => !!id));
	if (excluded.has(approver.userId)) return { err: m.AGENT_AUTHZ_SELF_APPROVAL, status: 403 };
	return null;
}

/** Approves, rejects or withdraws one submitted request. Every rule is applied here, whichever channel asks. */
export async function decideElevation(tenantId: string, id: string, input: ElevationDecisionInput, approver: Approver, now = new Date()): Promise<ElevationView> {
	const m = getMessage();
	const row = await prisma.agentElevationRequest.findFirst({
		where: { id, databaseConfigId: tenantId },
		include: { agent: { select: { name: true, revokedAt: true, createdByUserId: true, authorizationProfile: { select: { ownerUserId: true, createdByUserId: true, killedAt: true } } } } },
	});
	if (!row) throw new ElevationError(m.AGENT_AUTHZ_ELEVATION_NOT_FOUND, 404);
	if (row.status !== "submitted") throw new ElevationError(m.AGENT_AUTHZ_ELEVATION_DECIDED, 409);
	const profile = row.agent.authorizationProfile;
	const closeTo = [profile?.ownerUserId, row.agent.createdByUserId, profile?.createdByUserId];

	let data: Record<string, unknown>;
	if (input.decision === "withdraw") {
		if (approver.userId !== row.requesterUserId) throw new ElevationError(m.AGENT_AUTHZ_NOT_REQUESTER, 403);
		data = { status: "withdrawn", decidedAt: now };
	} else {
		const refusal = approverRefusal(row, closeTo, approver);
		if (refusal) throw new ElevationError(refusal.err, refusal.status);
		if (input.decision === "reject") {
			data = { status: "rejected", rejectionReason: input.reason, reviewerUserId: approver.userId, decidedAt: now };
		} else {
			if (row.agent.revokedAt || profile?.killedAt) throw new ElevationError(m.AGENT_AUTHZ_REASONS.kill_switch, 409);
			const hours = Math.min(input.hours ?? row.requestedHours, LIMITS.maxElevationHours);
			const expires = new Date(now.getTime() + hours * 3_600_000);
			data = { status: "approved", reviewerUserId: approver.userId, decidedAt: now, grantExpiresAt: expires, riskRating: input.riskRating ?? null };
		}
	}
	if (data.status === "approved") {
		await approveUnderLock(tenantId, row, data, approver.userId, now);
	} else {
		// Only if nobody decided it meanwhile.
		const { count } = await prisma.agentElevationRequest.updateMany({ where: { id, databaseConfigId: tenantId, status: "submitted" }, data });
		if (count !== 1) throw new ElevationError(m.AGENT_AUTHZ_ELEVATION_DECIDED, 409);
	}
	const saved = await prisma.agentElevationRequest.findFirst({ where: { id, databaseConfigId: tenantId }, include: { agent: { select: { name: true } } } });
	const view = toElevationView(saved!);
	await notify(decidedListeners, tenantId, view);
	return view;
}

/**
 * Approves under the agent's lock (the kill switch takes the same one): the
 * kill switch is read again first, then the status changes and, for a tool on
 * a service the agent holds no live grant on, a grant that lapses with the
 * elevation is made — a fresh one in place of a grant that has expired. All
 * or nothing.
 */
async function approveUnderLock(
	tenantId: string,
	row: { id: string; agentId: string; dimension: string; resourceId: string | null; tool: string | null; action: string },
	data: Record<string, unknown>,
	approverUserId: string,
	now: Date
) {
	const m = getMessage();
	await prisma.$transaction(async (tx) => {
		await lockAgent(tx, row.agentId);
		const [agent, profile] = await Promise.all([
			tx.agentIdentity.findFirst({ where: { id: row.agentId, databaseConfigId: tenantId }, select: { revokedAt: true } }),
			tx.agentAuthorizationProfile.findFirst({ where: { agentId: row.agentId, databaseConfigId: tenantId }, select: { killedAt: true } }),
		]);
		if (!agent || agent.revokedAt || profile?.killedAt) throw new ElevationError(m.AGENT_AUTHZ_REASONS.kill_switch, 409);
		// Only if nobody decided it meanwhile (the kill switch cancels open requests).
		const { count } = await tx.agentElevationRequest.updateMany({ where: { id: row.id, databaseConfigId: tenantId, status: "submitted" }, data });
		if (count !== 1) throw new ElevationError(m.AGENT_AUTHZ_ELEVATION_DECIDED, 409);
		if (row.dimension !== "tool" || !row.resourceId || !row.tool) return;
		const expiresAt = data.grantExpiresAt as Date;
		const existing = await tx.agentGrant.findFirst({ where: { agentId: row.agentId, databaseConfigId: tenantId, resourceKind: "tool_resource", resourceId: row.resourceId } });
		const fresh = { tools: [row.tool], actions: [row.action || "read"], purpose: m.AGENT_AUTHZ_ELEVATION_GRANT_PURPOSE(row.id), expiresAt, elevationId: row.id };
		let grantId: string | null = null;
		if (!existing) {
			const grant = await tx.agentGrant.create({
				data: { databaseConfigId: tenantId, agentId: row.agentId, resourceKind: "tool_resource", resourceId: row.resourceId, ...fresh, createdByUserId: approverUserId },
			});
			grantId = grant.id;
		} else if (existing.expiresAt && existing.expiresAt.getTime() <= now.getTime()) {
			// A lapsed grant gives the agent nothing; the elevation's own grant replaces it.
			await tx.agentGrant.update({ where: { id: existing.id }, data: { ...fresh, allTools: false, scopes: [] } });
			grantId = existing.id;
		}
		if (grantId) await tx.agentElevationRequest.update({ where: { id: row.id }, data: { grantId } });
	});
}

/** The environment's requests, open ones first, or one agent's. */
export async function listElevations(tenantId: string, options: { agentId?: string; status?: string; limit?: number } = {}): Promise<ElevationView[]> {
	const rows = await prisma.agentElevationRequest.findMany({
		where: { databaseConfigId: tenantId, ...(options.agentId ? { agentId: options.agentId } : {}), ...(options.status ? { status: options.status } : {}) },
		include: { agent: { select: { name: true } } },
		orderBy: [{ createdAt: "desc" }],
		take: Math.min(500, options.limit ?? 100),
	});
	const views = rows.map(toElevationView);
	return [...views.filter((v) => v.status === "submitted"), ...views.filter((v) => v.status !== "submitted")];
}
