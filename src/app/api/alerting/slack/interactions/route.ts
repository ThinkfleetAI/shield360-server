import { slackSigningSecret, verifySlackSignature } from "@/lib/alerts/connections/slack";
import { handleSlackApprovalInteraction, type SlackInteraction } from "@/lib/platform/agent-gateway/approvals/chat";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// POST /api/alerting/slack/interactions — the Shield360 Slack app's
// Interactivity Request URL: Approve/Reject on gateway approval cards.
//
// There is no session. A request is accepted only when it carries Slack's
// signature over this exact body with the app's signing secret, made in the
// last five minutes; nothing in the body is read before that. Without
// SLACK_SIGNING_SECRET the route does not exist.

const MAX_BODY_BYTES = 64 * 1024;

export async function POST(request: Request) {
	const secret = slackSigningSecret();
	if (!secret) return Response.json({ err: "Not found" }, { status: 404 });

	const body = await request.text();
	if (body.length > MAX_BODY_BYTES) return Response.json({ err: "Too large" }, { status: 413 });
	const signed = verifySlackSignature(secret, { timestamp: request.headers.get("x-slack-request-timestamp"), signature: request.headers.get("x-slack-signature") }, body);
	if (!signed) return Response.json({ err: "Unauthorized" }, { status: 401 });

	let payload: SlackInteraction;
	try {
		const raw = new URLSearchParams(body).get("payload");
		payload = JSON.parse(raw || "") as SlackInteraction;
		if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new Error("not an object");
	} catch {
		return Response.json({ err: "Malformed payload" }, { status: 400 });
	}

	try {
		await handleSlackApprovalInteraction(payload);
	} catch (err) {
		// Slack shows the person an error on anything but a quick 200; the
		// approval can still be decided in Shield360.
		consoleLog(`Slack interaction failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
	}
	return new Response(null, { status: 200 });
}
