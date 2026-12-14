import { withLicensedChange } from "@/lib/licensing/enforcement";
import { scimRead, scimWrite } from "@/lib/scim/handler";
import { createUser, listUsers } from "@/lib/scim/users";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: SCIM 2.0 Users. Authenticated by the organisation's SCIM token
// (lib/scim/handler.ts), never a session or an API key.
//
// GET  /api/scim/v2/Users[?filter=userName eq "a@b.com"&startIndex=1&count=100]
// POST /api/scim/v2/Users

export const GET = withResolvedParams(scimRead(async ({ caller, url, baseUrl }) => listUsers(caller.organisationId, url, baseUrl)));

export const POST = withResolvedParams(withLicensedChange(
	scimWrite("scim.user.create", async ({ caller, baseUrl }, body) => createUser(caller.organisationId, body, baseUrl))
));
