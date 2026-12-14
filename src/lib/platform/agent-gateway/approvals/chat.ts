import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { decryptConnectionSecret, respondToSlackInteraction, slackUserEmail, type SlackDeps } from "@/lib/alerts/connections/slack";
import { checkServiceUrl, teamsMember, type BotDeps, type TeamsBot } from "@/lib/alerts/connections/teams/bot";
import { SLACK_APPROVE_ACTION, SLACK_REJECT_ACTION, TEAMS_APPROVAL_VERB, slackApprovalMessage, teamsApprovalCard } from "./cards";
import { approvalLink } from "./notify";
import { decideApproval, isDecision, type DecideOutcome, type Decision } from "./requests";

// SHIELD: Copilot integration — Approve/Reject clicked in Teams or Slack.
//
// Both arrive already verified as Microsoft's (Bot Framework JWT) or Slack's
// (signing secret). Who clicked is taken from the platform — never from the
// card's data — and matched to a Shield360 account by email. The decision
// is accepted only for approvals in the organisations that linked that team
// or workspace, from a member who may grant agent access, whose email is on
// one of the organisation's company domains when it lists any, and never
// from whoever stands behind the call (decideApproval).
//
// Known limit: Shield360 has no link between a Shield360 account and a Teams
// (aadObjectId) or Slack (user id) identity, so the match is by the email the
// platform reports. A workspace or tenant admin who can change a member's
// email can make that member match another Shield360 account; listing
// company email domains narrows this to addresses on those domains
// (docs/latest/shield360/copilot.mdx).

/** The environments (database configs) of the organisations that linked a team or workspace. */
async function tenantsLinkedTo(provider: "teams" | "slack", externalId: string): Promise<{ tenantIds: string[]; connections: { organisationId: string; secret: string }[] }> {
	const connections = await prisma.alertChatConnection.findMany({ where: { provider, externalId }, select: { organisationId: true, secret: true } });
	if (!connections.length) return { tenantIds: [], connections };
	const configs = await prisma.databaseConfig.findMany({
		where: { project: { organisationId: { in: connections.map((c) => c.organisationId) } } },
		select: { id: true },
	});
	return { tenantIds: configs.map((c) => c.id), connections };
}

async function userByEmail(email: string | null): Promise<string | null> {
	if (!email) return null;
	const user = await prisma.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } }, select: { id: true } });
	return user?.id ?? null;
}

export function refusalText(outcome: Extract<DecideOutcome, { ok: false }> | { ok: false; reason: "unknown_user" | "not_linked" | "no_email_scope" }): string {
	const m = getMessage();
	switch (outcome.reason) {
		case "not_allowed":
			return m.GATEWAY_APPROVAL_NOT_ALLOWED;
		case "self_approval":
			return m.GATEWAY_APPROVAL_SELF;
		case "untrusted_email":
			return m.GATEWAY_APPROVAL_UNTRUSTED_EMAIL;
		case "already_decided":
			return m.GATEWAY_APPROVAL_ALREADY_DECIDED;
		case "expired":
			return m.GATEWAY_APPROVAL_EXPIRED;
		case "unknown_user":
			return m.GATEWAY_APPROVAL_UNKNOWN_USER;
		case "not_linked":
			return m.GATEWAY_APPROVAL_NOT_LINKED;
		case "no_email_scope":
			return m.GATEWAY_APPROVAL_SLACK_RECONNECT;
		default:
			return m.GATEWAY_APPROVAL_NOT_FOUND;
	}
}

// ------------------------------------------------------------------ Teams

export type TeamsInvoke = {
	type?: string;
	name?: string;
	channelId?: string;
	serviceUrl?: string;
	from?: { id?: string; aadObjectId?: string };
	conversation?: { id?: string; tenantId?: string };
	channelData?: { team?: { id?: string }; tenant?: { id?: string } };
	value?: { action?: { type?: string; verb?: string; data?: Record<string, unknown> } };
};

/** The body of an Adaptive Card invoke response (Universal Actions). */
export type InvokeResponse = { statusCode: number; type: string; value: unknown };

const message = (text: string): InvokeResponse => ({ statusCode: 200, type: "application/vnd.microsoft.activity.message", value: text });

/**
 * An Action.Execute from an approval card. Answers with the card redrawn
 * with the decision, or a message saying why the click was refused.
 */
export async function handleTeamsApprovalInvoke(activity: TeamsInvoke, bot: TeamsBot, deps: BotDeps = {}, now = new Date()): Promise<InvokeResponse> {
	const m = getMessage();
	const action = activity.value?.action;
	if (activity.name !== "adaptiveCard/action" || action?.type !== "Action.Execute" || action.verb !== TEAMS_APPROVAL_VERB) {
		return message(m.GATEWAY_APPROVAL_NOT_FOUND);
	}
	const approvalId = typeof action.data?.approvalId === "string" ? action.data.approvalId : "";
	const decision = action.data?.decision;
	if (!approvalId || !isDecision(decision)) return message(m.GATEWAY_APPROVAL_NOT_FOUND);

	const serviceUrl = checkServiceUrl(activity.serviceUrl);
	const teamId = activity.channelData?.team?.id;
	const tenant = activity.channelData?.tenant?.id || activity.conversation?.tenantId;
	if (!serviceUrl || activity.channelId !== "msteams" || !teamId || !activity.conversation?.id || !activity.from?.id) {
		return message(refusalText({ ok: false, reason: "not_linked" }));
	}
	const linked = await tenantsLinkedTo("teams", teamId);
	// The click must come from the Microsoft tenant the team was linked in.
	const sameTenant = linked.connections.some((c) => decryptConnectionSecret(c.secret).tenantId === tenant);
	if (!linked.tenantIds.length || !sameTenant) return message(refusalText({ ok: false, reason: "not_linked" }));

	const member = await teamsMember(bot, serviceUrl, activity.conversation.id, activity.from.id, deps);
	const email = member?.email ?? null;
	const userId = await userByEmail(email);
	if (!userId || !email) return message(refusalText({ ok: false, reason: "unknown_user" }));

	const outcome = await decideApproval({ id: approvalId, decision: decision as Decision, userId, via: "teams", tenantIds: linked.tenantIds, approverEmail: email }, now);
	if (!outcome.ok) {
		// Already decided or lapsed: show the card as it now stands.
		if ((outcome.reason === "already_decided" || outcome.reason === "expired") && outcome.approval) {
			return { statusCode: 200, type: "application/vnd.microsoft.card.adaptive", value: teamsApprovalCard(outcome.approval, approvalLink()) };
		}
		return message(refusalText(outcome));
	}
	return { statusCode: 200, type: "application/vnd.microsoft.card.adaptive", value: teamsApprovalCard(outcome.approval, approvalLink()) };
}

// ------------------------------------------------------------------ Slack

export type SlackInteraction = {
	type?: string;
	team?: { id?: string };
	user?: { id?: string };
	response_url?: string;
	actions?: { action_id?: string; value?: string }[];
};

export type SlackOutcome = "decided" | "refused" | "ignored";

export async function handleSlackApprovalInteraction(payload: SlackInteraction, deps: SlackDeps = {}, now = new Date()): Promise<SlackOutcome> {
	if (payload.type !== "block_actions") return "ignored";
	const action = (payload.actions || []).find((a) => a.action_id === SLACK_APPROVE_ACTION || a.action_id === SLACK_REJECT_ACTION);
	if (!action || typeof action.value !== "string") return "ignored";
	const decision: Decision = action.action_id === SLACK_APPROVE_ACTION ? "approve" : "reject";
	const ephemeral = (text: string) => respondToSlackInteraction(payload.response_url, { response_type: "ephemeral", replace_original: false, text }, deps);

	const teamId = payload.team?.id;
	const slackUser = payload.user?.id;
	if (!teamId || !slackUser) return "ignored";
	const linked = await tenantsLinkedTo("slack", teamId);
	if (!linked.tenantIds.length) {
		await ephemeral(refusalText({ ok: false, reason: "not_linked" }));
		return "refused";
	}
	let email: string | null = null;
	for (const connection of linked.connections) {
		const token = decryptConnectionSecret(connection.secret).botToken;
		if (token) email = await slackUserEmail(token, slackUser, deps);
		if (email) break;
	}
	if (!email) {
		await ephemeral(refusalText({ ok: false, reason: "no_email_scope" }));
		return "refused";
	}
	const userId = await userByEmail(email);
	if (!userId) {
		await ephemeral(refusalText({ ok: false, reason: "unknown_user" }));
		return "refused";
	}
	const outcome = await decideApproval({ id: action.value, decision, userId, via: "slack", tenantIds: linked.tenantIds, approverEmail: email }, now);
	if (!outcome.ok) {
		await ephemeral(refusalText(outcome));
		return "refused";
	}
	await respondToSlackInteraction(payload.response_url, { replace_original: true, ...slackApprovalMessage(outcome.approval, approvalLink()) }, deps);
	return "decided";
}
