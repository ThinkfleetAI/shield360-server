import getMessage from "@/constants/messages";
import { withAddinAccess, type AddinCaller } from "@/lib/platform/office-addin/access";
import { listPrompts } from "@/lib/platform/office-addin/prompts";

export const dynamic = "force-dynamic";

// SHIELD: Shield360 for Microsoft 365 — the Prompt Hub's published prompts.
//
// GET /api/office-addin/prompts
//   Names and latest published versions of the environment's prompts, for
//   people to insert or copy into Copilot or any other assistant.

async function GETHandler(_request: Request, caller: AddinCaller) {
	const prompts = await listPrompts(caller.databaseConfigId);
	if (!prompts) return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	return Response.json({ data: { prompts } });
}

export const GET = withAddinAccess("prompt.read", GETHandler);
