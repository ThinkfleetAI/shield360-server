import { scimRead } from "@/lib/scim/handler";
import { listResponse, resourceTypes } from "@/lib/scim/protocol";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: SCIM 2.0 discovery — the resource types (User, Group).
export const GET = withResolvedParams(scimRead(async ({ baseUrl }) => {
	const types = resourceTypes(baseUrl);
	return listResponse(types, types.length, 1);
}));
