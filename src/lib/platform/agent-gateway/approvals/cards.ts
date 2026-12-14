import getMessage from "@/constants/messages";
import type { ApprovalView } from "./requests";
import { oneLine } from "./text";

// SHIELD: Copilot integration — what an approval looks like in Teams and
// Slack. Pure: an approval in, a message body out.
//
// Teams: an Adaptive Card (1.4) with Action.Execute buttons (Universal
// Actions), so the bot answers the click with the card replaced by the
// decision. Slack: Block Kit with two buttons; the interaction replaces the
// message through its response_url.
//
// Everything an agent or a person typed (agent name, tool, argument names
// and values, a rejection reason) is shown literally, on one line, so it
// cannot format the card or pose as part of it:
//   - Teams: in TextRuns of a RichTextBlock, which Adaptive Cards never read
//     as markdown;
//   - Slack: entity-escaped (& < >) so it cannot mention or link, and argument
//     names and values in code spans, where * _ ~ are not formatting.
// When a value was clipped or fields were left out the card says so, and it
// always shows a fingerprint of the exact arguments the approval is bound to.

export const TEAMS_APPROVAL_VERB = "shield360.approval";
export const SLACK_APPROVE_ACTION = "shield360_approval_approve";
export const SLACK_REJECT_ACTION = "shield360_approval_reject";

/** Room for the argument lines in one Slack section (the limit is 3000). */
const SLACK_ARGS_BUDGET = 2800;

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);
const literal = (value: string, max: number) => clip(oneLine(value || ""), max);

/** Slack mrkdwn: only &, < and > are special to Slack's parser outside formatting. */
export function slackEscape(value: string): string {
	return oneLine(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** A value in a Slack code span: escaped, and a backtick cannot close the span early. */
export function slackCode(value: string): string {
	if (!value) return "—";
	return `\`${slackEscape(value).replace(/`/g, "ˋ")}\``;
}

function statusLine(approval: ApprovalView): string {
	const m = getMessage();
	switch (approval.status) {
		case "approved":
		case "used":
			return m.GATEWAY_APPROVAL_CARD_APPROVED;
		case "rejected":
			return approval.reason ? m.GATEWAY_APPROVAL_CARD_REJECTED_WITH_REASON(literal(approval.reason, 500)) : m.GATEWAY_APPROVAL_CARD_REJECTED;
		case "expired":
			return m.GATEWAY_APPROVAL_CARD_EXPIRED;
		default:
			return m.GATEWAY_APPROVAL_CARD_WAITING(approval.expiresAt.toISOString());
	}
}

/** Whether every argument is on the card in full. */
export function shownInFull(approval: Pick<ApprovalView, "summary" | "omittedFields">, hiddenOnCard = 0): boolean {
	return !approval.omittedFields && !hiddenOnCard && approval.summary.every((item) => !item.truncated);
}

// ------------------------------------------------------------------ Teams

type Run = { type: "TextRun"; text: string; weight?: "Bolder"; italic?: boolean; isSubtle?: boolean; color?: string; fontType?: string };

const run = (text: string, style: Omit<Run, "type" | "text"> = {}): Run => ({ type: "TextRun", text, ...style });
const rich = (...inlines: Run[]) => ({ type: "RichTextBlock", inlines });

function teamsField(title: string, value: string, truncated = false) {
	const m = getMessage();
	const inlines = [run(`${title}: `, { weight: "Bolder" }), run(value || "—")];
	if (truncated) inlines.push(run(` ${m.GATEWAY_APPROVAL_CARD_VALUE_TRUNCATED}`, { italic: true, color: "Attention" }));
	return rich(...inlines);
}

/** The Adaptive Card itself (no activity wrapper). */
export function teamsApprovalCard(approval: ApprovalView, link: string | null): Record<string, unknown> {
	const m = getMessage();
	const open = approval.status === "pending";
	const actions: Record<string, unknown>[] = open
		? [
				{ type: "Action.Execute", title: m.GATEWAY_APPROVAL_APPROVE, verb: TEAMS_APPROVAL_VERB, style: "positive", data: { approvalId: approval.id, decision: "approve" } },
				{ type: "Action.Execute", title: m.GATEWAY_APPROVAL_REJECT, verb: TEAMS_APPROVAL_VERB, style: "destructive", data: { approvalId: approval.id, decision: "reject" } },
			]
		: [];
	if (link) actions.push({ type: "Action.OpenUrl", title: m.GATEWAY_APPROVAL_OPEN, url: link });
	const agent = literal(approval.agentName, 120);
	const tool = literal(approval.tool, 160);
	const body: Record<string, unknown>[] = [
		{ type: "TextBlock", text: m.GATEWAY_APPROVAL_CARD_TITLE, weight: "Bolder", size: "Medium", wrap: true },
		rich(run(m.GATEWAY_APPROVAL_CARD_INTRO(agent, tool))),
		teamsField(m.GATEWAY_APPROVAL_CARD_AGENT, agent),
		teamsField(m.GATEWAY_APPROVAL_CARD_TOOL, tool),
		...approval.summary.map((item) => teamsField(literal(item.name, 64), literal(item.value, 200), !!item.truncated)),
	];
	if (!approval.summary.length && !approval.omittedFields) body.push(rich(run(m.GATEWAY_APPROVAL_CARD_NO_ARGUMENTS, { isSubtle: true })));
	if (approval.omittedFields) body.push(rich(run(m.GATEWAY_APPROVAL_CARD_MORE_FIELDS(approval.omittedFields), { italic: true, color: "Attention" })));
	if (!shownInFull(approval)) body.push(rich(run(m.GATEWAY_APPROVAL_CARD_INCOMPLETE, { weight: "Bolder", color: "Attention" })));
	if (approval.argsFingerprint) body.push(rich(run(m.GATEWAY_APPROVAL_CARD_FINGERPRINT(approval.argsFingerprint), { isSubtle: true, fontType: "Monospace" })));
	body.push(rich(run(statusLine(approval), open ? { isSubtle: true } : { weight: "Bolder" })));
	return {
		$schema: "http://adaptivecards.io/schemas/adaptive-card.json",
		type: "AdaptiveCard",
		version: "1.4",
		body,
		...(actions.length ? { actions } : {}),
	};
}

/** The bot activity that starts a channel thread with the card. */
export function teamsApprovalActivity(approval: ApprovalView, link: string | null): Record<string, unknown> {
	return {
		type: "message",
		summary: getMessage().GATEWAY_APPROVAL_CARD_TITLE,
		attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", contentUrl: null, content: teamsApprovalCard(approval, link) }],
	};
}

// ------------------------------------------------------------------ Slack

/** The argument lines that fit in one section, and how many did not. */
function slackArgumentLines(approval: ApprovalView): { lines: string[]; hidden: number } {
	const m = getMessage();
	const lines: string[] = [];
	let used = 0;
	let hidden = 0;
	for (const item of approval.summary) {
		const marker = item.truncated ? ` _${slackEscape(m.GATEWAY_APPROVAL_CARD_VALUE_TRUNCATED)}_` : "";
		const line = `• ${slackCode(literal(item.name, 64))}: ${slackCode(literal(item.value, 200))}${marker}`;
		if (hidden || used + line.length + 1 > SLACK_ARGS_BUDGET) {
			hidden++;
			continue;
		}
		lines.push(line);
		used += line.length + 1;
	}
	return { lines, hidden };
}

/** chat.postMessage body (without the channel) for Slack. */
export function slackApprovalMessage(approval: ApprovalView, link: string | null): Record<string, unknown> {
	const m = getMessage();
	const agent = literal(approval.agentName, 120);
	const tool = literal(approval.tool, 160);
	const { lines, hidden } = slackArgumentLines(approval);
	const notShown = approval.omittedFields + hidden;
	if (!approval.summary.length && !notShown) lines.push(`_${slackEscape(m.GATEWAY_APPROVAL_CARD_NO_ARGUMENTS)}_`);
	if (notShown) lines.push(`_${slackEscape(m.GATEWAY_APPROVAL_CARD_MORE_FIELDS(notShown))}_`);

	const blocks: Record<string, unknown>[] = [
		{ type: "header", text: { type: "plain_text", text: clip(m.GATEWAY_APPROVAL_CARD_TITLE, 150) } },
		{
			type: "section",
			text: { type: "mrkdwn", text: `*${slackEscape(m.GATEWAY_APPROVAL_CARD_AGENT)}:* ${slackCode(agent)}\n*${slackEscape(m.GATEWAY_APPROVAL_CARD_TOOL)}:* ${slackCode(tool)}` },
		},
		{ type: "section", text: { type: "mrkdwn", text: lines.join("\n") } },
	];
	if (!shownInFull(approval, hidden)) blocks.push({ type: "section", text: { type: "mrkdwn", text: `*${slackEscape(m.GATEWAY_APPROVAL_CARD_INCOMPLETE)}*` } });
	const context = [approval.argsFingerprint ? slackEscape(m.GATEWAY_APPROVAL_CARD_FINGERPRINT(approval.argsFingerprint)) : "", clip(slackEscape(statusLine(approval)), 600)].filter(Boolean);
	blocks.push({ type: "context", elements: context.map((text) => ({ type: "mrkdwn", text })) });
	const elements: Record<string, unknown>[] = [];
	if (approval.status === "pending") {
		elements.push(
			{ type: "button", action_id: SLACK_APPROVE_ACTION, style: "primary", text: { type: "plain_text", text: m.GATEWAY_APPROVAL_APPROVE }, value: approval.id },
			{ type: "button", action_id: SLACK_REJECT_ACTION, style: "danger", text: { type: "plain_text", text: m.GATEWAY_APPROVAL_REJECT }, value: approval.id }
		);
	}
	if (link) elements.push({ type: "button", action_id: "shield360_approval_open", text: { type: "plain_text", text: m.GATEWAY_APPROVAL_OPEN }, url: link });
	if (elements.length) blocks.push({ type: "actions", elements });
	return { text: slackEscape(m.GATEWAY_APPROVAL_CARD_INTRO(agent, tool)), blocks };
}
