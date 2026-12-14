import { NO_STORE } from "@/lib/platform/response-rules/http";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { badField, securityCaller } from "@/lib/security/automation/http";
import { DRILL_READ_DAYS, environmentTrend, riskChanges, TREND_DAYS } from "@/lib/security/risk/breakdown";
import { maskAddresses } from "@/lib/security/risk/evidence";
import { isEntityType } from "@/lib/security/risk/score";

export const dynamic = "force-dynamic";

// SHIELD: risk drill-down (Security → Respond → Risk) — GET the environment's
// risk over the last seven days ({ points, partial }: per day, how many
// entities were high and medium, the top score, items that arrived and aged
// out). With ?from=&to= (ISO, inside the last seven days, at most one week
// apart) it answers what changed in that window ({ changes, partial }): the
// items that arrived, the items that aged out and the entities that moved;
// add ?type=&key= for one entity. Bounded PostgreSQL reads only.

const DAY_MS = 86_400_000;

async function GETHandler(request: Request) {
	const params = new URL(request.url).searchParams;
	const fromRaw = params.get("from");
	const toRaw = params.get("to");
	const type = params.get("type");
	const key = params.get("key")?.trim() ?? null;
	if (type !== null && !isEntityType(type)) return badField("type");
	if (key !== null && (!type || !key || key.length > 200)) return badField("key");
	const now = new Date();
	let window: { from: Date; to: Date } | null = null;
	if (fromRaw !== null || toRaw !== null) {
		const from = new Date(fromRaw ?? "");
		const to = new Date(toRaw ?? "");
		if (Number.isNaN(from.getTime())) return badField("from");
		if (Number.isNaN(to.getTime()) || to <= from || to.getTime() > now.getTime() + 60_000 || from.getTime() < now.getTime() - (TREND_DAYS + 1) * DAY_MS || to.getTime() - from.getTime() > TREND_DAYS * DAY_MS) return badField("to");
		window = { from, to };
	}
	const [denied, caller] = await securityCaller(request);
	if (denied) return denied;
	const { readSignalsWithCap } = await import("@/lib/security/risk/store");
	const { signals, partial } = await readSignalsWithCap(caller.env, now, DRILL_READ_DAYS);
	if (!window) return Response.json({ points: environmentTrend(signals, now), partial }, { headers: NO_STORE });
	const changes = riskChanges(signals, window.from, window.to, type && isEntityType(type) ? type : null, key);
	if (!caller.canSeeAddresses) for (const i of [...changes.added, ...changes.agedOut]) i.title = maskAddresses(i.title);
	return Response.json({ changes, partial }, { headers: NO_STORE });
}

export const GET = withCurrentOrganisationPermission("policies.read", GETHandler);
