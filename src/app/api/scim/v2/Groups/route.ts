import { withLicensedChange } from "@/lib/licensing/enforcement";
import { createGroup, listGroups } from "@/lib/scim/groups";
import { scimRead, scimWrite } from "@/lib/scim/handler";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: SCIM 2.0 Groups. A group's name is matched against the
// organisation's group-to-role mapping.
//
// GET  /api/scim/v2/Groups[?filter=displayName eq "Security"&excludedAttributes=members]
// POST /api/scim/v2/Groups

export const GET = withResolvedParams(scimRead(async ({ caller, url, baseUrl }) => listGroups(caller.organisationId, url, baseUrl)));

export const POST = withResolvedParams(withLicensedChange(
	scimWrite("scim.group.create", async ({ caller, baseUrl }, body) => createGroup(caller.organisationId, body, baseUrl))
));
