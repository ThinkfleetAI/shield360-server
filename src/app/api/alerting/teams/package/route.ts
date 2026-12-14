import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { teamsBot } from "@/lib/alerts/connections/teams/bot";
import { teamsAppPackage } from "@/lib/alerts/connections/teams/package";

export const dynamic = "force-dynamic";

// GET /api/alerting/teams/package — the Teams app package (manifest and icons)
// to upload to Teams, naming this deployment's bot. It carries no secret.

async function GETHandler() {
	const bot = teamsBot();
	if (!bot) return Response.json({ err: getMessage().ALERT_TEAMS_NOT_CONFIGURED }, { status: 409 });
	return new Response(new Uint8Array(teamsAppPackage(bot)), {
		status: 200,
		headers: {
			"Content-Type": "application/zip",
			"Content-Disposition": 'attachment; filename="shield360-teams.zip"',
			"Cache-Control": "no-store",
		},
	});
}

export const GET = withRouteAccess("alerts.manage", GETHandler);
