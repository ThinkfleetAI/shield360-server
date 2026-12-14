import getMessage from "@/constants/messages";
import { redeemConnectCode, removeTeamsTeam, saveTeamsConnection } from "@/lib/alerts/connections/store";
import { checkServiceUrl, replyToActivity, teamName, type BotDeps, type TeamsBot } from "./bot";

// What the bot does with what Teams sends it. Every activity reaching here has
// been verified as the Bot Framework's (route.ts), so its team and tenant are
// Microsoft's word, not the sender's.
//
//   added to a team      says hello, and how to link the team
//   "link ABCD-EFGH"     links the team to the organisation that made the code
//   removed from a team  forgets the team, switching off channels that used it
//
// Nothing else is acted on. The bot never reads channel messages: Teams only
// sends it messages that @mention it.

type Member = { id?: string };

export type TeamsActivity = {
	type?: string;
	id?: string;
	channelId?: string;
	serviceUrl?: string;
	text?: string;
	action?: string;
	recipient?: Member;
	conversation?: { id?: string; conversationType?: string; tenantId?: string };
	channelData?: { team?: { id?: string; name?: string }; tenant?: { id?: string }; eventType?: string };
	membersAdded?: Member[];
	membersRemoved?: Member[];
};

export type ActivityOutcome = "welcomed" | "linked" | "link-refused" | "not-in-team" | "removed" | "help" | "ignored";

/** The command text of a message: mentions of the bot removed, whitespace collapsed. */
export function commandText(text: string | undefined): string {
	return (text || "")
		.replace(/<at>[^<]*<\/at>/gi, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/&nbsp;/g, " ")
		.replace(/\s+/g, " ")
		.trim();
}

const LINK = /^link\s+([A-Za-z0-9][A-Za-z0-9 -]{6,14})$/i;

export async function handleTeamsActivity(activity: TeamsActivity, bot: TeamsBot, deps: BotDeps = {}, now = new Date()): Promise<ActivityOutcome> {
	const m = getMessage();
	const serviceUrl = checkServiceUrl(activity.serviceUrl);
	if (!serviceUrl || activity.channelId !== "msteams") return "ignored";
	const botId = activity.recipient?.id;
	const team = activity.channelData?.team;
	const conversationId = activity.conversation?.id;
	const reply = (text: string) =>
		conversationId ? replyToActivity(bot, { serviceUrl: activity.serviceUrl!, conversationId, activityId: activity.id }, text, deps) : Promise.resolve();

	if (activity.type === "conversationUpdate" || activity.type === "installationUpdate") {
		const removed =
			activity.channelData?.eventType === "teamDeleted" ||
			activity.action === "remove" ||
			(!!botId && (activity.membersRemoved || []).some((member) => member.id === botId));
		if (removed && team?.id) {
			await removeTeamsTeam(team.id);
			return "removed";
		}
		const added = activity.action === "add" || (!!botId && (activity.membersAdded || []).some((member) => member.id === botId));
		if (added && team?.id) {
			await reply(m.ALERT_TEAMS_BOT_WELCOME);
			return "welcomed";
		}
		return "ignored";
	}

	if (activity.type !== "message") return "ignored";
	const command = commandText(activity.text);
	const link = LINK.exec(command);
	if (!link) {
		await reply(m.ALERT_TEAMS_BOT_HELP);
		return "help";
	}
	// Linking is per team, from one of its channels, never from a personal chat.
	const tenantId = activity.channelData?.tenant?.id || activity.conversation?.tenantId;
	if (!team?.id || activity.conversation?.conversationType !== "channel" || !tenantId) {
		await reply(m.ALERT_TEAMS_BOT_NOT_IN_TEAM);
		return "not-in-team";
	}
	const redeemed = await redeemConnectCode(link[1], now);
	if (!redeemed) {
		await reply(m.ALERT_TEAMS_BOT_BAD_CODE);
		return "link-refused";
	}
	const name = team.name || (await teamName(bot, serviceUrl, team.id, deps)) || m.ALERT_TEAMS_UNNAMED_TEAM;
	await saveTeamsConnection(redeemed.organisationId, redeemed.userId, { teamId: team.id, teamName: name, serviceUrl, tenantId });
	await reply(m.ALERT_TEAMS_BOT_LINKED(name));
	return "linked";
}
