import getMessage from "@/constants/messages";
import { organisationOfConfig } from "@/lib/audit/record";
import { hostCaller, json, readBody } from "@/lib/platform/host-agent/http";
import { parseReport } from "@/lib/platform/host-agent/model";
import { liveFanOutDeps, respondToDetections } from "@/lib/platform/host-agent/respond";
import { correlate } from "@/lib/platform/host-agent/correlate";
import { getHostSettings, hostOf, ingestReport, recordCorrelations } from "@/lib/platform/host-agent/store";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/host-agent/report — a host's detections (labels and
// metadata, never a command line or file contents) and the outcomes of the
// actions it ran. Repeats are ignored (the agent resends what it could not
// deliver). New detections are answered at once: a decoy port touched is a
// trap hit for AI Defense, and an attacker's address is blocked everywhere
// when the organization's host settings allow it (respond.ts). A detection
// tied to a web process is first joined to the client and Edge request that
// triggered it (correlate.ts), which then joins that client's attack chain
// and, when allowed, is blocked at Edge through the fast path.

const MAX_BODY = 512 * 1024;
const PER_MINUTE = 240;

export async function POST(request: Request) {
	const m = getMessage();
	const caller = await hostCaller(request);
	if (caller instanceof Response) return caller;
	const limit = await getLimiter().consume(`host-agent-report:${caller.id}`, PER_MINUTE, 60_000);
	if (!limit.allowed) return json({ err: m.HA_RATE_LIMITED }, 429, { "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) });
	const read = await readBody(request, MAX_BODY);
	if (!read.ok) return json({ err: m.HA_MALFORMED }, read.status);
	const now = new Date();
	const report = parseReport(read.body, now);
	if (!report) return json({ err: m.HA_MALFORMED }, 400);
	try {
		const host = await hostOf(caller);
		const created = await ingestReport(host, report, now);
		let blocked = 0;
		if (created.length) {
			const found = await correlate(host.databaseConfigId, created);
			if (found.size) await recordCorrelations(host.id, found);
			const joined = created.map((d) => ({ ...d, client: found.get(d.id)?.client ?? null }));
			const organisationId = await organisationOfConfig(caller.databaseConfigId);
			if (organisationId) blocked = (await respondToDetections(host, organisationId, joined, await getHostSettings(organisationId), liveFanOutDeps)).blocked;
		}
		return json({ accepted: created.length, dropped: report.dropped, blocked });
	} catch (err) {
		consoleLog(`host agent report failed: ${err instanceof Error ? err.name : "error"}`);
		return json({ err: m.OPERATION_FAILED }, 500);
	}
}
