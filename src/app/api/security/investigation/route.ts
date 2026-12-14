import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { NO_STORE, responseCaller } from "@/lib/platform/response-rules/http";
import { investigationAccessOf } from "@/lib/security/investigation/access";
import { readInvestigation } from "@/lib/security/investigation/read";
import { parseInvestigationParams } from "@/lib/security/investigation/shared";
import { composeInvestigation } from "@/lib/security/investigation/timeline";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// GET /api/security/investigation?(case|ip|network|host|user|agent)=…[&from=<ISO>&to=<ISO>]
//
// SHIELD: investigation — one subject (a case, a client address or network,
// a host, a signed-in user, an agent) over a window of at most 12 hours (the
// last hour by default; a case's own window around it), in the caller's
// current environment: one timeline across Edge, the app, the OS and host,
// sign-ins and AI agents, the verdict, the replay and what to do next. Needs
// the runtime-protection view, like the live views; a case needs the case
// read permission, as on the case's page; a full address or a
// user may be looked up only by someone who may see full addresses, an agent
// only by someone who may read agents, a host only by someone who may read
// the host agent. Nothing in the request names an environment. Every read is
// bounded (lib/security/investigation/read.ts) and recorded as data access.
// Addresses are masked unless the viewer may see them, and always on a case.

async function GETHandler(request: Request) {
	const m = getMessage();
	const parsed = parseInvestigationParams(new URL(request.url).searchParams, Date.now());
	if (!parsed.ok) return Response.json({ err: m.INV_INVALID_FIELD(parsed.field), field: parsed.field }, { status: 400, headers: NO_STORE });
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	try {
		const { can, caseRead } = await investigationAccessOf(request);
		const { kind } = parsed.subject;
		if (kind === "case" && !caseRead) return Response.json({ err: m.INV_CASES_DENIED }, { status: 403, headers: NO_STORE });
		if ((kind === "ip" || kind === "user") && !can.clientIps) return Response.json({ err: m.INV_SUBJECT_HIDDEN }, { status: 403, headers: NO_STORE });
		if (kind === "agent" && !can.agents) return Response.json({ err: m.SLV_AGENTS_DENIED }, { status: 403, headers: NO_STORE });
		if (kind === "host" && !can.hosts) return Response.json({ err: m.INV_HOSTS_DENIED }, { status: 403, headers: NO_STORE });
		const result = await readInvestigation(caller.env.databaseConfigId, parsed.subject, parsed.window, { hosts: can.hosts, agents: can.agents, clientIps: can.clientIps, act: can.act });
		if (!result.ok) return Response.json({ err: m.INV_NOT_FOUND }, { status: 404, headers: NO_STORE });
		return Response.json({ data: composeInvestigation(result.raw, can) }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Investigation failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.INV_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withAccessLog("security.investigation.read", withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true }));
