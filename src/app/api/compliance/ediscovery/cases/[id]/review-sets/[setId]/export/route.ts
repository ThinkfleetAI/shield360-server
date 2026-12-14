import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { BUILT_IN_TAGS } from "@/lib/platform/compliance/ediscovery/cases";
import { exportReviewSet, parseExportFilter } from "@/lib/platform/compliance/ediscovery/export";
import { openReviewSet } from "@/lib/platform/compliance/ediscovery/review";
import { failed, paramsOf, refusal, resolveCase, type CaseContext } from "@/lib/platform/compliance/ediscovery/route";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: eDiscovery — POST { tags? }: export a review set (all of it, or the
// items carrying any of the tags) as a ZIP of items.ndjson, items.csv and
// manifest.json with SHA-256 hashes and the chain of custody. The export is
// recorded with the case and in the audit log, with its manifest's hash.

async function POSTHandler(request: Request, context: CaseContext) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [denied, actor, c] = await resolveCase(request, context);
	if (denied) return denied;
	const set = await openReviewSet(c, (await paramsOf(context)).setId);
	if (!set) return refusal("set_not_found");
	const filter = parseExportFilter(parsed.data, [...BUILT_IN_TAGS, ...c.customTags]);
	if (!filter) return refusal("bad_tag");
	try {
		const built = await exportReviewSet(actor, c, set, filter);
		await recordAuditEvent({
			action: "compliance.ediscovery.export",
			category: "access",
			targetType: "ediscovery_review_set",
			targetId: set.id,
			metadata: {
				tenantId: c.databaseConfigId,
				caseId: c.id,
				exportId: built.exportId,
				items: built.itemCount,
				missing: built.missing,
				tags: filter.tags.join(","),
				manifestSha256: built.manifestSha256,
			},
		});
		return new Response(new Uint8Array(built.zip), {
			headers: {
				"Content-Type": "application/zip",
				"Content-Disposition": `attachment; filename="shield360-ediscovery_${set.id}_${built.exportId}.zip"`,
				"Cache-Control": "no-store",
				"X-Manifest-SHA256": built.manifestSha256,
			},
		});
	} catch (err) {
		await recordAuditEvent({
			action: "compliance.ediscovery.export",
			category: "access",
			targetType: "ediscovery_review_set",
			targetId: set.id,
			metadata: { tenantId: c.databaseConfigId, caseId: c.id, outcome: "error" },
		}).catch(() => undefined);
		return failed("exporting a review set", err);
	}
}

export const POST = withResolvedParams(withRouteAccess("ediscovery.export", POSTHandler, { requireDbConfig: true }));
