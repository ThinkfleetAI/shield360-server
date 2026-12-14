import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { withReportCaller } from "@/lib/reports/ai-spend-risk/caller";
import { readSchedule, saveSchedule } from "@/lib/reports/ai-spend-risk/schedule";

export const dynamic = "force-dynamic";

// SHIELD: the AI spend & risk report's monthly email for the caller's environment.
//   GET  whether it is on, its recipients and the month it covers next
//   PUT  { enabled, recipients }: organisation members' emails, at most 20

async function GETHandler(request: Request) {
	return withReportCaller(request, (caller) => readSchedule(caller, caller.canManage));
}

async function PUTHandler(request: Request) {
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	}
	return withReportCaller(request, (caller) => saveSchedule(caller, caller.userId, body));
}

export const GET = withRouteAccess("reports.read", GETHandler, { requireDbConfig: true });
// The schedule sends the organisation's figures by email: only the organisation role counts.
export const PUT = withRouteAccess("reports.manage", withAudit(PUTHandler), { organisationWide: true, requireDbConfig: true });
