import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { deleteImportBatch, importCompletions } from "@/lib/platform/governance/ais-program/store";
import { parseCompletionsCsv } from "@/lib/platform/governance/ais-program/training-import";
import { AIS_LIMITS } from "@/lib/platform/governance/ais-program/types";
import { AIS_MANAGE_ACCESS, NO_STORE, ROUTE_OPTIONS, actorOf, answer, badRequest, readObjectBody, refused, routeId, viewerOf } from "@/lib/platform/governance/ais-program/routes";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: NAIC AIS Program — training completions.
//
// POST   .../training/<id>/completions  { csv }   import completions from a learning system's CSV
//        (training-import.ts says which columns); rows already recorded are skipped, rows that
//        cannot be read are reported back by line and not stored.
// DELETE .../training/<id>/completions?batch=<import id>   undo one import
//
// Needs Maintain the Statement of Applicability, from the organisation role.
// The audit record carries counts, never the names or emails imported.

type Context = { params?: Record<string, string> | Promise<Record<string, string>> };

async function POSTHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = await routeId(context);
	if (!id) return badRequest(m.AIS_TRAINING_NOT_FOUND);
	const [bad, body] = await readObjectBody(request);
	if (bad) return bad;
	if (typeof body.csv !== "string") return badRequest(m.AIS_IMPORT_INVALID);
	const [invalid, parsed] = parseCompletionsCsv(body.csv);
	if (invalid || !parsed) return badRequest(invalid || m.MALFORMED_INPUTS);
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("completion import", async () => {
		const [refusal, result] = await importCompletions(viewer.organisationId, id, parsed.rows, actorOf(viewer));
		if (refusal || !result) return refused(refusal!);
		await recordAuditEvent({
			action: "ais_program.training.import",
			category: "change",
			targetType: "ais_training_programme",
			targetId: id,
			metadata: { organisationId: viewer.organisationId, batchId: result.batchId, imported: result.imported, alreadyRecorded: result.alreadyRecorded, skipped: parsed.problems.length },
		}).catch(() => undefined);
		return Response.json(
			{
				data: {
					...result,
					duplicatesInFile: parsed.duplicatesInFile,
					problems: parsed.problems.slice(0, AIS_LIMITS.importErrorsShown),
					problemCount: parsed.problems.length,
				},
			},
			{ headers: NO_STORE }
		);
	});
}

async function DELETEHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = await routeId(context);
	if (!id) return badRequest(m.AIS_TRAINING_NOT_FOUND);
	const batch = new URL(request.url).searchParams.get("batch") ?? "";
	if (!/^[0-9a-f-]{36}$/.test(batch)) return badRequest(m.AIS_IMPORT_NOT_FOUND);
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("completion import undo", async () => {
		const [refusal, result] = await deleteImportBatch(viewer.organisationId, id, batch);
		if (refusal || !result) return refused(refusal!);
		return Response.json({ data: result }, { headers: NO_STORE });
	});
}

export const POST = withResolvedParams(withAudit(withRouteAccess(AIS_MANAGE_ACCESS, POSTHandler, ROUTE_OPTIONS)));
export const DELETE = withResolvedParams(withAudit(withRouteAccess(AIS_MANAGE_ACCESS, DELETEHandler, ROUTE_OPTIONS)));
