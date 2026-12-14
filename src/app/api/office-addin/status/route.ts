import getMessage from "@/constants/messages";
import { withAddinAccess, type AddinCaller } from "@/lib/platform/office-addin/access";
import { loadStatus } from "@/lib/platform/office-addin/status";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: Shield360 for Microsoft 365 — which AI tools are approved.
//
// GET /api/office-addin/status
//   The approved-model policy and the AI inventory's tools, models, apps,
//   agents and vendors with their status, the conditions and use case
//   recorded for them, and the kinds of data their approved AI requests
//   covered. No usage, people, machines or spend.

async function GETHandler(_request: Request, caller: AddinCaller) {
	try {
		return Response.json({ data: await loadStatus(caller.databaseConfigId) });
	} catch (err) {
		consoleLog(`Office add-in status could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withAddinAccess("inventory.read", GETHandler);
