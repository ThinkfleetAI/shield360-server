import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { parseCriteria } from "@/lib/platform/compliance/ediscovery/criteria";
import { failed, refusal, resolveCase, type CaseContext } from "@/lib/platform/compliance/ediscovery/route";
import { runSearch } from "@/lib/platform/compliance/ediscovery/search";
import { searchSources } from "@/lib/platform/compliance/ediscovery/sources";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: eDiscovery — POST { query?, custodians?, from?, to?, sources?,
// sensitiveTypes?, holdIds? }: search a case's held records. Answers with the
// hit counts (by source and custodian) and a first page of hits; the search
// is recorded with the case and in the audit log (its id and the shape of
// the criteria, not the words searched for).

async function POSTHandler(request: Request, context: CaseContext) {
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [criteriaErr, criteria] = parseCriteria(parsed.data, searchSources().map((s) => s.id));
	if (criteriaErr || !criteria) return refusal(criteriaErr!);
	const [denied, actor, c] = await resolveCase(request, context);
	if (denied) return denied;
	const shape = {
		tenantId: c.databaseConfigId,
		hasQuery: !!criteria.tree,
		custodians: criteria.custodians.length,
		from: criteria.from ?? "",
		to: criteria.to ?? "",
		sources: criteria.sources.join(","),
		sensitiveTypes: criteria.sensitiveTypes.join(","),
		holds: criteria.holdIds.length,
	};
	try {
		const result = await runSearch(actor, c, criteria);
		await recordAuditEvent({
			action: "compliance.ediscovery.search",
			category: "access",
			targetType: "ediscovery_case",
			targetId: c.id,
			metadata: { ...shape, searchId: result.searchId, hits: result.total },
		});
		return Response.json({ data: result });
	} catch (err) {
		await recordAuditEvent({
			action: "compliance.ediscovery.search",
			category: "access",
			targetType: "ediscovery_case",
			targetId: c.id,
			metadata: { ...shape, outcome: "error" },
		}).catch(() => undefined);
		return failed("searching a case", err);
	}
}

export const POST = withResolvedParams(withRouteAccess("ediscovery.view", POSTHandler, { requireDbConfig: true }));
