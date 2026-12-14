import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { isAssetKey } from "@/lib/platform/governance/inventory/keys";
import { assetOptions, findingOptions, getSystemTestingRecord, listSystems } from "@/lib/platform/governance/model-testing";
import { NO_STORE, failed, readContext } from "@/lib/platform/governance/model-testing/route";
import { userNames } from "@/lib/platform/governance/user-names";

export const dynamic = "force-dynamic";

// SHIELD: model testing and oversight (NAIC AI Risk Evaluation Supplement,
// Exhibit C 10–14 and Exhibit B 3j).
//
// GET /api/governance/model-testing
//   One row per AI system: every asset with a record and every in-scope AI
//   system of the inventory, with when it was last validated, when it is next
//   due and why, open material changes, the latest drift level and compliance
//   review, open regulatory actions and complaints; the counts; the
//   environment's default cadence.
// GET /api/governance/model-testing?asset=<key>
//   Everything recorded about one system, with the names of the people who
//   created, submitted and signed off its validations (none for an Auditor).
// &options=1, for someone who may change records: the inventory's assets and
//   the environment's findings, for the forms.
//
// Reads only, in the caller's own database config. Auditors may read it
// (lib/auditor/policy.ts).

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const asset = params.get("asset");
	if (asset !== null && !isAssetKey(asset)) return Response.json({ err: m.INVENTORY_INVALID_KEY }, { status: 400 });
	const ctx = await readContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const wantOptions = params.get("options") === "1" && ctx.canManage;
		const options = wantOptions ? await Promise.all([assetOptions(ctx.tenantId), findingOptions(ctx.tenantId)]).then(([assets, findings]) => ({ assets, findings })) : null;
		if (asset) {
			const system = await getSystemTestingRecord(ctx.tenantId, asset);
			const names = await userNames(
				system.validations.flatMap((v) => [v.createdByUserId, v.submittedByUserId, v.signedOffByUserId]),
				{ auditor: ctx.auditor }
			);
			return Response.json({ data: { system, names, canManage: ctx.canManage, userId: ctx.userId, options } }, { headers: NO_STORE });
		}
		const list = await listSystems(ctx.tenantId);
		return Response.json({ data: { ...list, canManage: ctx.canManage, options } }, { headers: NO_STORE });
	} catch (err) {
		return failed("the systems could not be read", err);
	}
}

export const GET = withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true });
