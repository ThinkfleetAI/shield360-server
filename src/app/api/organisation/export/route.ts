import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { listExports, requestExport, runExport } from "@/lib/offboarding/export";
import { currentOrganisationOwner } from "@/lib/offboarding/ownership";
import { consoleLog } from "@/utils/log";
import { withDemoReadOnly } from "@/lib/demo/read-only";

export const dynamic = "force-dynamic";

// GET  /api/organisation/export — the current organisation's exports.
// POST /api/organisation/export — start a full export of it.
//
// The organisation's owner only, and only ever their current organisation:
// no id is read from the request. Allowed while the organisation is closing —
// exporting is exactly what somebody leaving needs to do.

export async function GET() {
	const owner = await currentOrganisationOwner();
	if (!owner) return Response.json({ err: getMessage().OFFBOARDING_OWNER_ONLY }, { status: 403 });
	return Response.json({ data: await listExports(owner.organisationId, "organisation") });
}

async function handlePost() {
	const m = getMessage();
	const owner = await currentOrganisationOwner();
	if (!owner) return Response.json({ err: m.OFFBOARDING_OWNER_ONLY }, { status: 403 });
	try {
		const { created, export: job } = await requestExport({
			organisationId: owner.organisationId,
			userId: owner.userId,
			kind: "organisation",
		});
		await recordAuditEvent({
			action: "organisation.export.request",
			category: "access",
			targetType: "organisation",
			targetId: owner.organisationId,
			metadata: { exportId: job.id, created },
		});
		// Started here so a small organisation's export is ready in moments;
		// the scheduled job picks it up if this process goes away first.
		if (created) void runExport(job.id).catch((err) => consoleLog(`Export ${job.id}: ${String(err)}`));
		return Response.json({ data: job }, { status: created ? 202 : 200 });
	} catch (err) {
		consoleLog(`Export not started: ${err instanceof Error ? err.message : String(err)}`);
		return Response.json({ err: m.OFFBOARDING_EXPORT_FAILED }, { status: 500 });
	}
}

// SHIELD: demo — refused in the read-only demo organisation (lib/demo/read-only.ts).
export const POST = withDemoReadOnly(handlePost);
