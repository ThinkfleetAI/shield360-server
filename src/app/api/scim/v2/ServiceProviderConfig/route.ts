import { scimRead } from "@/lib/scim/handler";
import { scimJson, serviceProviderConfig } from "@/lib/scim/protocol";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: SCIM 2.0 discovery — what this server supports.
export const GET = withResolvedParams(scimRead(async ({ baseUrl }) => scimJson(serviceProviderConfig(baseUrl))));
