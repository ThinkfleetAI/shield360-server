import { scimRead } from "@/lib/scim/handler";
import { listResponse, schemas } from "@/lib/scim/protocol";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: SCIM 2.0 discovery — the User and Group schemas.
export const GET = withResolvedParams(scimRead(async ({ baseUrl }) => {
	const list = schemas(baseUrl);
	return listResponse(list, list.length, 1);
}));
