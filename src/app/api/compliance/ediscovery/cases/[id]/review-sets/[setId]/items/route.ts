import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { BUILT_IN_TAGS } from "@/lib/platform/compliance/ediscovery/cases";
import { ID_PATTERN } from "@/lib/platform/compliance/ediscovery/criteria";
import { addHits, openReviewSet, parseReviewChange, REVIEW_SET_MAX_ITEMS, reviewItems } from "@/lib/platform/compliance/ediscovery/review";
import { failed, paramsOf, refusal, resolveCase, type CaseContext } from "@/lib/platform/compliance/ediscovery/route";
import { recordedCriteria, searchHits } from "@/lib/platform/compliance/ediscovery/search";
import prisma from "@/lib/prisma";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: eDiscovery — a review set's items.
//
// POST  { searchId } — add every hit of a search recorded in this case. The
//   search's own criteria are run again here; nothing the caller lists is
//   trusted as a hit.
// PATCH { itemIds, add?, remove?, note? } — tag items and add a note. Tags
//   are the built-in ones (responsive, not_responsive, privileged) and the
//   case's own. Recorded in the audit log (ids and tags, never the note).

async function POSTHandler(request: Request, context: CaseContext) {
	const parsed = await parseJsonBody<{ searchId?: unknown }>(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const searchId = parsed.data?.searchId;
	if (typeof searchId !== "string" || !ID_PATTERN.test(searchId)) return refusal("search_not_found");
	const [denied, , c] = await resolveCase(request, context);
	if (denied) return denied;
	const set = await openReviewSet(c, (await paramsOf(context)).setId);
	if (!set) return refusal("set_not_found");
	try {
		const search = await prisma.ediscoverySearch.findFirst({ where: { id: searchId, caseId: c.id } });
		if (!search) return refusal("search_not_found");
		const criteria = recordedCriteria(search.criteria);
		if (!criteria) return refusal("search_unreadable");
		const hits = await searchHits(c, criteria, REVIEW_SET_MAX_ITEMS);
		const [err, result] = await addHits(c, set, hits, search.id);
		return err ? refusal(err) : Response.json({ data: result });
	} catch (err) {
		return failed("adding to a review set", err);
	}
}

async function PATCHHandler(request: Request, context: CaseContext) {
	const parsed = await parseJsonBody(request, getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [denied, actor, c] = await resolveCase(request, context);
	if (denied) return denied;
	const [changeErr, change] = parseReviewChange(parsed.data, [...BUILT_IN_TAGS, ...c.customTags]);
	if (changeErr || !change) return refusal(changeErr!);
	const set = await openReviewSet(c, (await paramsOf(context)).setId);
	if (!set) return refusal("set_not_found");
	try {
		const [err, result] = await reviewItems(actor, c, set, change);
		return err ? refusal(err) : Response.json({ data: result });
	} catch (err) {
		return failed("tagging review items", err);
	}
}

export const POST = withResolvedParams(withRouteAccess("ediscovery.manage", withAudit(POSTHandler), { requireDbConfig: true }));
export const PATCH = withResolvedParams(withRouteAccess("ediscovery.review", withAudit(PATCHHandler), { requireDbConfig: true }));
