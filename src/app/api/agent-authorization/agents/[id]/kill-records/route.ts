import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { killRecordExport, killRecords } from "@/lib/platform/agent-authorization/kill-record";
import { peopleOf } from "@/lib/platform/agent-authorization/overview";
import { ID, NO_STORE, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: the kill switch's record (lib/platform/agent-authorization/kill-record.ts).
// GET /api/agent-authorization/agents/:id/kill-records           this agent's stops and restarts,
//     each checked against the environment's chain.
// GET /api/agent-authorization/agents/:id/kill-records?export=1  the environment's whole chain
//     with its public keys, for an examiner (a download).

type Context = { params: { id: string } };

async function GETHandler(request: Request, { params }: Context) {
	const m = getMessage();
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	if (new URL(request.url).searchParams.get("export") === "1") {
		const body = await killRecordExport(ctx.tenantId);
		await recordAuditEvent({ action: "agent_authorization.kill_record_export", category: "access", targetType: "agent_kill_record", targetId: ctx.tenantId, metadata: { tenantId: ctx.tenantId, records: body.total } });
		return new Response(JSON.stringify(body, null, 2), {
			headers: { ...NO_STORE, "Content-Type": "application/json", "Content-Disposition": `attachment; filename="agent-kill-record-${new Date().toISOString().slice(0, 10)}.json"` },
		});
	}
	const result = await killRecords(ctx.tenantId, params.id);
	const people = await peopleOf(ctx.tenantId, result.records.map((r) => r.actorUserId));
	return Response.json({ data: { ...result, people } }, { headers: NO_STORE });
}

export const GET = withResolvedParams(withRouteAccess("agent_authorization.read", GETHandler, { requireDbConfig: true }));
