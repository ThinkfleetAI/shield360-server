import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { alertError } from "@/lib/alerts/route";
import { alertScope } from "@/lib/alerts/scope";
import { slackApp, startSlackInstall } from "@/lib/alerts/connections/slack";
import { channelsPage } from "../shared";
import { withDemoReadOnly } from "@/lib/demo/read-only";

export const dynamic = "force-dynamic";

// GET /api/alerting/slack/install — "Add to Slack": sends the admin to Slack to
// approve the Shield360 app for a workspace, with a cookie the callback checks.

async function GETHandler(request: Request) {
	const app = slackApp();
	if (!app) return channelsPage({ slackError: getMessage().ALERT_SLACK_NOT_CONFIGURED });
	try {
		const scope = await alertScope(request);
		const { location, cookie } = startSlackInstall(app, scope.organisationId, scope.userId);
		return new Response(null, { status: 302, headers: { Location: location, "Set-Cookie": cookie, "Cache-Control": "no-store" } });
	} catch (err) {
		return alertError(err);
	}
}

// SHIELD: demo — refused in the read-only demo organisation, reads included: this handler changes something (lib/demo/read-only.ts).
export const GET = withRouteAccess("alerts.manage", withDemoReadOnly(GETHandler, { allMethods: true }));
