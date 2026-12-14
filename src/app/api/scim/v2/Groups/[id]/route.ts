import { withLicensedChange } from "@/lib/licensing/enforcement";
import { deleteGroup, getGroup, patchGroup, replaceGroup } from "@/lib/scim/groups";
import { scimRead, scimWrite } from "@/lib/scim/handler";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: SCIM 2.0 — one group of the token's organisation. Membership
// changes re-apply the group-to-role mapping to the people they touch.

type Params = { id: string };

export const GET = withResolvedParams(scimRead<Params>(async ({ caller, url, baseUrl }, params) => getGroup(caller.organisationId, params.id, url, baseUrl)));

export const PUT = withResolvedParams(withLicensedChange(
	scimWrite<Params>("scim.group.replace", async ({ caller, baseUrl }, body, params) => replaceGroup(caller.organisationId, params.id, body, baseUrl))
));

export const PATCH = withResolvedParams(withLicensedChange(
	scimWrite<Params>("scim.group.update", async ({ caller, baseUrl }, body, params) => patchGroup(caller.organisationId, params.id, body, baseUrl))
));

export const DELETE = withResolvedParams(withLicensedChange(
	scimWrite<Params>("scim.group.delete", async ({ caller }, _body, params) => deleteGroup(caller.organisationId, params.id), { body: false })
));
