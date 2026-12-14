import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { badRequest, readJsonObject, withCustomerCaller } from "@/lib/platform/end-customers/route";
import { changedSettings, getEndCustomerSettings, parseEndCustomerSettings, saveEndCustomerSettings } from "@/lib/platform/end-customers/settings";

export const dynamic = "force-dynamic";

// SHIELD: cost per end customer — the organisation's settings:
//   hashTenantIds        store tenant ids as keyed hashes too (user ids always are)
//   costShareThreshold   flag a customer whose AI cost passes this share of revenue
// GET reads; PUT changes and is audited with the names of what changed.

async function GETHandler(request: Request) {
	return withCustomerCaller(request, async (caller) => {
		const { settings, updatedAt } = await getEndCustomerSettings(caller.organisationId);
		return { settings, updatedAt };
	});
}

async function PUTHandler(request: Request) {
	const [bad, body] = await readJsonObject(request);
	if (bad) return bad;
	return withCustomerCaller(request, async (caller) => {
		const { settings: before } = await getEndCustomerSettings(caller.organisationId);
		const parsed = parseEndCustomerSettings(body, before);
		if (!parsed.ok) throw badRequest(getMessage().END_CUSTOMERS_INVALID_SETTING(parsed.field));
		const changed = changedSettings(before, parsed.settings);
		if (changed.length) {
			await saveEndCustomerSettings(caller.organisationId, parsed.settings, caller.userId);
			await recordAuditEvent({
				action: "costs.customers.settings.update",
				targetType: "organisation",
				targetId: caller.organisationId,
				metadata: { changed: changed.join(","), hashTenantIds: parsed.settings.hashTenantIds, costShareThreshold: parsed.settings.costShareThreshold },
			}).catch(() => undefined);
		}
		return { settings: parsed.settings, changed };
	});
}

export const GET = withRouteAccess("costs.read", GETHandler);
export const PUT = withRouteAccess("costs.manage", withAudit(PUTHandler), { organisationWide: true });
