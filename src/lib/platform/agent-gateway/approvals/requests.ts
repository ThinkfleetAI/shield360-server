import { createHash } from "crypto";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { organisationOfConfig, writeAuditEvent, type Actor } from "@/lib/audit/record";
import { allows } from "@/lib/rbac/permissions";
import { permissionsForUserInOrganisation } from "@/lib/rbac/organisation";
import { maskText } from "@/lib/platform/retention/sensitive";
import { getAiAccountSettings } from "@/lib/platform/ai-accounts/settings";
import { consoleLog } from "@/utils/log";
import { keyedHash } from "../oauth";
import { ruleFor, type ApprovalRule } from "./rules";
import { oneLine } from "./text";

// SHIELD: Copilot integration — approvals for risky gateway tool calls.
//
// The poll/retry contract an agent (Copilot Studio, Microsoft 365 Copilot, or
// any MCP client) follows:
//
//   1. It calls a tool an approval rule covers. The call does not run. The
//      result says "pending approval", with the approval id, when to retry
//      and when the request lapses (structuredContent.status =
//      "pending_approval"). Approval cards go to the rule's channels.
//   2. A person approves or rejects in Teams, Slack or Shield360.
//   3. The agent calls the same tool with the same arguments again (or asks
//      approval_status). Pending: the same answer. Rejected: a refusal with
//      the reason. Approved: the call runs — once. The approval is used up
//      before the call starts, so two retries racing cannot both run it.
//
// The call is recognised by agent, tool and a keyed hash of its arguments,
// so approving one set of arguments never approves another. The approver
// sees argument names with clipped, masked values on one line each — never
// stored raw — with a marker wherever a value was clipped or fields were
// left out, and a short fingerprint of that keyed hash.

export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired" | "used" | "stale";
export type DecidedVia = "web" | "teams" | "slack";

export type ApprovalSummaryItem = { name: string; value: string; truncated?: boolean };
/** What is stored in gateway_approval.summary. */
export type ApprovalSummary = { fields: ApprovalSummaryItem[]; omittedFields: number };

export type ApprovalView = {
	id: string;
	tool: string;
	agentId: string;
	agentName: string;
	requestedByUserId: string | null;
	status: ApprovalStatus;
	summary: ApprovalSummaryItem[];
	/** Argument fields not shown at all (over MAX_SUMMARY_FIELDS). */
	omittedFields: number;
	/** A short, non-reversible fingerprint of the bound arguments hash. */
	argsFingerprint: string;
	reason: string;
	decidedByUserId: string | null;
	decidedVia: DecidedVia | null;
	decidedAt: Date | null;
	expiresAt: Date;
	createdAt: Date;
};

/** Agents are asked to wait this long before retrying. */
export const RETRY_AFTER_SECONDS = 30;
const MAX_SUMMARY_FIELDS = 12;
const MAX_SUMMARY_VALUE = 160;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Arguments in a stable order, so the same call always hashes the same. */
export function canonicalJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	if (value && typeof value === "object") {
		const entries = Object.entries(value as Record<string, unknown>)
			.filter(([, v]) => v !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
	}
	return JSON.stringify(value ?? null);
}

export function argsHash(tenantId: string, agentId: string, tool: string, args: Record<string, unknown>): string {
	return keyedHash("gateway-approval-args", `${tenantId}\u0000${agentId}\u0000${tool}\u0000${canonicalJson(args)}`);
}

export const MAX_SUMMARY_NAME = 64;

const clipped = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

/** What an approver sees: argument names, values clipped, masked and on one line, and how much was left out. */
export function summariseArgs(args: Record<string, unknown>): ApprovalSummary {
	const entries = Object.entries(args).filter(([, value]) => value !== undefined);
	const fields = entries.slice(0, MAX_SUMMARY_FIELDS).map(([name, value]) => {
		const raw = typeof value === "string" ? value : JSON.stringify(value ?? null) ?? "";
		const masked = oneLine(maskText(raw));
		const item: ApprovalSummaryItem = { name: clipped(oneLine(name), MAX_SUMMARY_NAME), value: clipped(masked, MAX_SUMMARY_VALUE) };
		if (masked.length > MAX_SUMMARY_VALUE) item.truncated = true;
		return item;
	});
	return { fields, omittedFields: Math.max(0, entries.length - fields.length) };
}

/** "3f9a-04c1-7be2-d815": enough to tell two calls apart on a card, nothing about the arguments. */
export function argsFingerprint(hash: string | null | undefined): string {
	const hex = (hash || "").toLowerCase().replace(/[^0-9a-f]/g, "").slice(0, 16);
	return hex.length === 16 ? (hex.match(/.{4}/g) as string[]).join("-") : "";
}

const isItem = (v: unknown): v is ApprovalSummaryItem =>
	!!v && typeof v === "object" && typeof (v as ApprovalSummaryItem).name === "string" && typeof (v as ApprovalSummaryItem).value === "string";

/** The stored summary, in either shape (a bare list from before omittedFields was kept). */
function readSummary(stored: unknown): ApprovalSummary {
	if (Array.isArray(stored)) return { fields: stored.filter(isItem), omittedFields: 0 };
	if (stored && typeof stored === "object") {
		const { fields, omittedFields } = stored as Partial<ApprovalSummary>;
		return {
			fields: Array.isArray(fields) ? fields.filter(isItem) : [],
			omittedFields: typeof omittedFields === "number" && Number.isInteger(omittedFields) && omittedFields > 0 ? omittedFields : 0,
		};
	}
	return { fields: [], omittedFields: 0 };
}

type Row = {
	id: string;
	databaseConfigId: string;
	tool: string;
	agentId: string;
	agentName: string;
	requestedByUserId: string | null;
	argsHash?: string | null;
	status: string;
	summary: unknown;
	reason: string;
	decidedByUserId: string | null;
	decidedVia: string | null;
	decidedAt: Date | null;
	expiresAt: Date;
	createdAt: Date;
};

export function toApprovalView(row: Row, now = new Date()): ApprovalView {
	const status = (row.status === "pending" && row.expiresAt <= now ? "expired" : row.status) as ApprovalStatus;
	const summary = readSummary(row.summary);
	return {
		id: row.id,
		tool: row.tool,
		agentId: row.agentId,
		agentName: row.agentName,
		requestedByUserId: row.requestedByUserId,
		status,
		summary: summary.fields,
		omittedFields: summary.omittedFields,
		argsFingerprint: argsFingerprint(row.argsHash),
		reason: row.reason,
		decidedByUserId: row.decidedByUserId,
		decidedVia: (row.decidedVia as DecidedVia | null) ?? null,
		decidedAt: row.decidedAt,
		expiresAt: row.expiresAt,
		createdAt: row.createdAt,
	};
}

// ------------------------------------------------------------------ audit

async function audit(tenantId: string, action: string, actor: Omit<Actor, "organisationId" | "databaseConfigId">, approval: { id: string }, metadata: Record<string, unknown>) {
	try {
		const organisationId = await organisationOfConfig(tenantId).catch(() => undefined);
		await writeAuditEvent(
			{ category: "change", action, outcome: "success", targetType: "gateway_approval", targetId: approval.id, metadata },
			{ ...actor, organisationId, databaseConfigId: tenantId }
		);
	} catch (err) {
		consoleLog(`approval audit failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
	}
}

const agentActor = (agent: { id: string; name: string }) => ({ actorType: "system" as const, actorId: agent.id, actorEmail: `Agent "${agent.name}"` });

// --------------------------------------------------------------- the gate

export type GateAgent = { id: string; name: string; tenantId: string; userId?: string | null };

export type GateResult =
	| { action: "run"; approvalId?: string }
	| { action: "pending"; approval: ApprovalView; created: boolean; rule: Pick<ApprovalRule, "id" | "channelIds"> }
	| { action: "rejected"; approval: ApprovalView };

export type GateDeps = {
	rules?: (tenantId: string) => Promise<(Pick<ApprovalRule, "id" | "toolPatterns" | "agentIds" | "channelIds" | "expiresMinutes" | "enabled"> & { updatedAt?: Date })[]>;
};

/**
 * SHIELD: Shield Protect — what the gate binds an approval to beyond the
 * arguments: the agent's policy version (grants, profile, elevations) at the
 * time of asking, the approval rule that matched, and the Protect action
 * policies covering the call (`policyStamp`, protect/policies.ts
 * coveringPolicyStamp). A `policyAsk` holds the call as an approval rule
 * would, for a policy whose effect is require_approval.
 */
export type GateBinding = {
	policyVersion?: string;
	policyStamp?: string;
	policyAsk?: { policyId: string; channelIds: string[]; expiresMinutes: number } | null;
};

/** SHIELD: Shield Protect — the gate's answer before anything is used up. */
export type GateLookup =
	| { action: "run"; approval: { id: string; policyVersion: string } | null }
	| { action: "pending"; approval: ApprovalView; created: boolean; rule: Pick<ApprovalRule, "id" | "channelIds"> }
	| { action: "rejected"; approval: ApprovalView };

const liveRules = (tenantId: string) =>
	prisma.gatewayApprovalRule.findMany({
		where: { databaseConfigId: tenantId, enabled: true },
		select: { id: true, toolPatterns: true, agentIds: true, channelIds: true, expiresMinutes: true, enabled: true, updatedAt: true },
		orderBy: { createdAt: "asc" },
	});

/**
 * The version an approval is bound to: the agent's policy version, plus a
 * digest of the approval rule that matched and the action policies covering
 * the call, each by id and last change. Editing, disabling or replacing any
 * of them makes an approval given before the change stale.
 */
export function boundPolicyVersion(policyVersion: string, rule: { id: string; updatedAt?: Date } | null, policyStamp: string): string {
	const governing = `${rule ? `${rule.id}@${rule.updatedAt?.toISOString() ?? ""}` : "-"}|${policyStamp}`;
	return `${policyVersion}.${createHash("sha256").update(governing).digest("hex").slice(0, 12)}`;
}

/**
 * Whether this call may run now, without using anything up. Fails closed:
 * when the rules or the approval cannot be read or written, this throws and
 * the call does not run.
 *
 * SHIELD: Shield Protect — an approval is bound to the policy version it was
 * asked under. One approved under another version (a grant, profile,
 * elevation, approval rule or action policy changed since) is marked stale and a fresh request is filed: a
 * person approved the call as it was then, not as it is now.
 */
export async function lookupApproval(agent: GateAgent, tool: string, args: Record<string, unknown>, binding: GateBinding = {}, now = new Date(), deps: GateDeps = {}): Promise<GateLookup> {
	const rules = await (deps.rules || liveRules)(agent.tenantId);
	const matched = ruleFor(rules, agent.id, tool);
	const rule = matched ?? (binding.policyAsk ? { id: binding.policyAsk.policyId, channelIds: binding.policyAsk.channelIds, expiresMinutes: binding.policyAsk.expiresMinutes } : null);
	if (!rule) return { action: "run", approval: null };
	const policyVersion = boundPolicyVersion(binding.policyVersion ?? "", matched, binding.policyStamp ?? "");
	const policyId = matched ? null : (binding.policyAsk?.policyId ?? null);

	const hash = argsHash(agent.tenantId, agent.id, tool, args);
	const latest = await prisma.gatewayApproval.findFirst({
		where: { databaseConfigId: agent.tenantId, agentId: agent.id, tool, argsHash: hash, status: { in: ["pending", "approved", "rejected"] } },
		orderBy: { createdAt: "desc" },
	});

	if (latest && latest.status === "approved" && latest.expiresAt > now) {
		if ((latest.policyVersion ?? "") === policyVersion) return { action: "run", approval: { id: latest.id, policyVersion } };
		await prisma.gatewayApproval.updateMany({ where: { id: latest.id, status: "approved" }, data: { status: "stale" } });
		await audit(agent.tenantId, "agent_gateway.approval.stale", { actorType: "system" }, latest, { tool, agentId: agent.id, from: latest.policyVersion ?? "", to: policyVersion });
	}
	if (latest && latest.status === "rejected" && latest.decidedAt && now.getTime() - latest.decidedAt.getTime() < rule.expiresMinutes * 60_000) {
		return { action: "rejected", approval: toApprovalView(latest, now) };
	}
	if (latest && latest.status === "pending" && latest.expiresAt > now) {
		if ((latest.policyVersion ?? "") === policyVersion) return { action: "pending", approval: toApprovalView(latest, now), created: false, rule };
		await prisma.gatewayApproval.updateMany({ where: { id: latest.id, status: "pending" }, data: { status: "stale" } });
		await audit(agent.tenantId, "agent_gateway.approval.stale", { actorType: "system" }, latest, { tool, agentId: agent.id, from: latest.policyVersion ?? "", to: policyVersion });
	} else if (latest && latest.status === "pending") {
		await prisma.gatewayApproval.updateMany({ where: { id: latest.id, status: "pending" }, data: { status: "expired" } });
		await audit(agent.tenantId, "agent_gateway.approval.expire", { actorType: "system" }, latest, { tool, agentId: agent.id });
	}

	const created = await prisma.gatewayApproval.create({
		data: {
			databaseConfigId: agent.tenantId,
			ruleId: matched ? matched.id : null,
			policyId,
			policyVersion,
			agentId: agent.id,
			agentName: agent.name,
			requestedByUserId: agent.userId ?? null,
			tool,
			argsHash: hash,
			summary: summariseArgs(args),
			status: "pending",
			expiresAt: new Date(now.getTime() + rule.expiresMinutes * 60_000),
		},
	});
	await audit(agent.tenantId, "agent_gateway.approval.request", agentActor(agent), created, { tool, agentId: agent.id, ruleId: matched?.id, policyId: policyId ?? undefined, policyVersion, requestedByUserId: agent.userId ?? undefined });
	return { action: "pending", approval: toApprovalView(created, now), created: true, rule };
}

/**
 * Uses an approval up: approved → used, only once, and only while it is
 * bound to the same policy version. Returns false when another retry got
 * there first, it lapsed, or it went stale.
 */
export async function consumeApproval(db: Pick<typeof prisma, "gatewayApproval">, tenantId: string, agentId: string, approval: { id: string; policyVersion: string }, now = new Date()): Promise<boolean> {
	const { count } = await db.gatewayApproval.updateMany({
		where: { id: approval.id, databaseConfigId: tenantId, agentId, status: "approved", expiresAt: { gt: now }, policyVersion: approval.policyVersion },
		data: { status: "used", usedAt: now },
	});
	return count === 1;
}

/**
 * Whether this call may run now, using its approval up at once. The gateway
 * itself looks up and consumes in two steps (lookupApproval, then
 * protect/ledger.ts reserveAndOpen under the agent's lock); this one-step
 * form serves callers with nothing else to reserve.
 */
export async function gateToolCall(agent: GateAgent, tool: string, args: Record<string, unknown>, now = new Date(), deps: GateDeps = {}, binding: GateBinding = {}): Promise<GateResult> {
	const found = await lookupApproval(agent, tool, args, binding, now, deps);
	if (found.action !== "run") return found;
	if (!found.approval) return { action: "run" };
	// Used up before the call starts: two retries racing cannot both run it.
	if (!(await consumeApproval(prisma, agent.tenantId, agent.id, found.approval, now))) {
		const again = await lookupApproval(agent, tool, args, binding, now, deps);
		return again.action === "run" ? { action: "run", approvalId: again.approval?.id } : again;
	}
	await audit(agent.tenantId, "agent_gateway.approval.use", agentActor(agent), { id: found.approval.id }, { tool, agentId: agent.id });
	return { action: "run", approvalId: found.approval.id };
}

/** What the agent is told while a call waits. */
export function pendingResult(approval: ApprovalView) {
	const m = getMessage();
	return {
		content: [{ type: "text", text: m.GATEWAY_APPROVAL_PENDING(approval.tool, approval.id, RETRY_AFTER_SECONDS, approval.expiresAt.toISOString()) }],
		structuredContent: {
			status: "pending_approval",
			approvalId: approval.id,
			tool: approval.tool,
			retryAfterSeconds: RETRY_AFTER_SECONDS,
			expiresAt: approval.expiresAt.toISOString(),
		},
		isError: true,
	};
}

export function rejectedResult(approval: ApprovalView) {
	const m = getMessage();
	return {
		content: [{ type: "text", text: m.GATEWAY_APPROVAL_REJECTED(approval.tool, approval.reason) }],
		structuredContent: { status: "rejected", approvalId: approval.id, tool: approval.tool, reason: approval.reason },
		isError: true,
	};
}

/** An agent asking after one of its own approvals. */
export async function approvalForAgent(agent: GateAgent, id: string, now = new Date()): Promise<ApprovalView | null> {
	if (!ID.test(id)) return null;
	const row = await prisma.gatewayApproval.findFirst({ where: { id, agentId: agent.id, databaseConfigId: agent.tenantId } });
	return row ? toApprovalView(row, now) : null;
}

// ------------------------------------------------------------- decisions

export type Decision = "approve" | "reject";

export type DecideOutcome =
	| { ok: true; approval: ApprovalView }
	| { ok: false; reason: "not_found" | "not_allowed" | "self_approval" | "untrusted_email" | "already_decided" | "expired"; approval?: ApprovalView };

export const isDecision = (v: unknown): v is Decision => v === "approve" || v === "reject";

/** Whether a person may decide approvals in an environment: a member with agent access write. */
export async function mayDecide(userId: string, tenantId: string): Promise<boolean> {
	const organisationId = await organisationOfConfig(tenantId).catch(() => undefined);
	if (!organisationId) return false;
	const permissions = await permissionsForUserInOrganisation(userId, organisationId);
	return !!permissions && allows(permissions, "agent_access.write");
}

/** The organisation's company email domains (AI account settings), lower case. */
export async function companyEmailDomains(organisationId: string): Promise<string[]> {
	const { settings } = await getAiAccountSettings(organisationId);
	return settings.emailDomains.map((d) => d.toLowerCase());
}

const emailDomain = (email: string) => email.slice(email.lastIndexOf("@") + 1).toLowerCase();

/**
 * Whether an approver matched by the email Teams or Slack reports may decide:
 * when the organisation lists company email domains, the email must be on
 * one of them. With none listed the email match stands on its own.
 */
async function trustedApproverEmail(tenantId: string, email: string, domains: typeof companyEmailDomains): Promise<boolean> {
	if (!email.includes("@")) return false;
	const organisationId = await organisationOfConfig(tenantId).catch(() => undefined);
	if (!organisationId) return false;
	const allowed = await domains(organisationId);
	return !allowed.length || allowed.includes(emailDomain(email));
}

/**
 * Who may not decide an approval because they stand behind the call: the
 * person the agent acted for or, when its token names nobody, whoever
 * created the agent.
 */
async function standsBehind(row: { requestedByUserId: string | null; agentId: string }, userId: string): Promise<boolean> {
	if (row.requestedByUserId) return row.requestedByUserId === userId;
	const agent = await prisma.agentIdentity.findUnique({ where: { id: row.agentId }, select: { createdByUserId: true } });
	return !!agent?.createdByUserId && agent.createdByUserId === userId;
}

/**
 * Records a decision. The approver must be allowed to decide in the
 * approval's environment and must not stand behind the call (the person the
 * agent acted for or, for a call with no person, the agent's creator).
 * `tenantIds` limits which environments the caller can reach (a Teams team
 * or Slack workspace reaches its own organisation's). `approverEmail` is the
 * address a chat platform matched the approver by.
 */
export async function decideApproval(
	input: { id: string; decision: Decision; userId: string; via: DecidedVia; reason?: string; tenantIds?: string[]; approverEmail?: string },
	now = new Date(),
	deps: { mayDecide?: typeof mayDecide; companyDomains?: typeof companyEmailDomains } = {}
): Promise<DecideOutcome> {
	if (!ID.test(input.id)) return { ok: false, reason: "not_found" };
	const row = await prisma.gatewayApproval.findUnique({ where: { id: input.id } });
	if (!row || (input.tenantIds && !input.tenantIds.includes(row.databaseConfigId))) return { ok: false, reason: "not_found" };
	const view = toApprovalView(row, now);
	if (!(await (deps.mayDecide || mayDecide)(input.userId, row.databaseConfigId))) {
		await audit(row.databaseConfigId, `agent_gateway.approval.${input.decision}`, { actorType: "user", actorId: input.userId }, row, { via: input.via, refused: "not_allowed" });
		return { ok: false, reason: "not_allowed", approval: view };
	}
	if (input.approverEmail !== undefined && !(await trustedApproverEmail(row.databaseConfigId, input.approverEmail, deps.companyDomains || companyEmailDomains))) {
		await audit(row.databaseConfigId, `agent_gateway.approval.${input.decision}`, { actorType: "user", actorId: input.userId }, row, { via: input.via, refused: "untrusted_email" });
		return { ok: false, reason: "untrusted_email", approval: view };
	}
	if (await standsBehind(row, input.userId)) return { ok: false, reason: "self_approval", approval: view };
	if (view.status === "expired") return { ok: false, reason: "expired", approval: view };
	if (row.status !== "pending") return { ok: false, reason: "already_decided", approval: view };
	const reason = (input.reason || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 500);
	const { count } = await prisma.gatewayApproval.updateMany({
		where: { id: row.id, status: "pending" },
		data: { status: input.decision === "approve" ? "approved" : "rejected", decidedByUserId: input.userId, decidedVia: input.via, decidedAt: now, reason },
	});
	if (count !== 1) return { ok: false, reason: "already_decided", approval: view };
	await audit(row.databaseConfigId, `agent_gateway.approval.${input.decision}`, { actorType: "user", actorId: input.userId }, row, { via: input.via, tool: row.tool, agentId: row.agentId });
	const updated = await prisma.gatewayApproval.findUnique({ where: { id: row.id } });
	return { ok: true, approval: toApprovalView(updated || { ...row, status: input.decision === "approve" ? "approved" : "rejected", decidedAt: now, decidedByUserId: input.userId, decidedVia: input.via, reason }, now) };
}

export async function listApprovals(tenantId: string, options: { status?: ApprovalStatus | "open" } = {}, now = new Date()): Promise<ApprovalView[]> {
	const where =
		options.status === "open"
			? { databaseConfigId: tenantId, status: "pending", expiresAt: { gt: now } }
			: options.status
				? { databaseConfigId: tenantId, status: options.status }
				: { databaseConfigId: tenantId };
	const rows = await prisma.gatewayApproval.findMany({ where, orderBy: { createdAt: "desc" }, take: 200 });
	return rows.map((row) => toApprovalView(row, now));
}
