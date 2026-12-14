import { BotAuthError, teamsBot, verifyBotRequest } from "@/lib/alerts/connections/teams/bot";
import { handleTeamsActivity, type TeamsActivity } from "@/lib/alerts/connections/teams/activity";
import { consoleLog } from "@/utils/log";
// SHIELD: Copilot integration — Approve/Reject on gateway approval cards.
import { handleTeamsApprovalInvoke, type TeamsInvoke } from "@/lib/platform/agent-gateway/approvals/chat";

export const dynamic = "force-dynamic";

// POST /api/alerting/teams/messages — the Shield360 bot's messaging endpoint,
// called by the Bot Framework for Microsoft Teams. There is no session: the
// request is accepted only with a Bot Framework token for this bot, verified
// against Microsoft's signing keys before anything in the body is used.

const MAX_BODY_BYTES = 256 * 1024;

export async function POST(request: Request) {
	const bot = teamsBot();
	if (!bot) return Response.json({ err: "Not found" }, { status: 404 });

	let activity: TeamsActivity;
	try {
		const text = await request.text();
		if (text.length > MAX_BODY_BYTES) return Response.json({ err: "Too large" }, { status: 413 });
		activity = JSON.parse(text) as TeamsActivity;
		if (!activity || typeof activity !== "object" || Array.isArray(activity)) throw new Error("not an object");
	} catch {
		return Response.json({ err: "Malformed activity" }, { status: 400 });
	}

	try {
		await verifyBotRequest(request.headers.get("authorization"), bot, activity);
	} catch (err) {
		if (err instanceof BotAuthError) return Response.json({ err: "Unauthorized" }, { status: 401 });
		consoleLog(`Teams bot: could not verify a request: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
		return Response.json({ err: "Unavailable" }, { status: 503 });
	}

	// SHIELD: an Adaptive Card Action.Execute is an invoke, answered in the response body.
	if (activity.type === "invoke") {
		try {
			return Response.json(await handleTeamsApprovalInvoke(activity as unknown as TeamsInvoke, bot), { status: 200 });
		} catch (err) {
			consoleLog(`Teams bot: invoke failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
			return Response.json({ statusCode: 500, type: "application/vnd.microsoft.error", value: { code: "InternalError", message: "Unavailable" } }, { status: 200 });
		}
	}

	try {
		await handleTeamsActivity(activity, bot);
	} catch (err) {
		// Teams retries on errors; a failure here is logged and answered, not repeated.
		consoleLog(`Teams bot: activity failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
	}
	return Response.json({}, { status: 200 });
}
