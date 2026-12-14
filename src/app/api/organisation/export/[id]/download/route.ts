import { Readable } from "node:stream";

import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { downloadableExport, recordDownload } from "@/lib/offboarding/export";
import { currentOrganisationMember, isOrganisationOwner } from "@/lib/offboarding/ownership";
import { PERSON_DATA_PERMISSION } from "@/lib/offboarding/person-access";
import { archiveDownload } from "@/lib/offboarding/storage";
import { consoleLog } from "@/utils/log";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET /api/organisation/export/:id/download — the archive.
//
// An organisation export is its owner's alone; a person export is for
// whoever may export a person's data. Either way the export must belong to
// the caller's current organisation, be ready and not have expired. Every
// download is in the audit log, written before any bytes or links are handed
// over. With S3 storage the answer is a redirect to a URL signed for five
// minutes; the link is never logged.

async function GETRoute(_request: Request, { params }: { params: Promise<{ id: string }> | { id: string } }) {
	const m = getMessage();
	const { id } = await params;
	const member = await currentOrganisationMember();
	if (!member) return Response.json({ err: m.OFFBOARDING_OWNER_ONLY }, { status: 403 });

	const found = await downloadableExport(member.organisationId, String(id || ""));
	if (!found) return Response.json({ err: m.OFFBOARDING_EXPORT_NOT_FOUND }, { status: 404 });

	const allowed =
		found.row.kind === "person"
			? // SHIELD: project roles — a person export spans the organisation.
				await (await import("@/lib/rbac/permissions")).hasOrganisationWidePermission(PERSON_DATA_PERMISSION)
			: await isOrganisationOwner(member.organisationId, member.userId);
	if (!allowed) {
		await recordAuditEvent({
			action: "organisation.export.download",
			category: "access",
			targetType: "export",
			targetId: found.row.id,
			metadata: { outcome: "denied", kind: found.row.kind },
		});
		return Response.json({ err: found.row.kind === "person" ? m.PERSON_DATA_FORBIDDEN : m.OFFBOARDING_OWNER_ONLY }, { status: 403 });
	}

	await recordDownload(found.row.id);
	await recordAuditEvent({
		action: "organisation.export.download",
		category: "access",
		targetType: found.row.kind === "person" ? "person" : "export",
		targetId: found.row.kind === "person" ? found.row.subject || found.row.id : found.row.id,
		metadata: { exportId: found.row.id, kind: found.row.kind },
	});
	const day = found.row.createdAt.toISOString().slice(0, 10);
	const filename = `shield360-${found.row.kind}-export_${day}_${found.row.id}.tar.gz`;
	let located;
	try {
		located = await archiveDownload(found.key, filename);
	} catch (err) {
		consoleLog(`Export ${found.row.id} download not available: ${err instanceof Error ? err.message : String(err)}`);
		return Response.json({ err: m.OFFBOARDING_EXPORT_UNAVAILABLE }, { status: 503 });
	}
	if (!located) return Response.json({ err: m.OFFBOARDING_EXPORT_NOT_FOUND }, { status: 404 });
	if (located.kind === "redirect") {
		return new Response(null, {
			status: 302,
			headers: { Location: located.url, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
		});
	}
	// Local archives are encrypted at rest; this is the decrypted archive.
	const stream = Readable.toWeb(located.open()) as unknown as ReadableStream;
	return new Response(stream, {
		headers: {
			"Content-Type": "application/gzip",
			"Content-Disposition": `attachment; filename="${filename}"`,
			"Cache-Control": "no-store",
			...(found.row.sizeBytes !== null ? { "Content-Length": String(found.row.sizeBytes) } : {}),
		},
	});
}

// SHIELD: Next.js 15 — params arrive as a promise (lib/next/route-params.ts).
export const GET = withResolvedParams(GETRoute);
