import { withRouteAccess } from "@/lib/access/route-access";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { costDrillDown } from "@/lib/platform/spend/cost-drill-down";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: entity cost guardrails — the deep cost drill-down API: total AI
// spend and breakdowns by app, person, model and agent.

async function GETHandler(request: Request) {
	const [err, session] = await requireCollectorSession();
	if (err) return err;
	const url = new URL(request.url);
	const period = url.searchParams.get("period") === "yearly" ? "yearly" : "monthly";
	const zone = url.searchParams.get("zone") || "UTC";
	try {
		const data = await costDrillDown(session.databaseConfigId, period as "monthly" | "yearly", zone);
		return Response.json({ data }, { headers: { "Cache-Control": "private, no-store" } });
	} catch (error) {
		consoleLog(`Cost drill-down failed: ${error instanceof Error ? error.message.slice(0, 300) : "error"}`);
		return Response.json({ err: "The cost drill-down could not be read. Try again in a moment." }, { status: 500 });
	}
}

export const GET = withRouteAccess("costs.read", GETHandler);
