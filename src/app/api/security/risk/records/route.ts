import { NO_STORE } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, securityCaller } from "@/lib/security/automation/http";
import { DRILL_READ_DAYS, entityRecords, recordWindow } from "@/lib/security/risk/breakdown";
import { maskAddresses } from "@/lib/security/risk/evidence";
import { isEntityType, isRiskCategory, LOOKBACK_DAYS } from "@/lib/security/risk/score";

export const dynamic = "force-dynamic";

// SHIELD: risk drill-down (Security → Respond → Risk) — GET the records
// behind one entity's score: ?type=client_network|person|agent|app&key=…
// answers { records: { from, to, category, items, total }, partial }, the
// entity's alerts, automatic responses and cases newest first (at most
// DRILL_LIMITS.records), each with the detail page of its record. Optional
// ?factor= narrows to one factor and ?from=&to= (ISO, both or neither, inside
// the drill-down's read window, at most the lookback apart) to one chart
// bucket; without them the window is the lookback. Same access, environment
// and bounded PostgreSQL reads as the breakdown; alert titles show client
// networks, not addresses, unless the viewer may see addresses.

const DAY_MS = 86_400_000;

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	const type = params.get("type");
	const key = params.get("key")?.trim() ?? "";
	const factor = params.get("factor");
	const fromRaw = params.get("from");
	const toRaw = params.get("to");
	if (!isEntityType(type)) return badField("type");
	if (!key || key.length > 200) return badField("key");
	if (factor !== null && !isRiskCategory(factor)) return badField("factor");
	const now = new Date();
	let window = recordWindow(now);
	if (fromRaw !== null || toRaw !== null) {
		const from = new Date(fromRaw ?? "");
		const to = new Date(toRaw ?? "");
		if (fromRaw === null || Number.isNaN(from.getTime()) || from.getTime() < now.getTime() - DRILL_READ_DAYS * DAY_MS) return badField("from");
		if (toRaw === null || Number.isNaN(to.getTime()) || to <= from || to.getTime() > now.getTime() + 60_000 || to.getTime() - from.getTime() > LOOKBACK_DAYS * DAY_MS) return badField("to");
		window = { from, to };
	}
	const [denied, caller] = await securityCaller(request);
	if (denied) return denied;
	const { readSignalsWithCap } = await import("@/lib/security/risk/store");
	const { signals, partial } = await readSignalsWithCap(caller.env, now, DRILL_READ_DAYS);
	const records = entityRecords(signals, type, key, now, { ...window, category: factor !== null && isRiskCategory(factor) ? factor : null });
	if (!caller.canSeeAddresses) for (const i of records.items) i.title = maskAddresses(i.title);
	return Response.json({ records, partial }, { headers: NO_STORE });
}

export const GET = withCurrentOrganisationPermission("policies.read", GETHandler);
