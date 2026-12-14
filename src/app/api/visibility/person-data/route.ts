import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { listExports, requestExport, runExport } from "@/lib/offboarding/export";
import { isValidPersonName, erasePerson } from "@/lib/offboarding/person";
import { personDataAdmin } from "@/lib/offboarding/person-access";
import { consoleLog } from "@/utils/log";
import { withDemoReadOnly } from "@/lib/demo/read-only";

export const dynamic = "force-dynamic";

// GET  /api/visibility/person-data?user=<name> — exports of this person's data.
// POST /api/visibility/person-data — { action: "export" | "erase", userName, confirm?, stopCollecting? }
//
// For answering a person's access or erasure request. Administrators who may
// change what is collected, in their current organisation only; every
// database of that organisation is searched and nothing outside it is read
// or deleted. Erasure is refused while a legal hold names the person, and is
// recorded in the audit log with row counts by table. It deletes the person's
// collection override (collection resumes at the organisation's level) unless
// stopCollecting is set, which keeps it at the lowest levels under a neutral
// name; the audit record says which.

export async function GET(request: Request) {
	const m = getMessage();
	const admin = await personDataAdmin(request);
	if (!admin) return Response.json({ err: m.PERSON_DATA_FORBIDDEN }, { status: 403 });
	const userName = new URL(request.url).searchParams.get("user") || "";
	if (!isValidPersonName(userName)) return Response.json({ err: m.PERSON_DATA_INVALID_NAME }, { status: 400 });
	return Response.json({ data: await listExports(admin.organisationId, "person", userName.trim()) });
}

async function handlePost(request: Request) {
	const m = getMessage();
	const admin = await personDataAdmin(request);
	if (!admin) return Response.json({ err: m.PERSON_DATA_FORBIDDEN }, { status: 403 });
	let body: { action?: unknown; userName?: unknown; confirm?: unknown; stopCollecting?: unknown };
	try {
		body = (await request.json()) || {};
	} catch {
		return Response.json({ err: m.OFFBOARDING_INVALID_JSON }, { status: 400 });
	}
	if (typeof body !== "object" || Array.isArray(body)) return Response.json({ err: m.OFFBOARDING_INVALID_JSON }, { status: 400 });
	if (!isValidPersonName(body.userName)) return Response.json({ err: m.PERSON_DATA_INVALID_NAME }, { status: 400 });
	const userName = (body.userName as string).trim();

	if (body.action === "export") {
		try {
			const { created, export: job } = await requestExport({
				organisationId: admin.organisationId,
				userId: admin.userId,
				kind: "person",
				subject: userName,
			});
			await recordAuditEvent({
				action: "person-data.export.request",
				category: "access",
				targetType: "person",
				targetId: userName,
				metadata: { exportId: job.id },
			});
			if (created) void runExport(job.id).catch((err) => consoleLog(`Export ${job.id}: ${String(err)}`));
			return Response.json({ data: job }, { status: created ? 202 : 200 });
		} catch (err) {
			consoleLog(`Person export not started: ${err instanceof Error ? err.message : String(err)}`);
			return Response.json({ err: m.PERSON_DATA_FAILED }, { status: 500 });
		}
	}

	if (body.action === "erase") {
		if (typeof body.confirm !== "string" || body.confirm.trim() !== userName) {
			return Response.json({ err: m.OFFBOARDING_CONFIRM_MISMATCH }, { status: 400 });
		}
		if (body.stopCollecting !== undefined && typeof body.stopCollecting !== "boolean") {
			return Response.json({ err: m.PERSON_DATA_INVALID_OPTION }, { status: 400 });
		}
		const stopCollecting = body.stopCollecting === true;
		try {
			const result = await erasePerson(admin.organisationId, userName, { stopCollecting, userId: admin.userId });
			if (result.status === "held") {
				await recordAuditEvent({
					action: "person-data.erase",
					targetType: "person",
					targetId: userName,
					metadata: { outcome: "denied", reason: "legal-hold", holds: result.holds.length },
				});
				return Response.json(
					{ err: m.PERSON_DATA_HELD(result.holds.map((h) => h.reference || h.name).join(", ")), holds: result.holds },
					{ status: 409 }
				);
			}
			const total = Object.values(result.deleted).reduce((a, b) => a + b, 0);
			await recordAuditEvent({
				action: "person-data.erase",
				targetType: "person",
				targetId: userName,
				metadata: {
					outcome: Object.keys(result.failed).length ? "error" : "success",
					rows: total,
					identities: result.identity.names.length + result.identity.emails.length,
					failedTables: Object.keys(result.failed).length,
					// Which path the person's collection took: override deleted
					// (collection resumes at the organisation's level) or kept at
					// the minimum under a neutral name.
					stopCollecting,
					collectionOverride: result.records?.collectionOverride.action ?? "failed",
					subscriptionSeats: result.records?.subscriptionSeats ?? 0,
					collectorDevices: result.records?.collectorDevices ?? 0,
					// SHIELD: AI inventory entries whose owner or notes named the person.
					aiInventoryRecords: result.records?.aiInventoryRecords ?? 0,
					// SHIELD: AI risks whose free text named the person.
					aiRisks: result.records?.aiRisks ?? 0,
					// SHIELD: AI analyst findings that named the person.
					analystFindings: result.records?.analystFindings ?? 0,
					// Per table, only where something went. Twenty entries at most
					// survive the audit record's size limit, so the counts are also
					// returned to the administrator in full.
					tables: Object.fromEntries(Object.entries(result.deleted).filter(([, n]) => n > 0).slice(0, 18)),
				},
			});
			return Response.json({ data: { ...result, total } }, { status: Object.keys(result.failed).length ? 207 : 200 });
		} catch (err) {
			consoleLog(`Person erasure failed: ${err instanceof Error ? err.message : String(err)}`);
			return Response.json({ err: m.PERSON_DATA_FAILED }, { status: 500 });
		}
	}

	return Response.json({ err: m.PERSON_DATA_FAILED }, { status: 400 });
}

// SHIELD: demo — refused in the read-only demo organisation (lib/demo/read-only.ts).
export const POST = withDemoReadOnly(handlePost);
