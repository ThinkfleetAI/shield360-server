import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { alertError } from "@/lib/alerts/route";
import { alertScope } from "@/lib/alerts/scope";
import { clearSlackCookie, finishSlackInstall, slackApp, SlackInstallError } from "@/lib/alerts/connections/slack";
import { saveSlackConnection } from "@/lib/alerts/connections/store";
import { channelsPage } from "../shared";
import { withDemoReadOnly } from "@/lib/demo/read-only";

export const dynamic = "force-dynamic";

// GET /api/alerting/slack/callback — where Slack returns the admin after they
// approved the app. The install is kept for the organisation, and the admin is
// sent back to Alerts → Channels either way. Recorded in the audit log.

async function GETHandler(request: Request) {
	const app = slackApp();
	if (!app) return channelsPage({ slackError: getMessage().ALERT_SLACK_NOT_CONFIGURED }, clearSlackCookie);
	try {
		const scope = await alertScope(request);
		const install = await finishSlackInstall(request, app, scope.organisationId, scope.userId);
		const id = await saveSlackConnection(scope.organisationId, scope.userId, install);
		return channelsPage({ slackConnected: id }, clearSlackCookie);
	} catch (err) {
		if (err instanceof SlackInstallError) return channelsPage({ slackError: err.message }, clearSlackCookie);
		return alertError(err);
	}
}

// SHIELD: demo — refused in the read-only demo organisation, reads included: this handler changes something (lib/demo/read-only.ts).
export const GET = withAccessLog("alerts.slack.connect", withRouteAccess("alerts.manage", withDemoReadOnly(GETHandler, { allMethods: true })));
