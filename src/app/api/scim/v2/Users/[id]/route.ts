import { withLicensedChange } from "@/lib/licensing/enforcement";
import { scimRead, scimWrite } from "@/lib/scim/handler";
import { deleteUser, getUser, patchUser, replaceUser } from "@/lib/scim/users";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: SCIM 2.0 — one user of the token's organisation. Deactivating
// (active false) or deleting removes the membership, revokes the person's API
// keys for the organisation and ends their sessions.

type Params = { id: string };

export const GET = withResolvedParams(scimRead<Params>(async ({ caller, baseUrl }, params) => getUser(caller.organisationId, params.id, baseUrl)));

export const PUT = withResolvedParams(withLicensedChange(
	scimWrite<Params>("scim.user.replace", async ({ caller, baseUrl }, body, params) => replaceUser(caller.organisationId, params.id, body, baseUrl))
));

export const PATCH = withResolvedParams(withLicensedChange(
	scimWrite<Params>("scim.user.update", async ({ caller, baseUrl }, body, params) => patchUser(caller.organisationId, params.id, body, baseUrl))
));

export const DELETE = withResolvedParams(withLicensedChange(
	scimWrite<Params>("scim.user.delete", async ({ caller }, _body, params) => deleteUser(caller.organisationId, params.id), { body: false })
));
