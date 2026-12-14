import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { organisationOfConfig } from "@/lib/audit/record";
import { appBaseUrl } from "@/lib/alerts/channels/format";
import { sendToChannel, type SendResult } from "@/lib/alerts/channels/send";
import type { ChannelConfig } from "@/lib/alerts/channels/types";
import { findConnection } from "@/lib/alerts/connections/store";
import { decryptConnectionSecret, postSlackMessage } from "@/lib/alerts/connections/slack";
import { postToTeamsChannel, teamsBot, type TeamsBot } from "@/lib/alerts/connections/teams/bot";
import { consoleLog } from "@/utils/log";
import { slackApprovalMessage, teamsApprovalActivity } from "./cards";
import type { ApprovalView } from "./requests";

// SHIELD: Copilot integration — telling people an approval is waiting.
//
// Through the alert channels the rule names, using the alert connectors as
// they are:
//
//   Teams, through the Shield360 bot   an Adaptive Card with Approve/Reject
//   Slack, through the Shield360 app   Block Kit with Approve/Reject
//   anything else (a Teams Workflows   the alert message, with a link to decide
//   webhook, a Slack webhook, email,   in Shield360 — webhooks cannot carry
//   a signed webhook, PagerDuty)       buttons back to Shield360
//
// Posting never holds up the agent's answer for long and never fails it: the
// approval exists either way and can be decided in Shield360.

export type NotifyDeps = {
	teamsBot?: TeamsBot | null;
	fetchImpl?: typeof fetch;
	now?: () => Date;
};

export function approvalLink(env: Record<string, string | undefined> = process.env): string | null {
	const base = appBaseUrl(env);
	return base ? `${base}/agent-access` : null;
}

async function postOne(
	channel: { id: string; organisationId: string; type: string; config: unknown; secret: string | null },
	approval: ApprovalView,
	deps: NotifyDeps
): Promise<SendResult> {
	const link = approvalLink();
	const config = (channel.config || {}) as ChannelConfig;
	if (channel.type === "teams" && config.connectionId && config.channelId) {
		const connection = await findConnection(channel.organisationId, config.connectionId);
		const where = connection?.provider === "teams" ? decryptConnectionSecret(connection.secret) : {};
		const bot = deps.teamsBot !== undefined ? deps.teamsBot : teamsBot();
		if (!where.serviceUrl || !where.tenantId || !bot) return { ok: false, permanent: true, error: getMessage().ALERT_DELIVERY_TEAMS_DISCONNECTED };
		return postToTeamsChannel(bot, { serviceUrl: where.serviceUrl, tenantId: where.tenantId, channelId: config.channelId }, teamsApprovalActivity(approval, link), {
			fetchImpl: deps.fetchImpl,
		});
	}
	if (channel.type === "slack" && config.connectionId && config.channelId) {
		const connection = await findConnection(channel.organisationId, config.connectionId);
		const token = connection?.provider === "slack" ? decryptConnectionSecret(connection.secret).botToken : undefined;
		if (!token) return { ok: false, permanent: true, error: getMessage().ALERT_DELIVERY_SLACK_DISCONNECTED };
		return postSlackMessage(token, config.channelId, slackApprovalMessage(approval, link), { fetchImpl: deps.fetchImpl });
	}
	// Webhooks and email: the alert message, linking to Shield360 to decide.
	const m = getMessage();
	const now = deps.now ? deps.now() : new Date();
	return sendToChannel(
		channel,
		{
			deliveryId: `approval-${approval.id}`,
			alertId: approval.id,
			kind: "gateway_approval",
			severity: "warning",
			status: "firing",
			action: "fire",
			title: m.GATEWAY_APPROVAL_CARD_TITLE,
			body: m.GATEWAY_APPROVAL_CARD_INTRO(approval.agentName, approval.tool),
			url: link,
			firedAt: now.toISOString(),
			occurrences: 1,
			attributes: { tool: approval.tool, agent: approval.agentName, expiresAt: approval.expiresAt.toISOString() },
		},
		{ fetchImpl: deps.fetchImpl, now: deps.now }
	);
}

/** Posts the approval to each channel. Returns how many took it. */
export async function notifyApproval(tenantId: string, channelIds: string[], approval: ApprovalView, deps: NotifyDeps = {}): Promise<number> {
	if (!channelIds.length) return 0;
	const organisationId = await organisationOfConfig(tenantId).catch(() => undefined);
	if (!organisationId) return 0;
	// Only the organisation's own, enabled channels — whatever ids the rule holds.
	const channels = await prisma.alertChannel.findMany({ where: { organisationId, id: { in: channelIds }, enabled: true } });
	let delivered = 0;
	for (const channel of channels) {
		try {
			const result = await postOne(channel, approval, deps);
			if (result.ok) delivered += 1;
			else consoleLog(`approval card not posted to channel ${channel.id}: ${result.error || "error"}`);
		} catch (err) {
			consoleLog(`approval card not posted to channel ${channel.id}: ${err instanceof Error ? err.name : "error"}`);
		}
	}
	return delivered;
}
