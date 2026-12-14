import getMessage from "@/constants/messages";
import { isAddressOrCidr } from "@/lib/platform/edge/waf-settings";
import { environmentOf } from "@/lib/platform/response-rules/store";
import { appNameOf } from "@/lib/security/app-identity";
import { defendKey, NO_STORE, readCappedJson } from "@/lib/security/defend/http";
import { DEFEND_LIMITS, parseReport } from "@/lib/security/defend/settings";
import { actOnTrapHits, getDefendSettings, writeEvents } from "@/lib/security/defend/store";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: Defend — POST /api/defend/report { app, sdk, sdkVersion, events }:
// up to 100 events an app's Defend SDK saw (deny and challenge decisions,
// trap hits, failed sign-ins). Every field is checked; malformed JSON is a
// 400, a bad event a 400 naming it, and nothing is written. Kept: the client
// address, the path without its query, the method and reason codes; never a
// header, a body or a query string.
//
// Trap hits act at once: each client that hit a trap gets a response action
// (block by default, the environment's Defend settings), so Edge and every
// Defend instance enforce it within seconds (decisions refresh / feed), with
// the response rules' guardrails. Other events are stored for the AI Defense
// command center; the response rules' triggers count Edge traffic and are not
// extended here.

const PER_MINUTE = Number(process.env.SHIELD360_DEFEND_REPORT_PER_MINUTE) || 600;

export async function POST(request: Request) {
	const m = getMessage();
	const ctx = await defendKey(request, "report", PER_MINUTE);
	if (ctx.denied) return ctx.denied;
	const parsed = await readCappedJson(request, DEFEND_LIMITS.reportBytes);
	if (!parsed.ok) return Response.json({ err: parsed.status === 413 ? m.DEFEND_REPORT_TOO_LARGE : m.MALFORMED_INPUTS }, { status: parsed.status, headers: NO_STORE });
	const report = parseReport(parsed.body, isAddressOrCidr, appNameOf);
	if (!report.ok) return Response.json({ err: m.DEFEND_INVALID_FIELD(report.index === undefined ? report.error : `events[${report.index}].${report.error}`) }, { status: 400, headers: NO_STORE });
	try {
		const accepted = await writeEvents(ctx.tenantId, report);
		let traps: { ip: string; outcome: string }[] = [];
		if (report.events.some((e) => e.kind === "trap_hit")) {
			const env = await environmentOf(ctx.tenantId);
			if (env) traps = (await actOnTrapHits(env, report.events, await getDefendSettings(ctx.tenantId))).map((t) => ({ ip: t.ip, outcome: t.outcome }));
		}
		return Response.json({ accepted, traps: traps.map((t) => t.outcome) }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Defend report could not be recorded: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.DEFEND_REPORT_UNAVAILABLE }, { status: 503, headers: NO_STORE });
	}
}
