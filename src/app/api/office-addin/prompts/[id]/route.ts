import getMessage from "@/constants/messages";
import { withAddinAccess, type AddinCaller } from "@/lib/platform/office-addin/access";
import { isPromptId, promptForAddin } from "@/lib/platform/office-addin/prompts";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: Shield360 for Microsoft 365 — one published prompt.
//
// GET /api/office-addin/prompts/:id
//   The version this environment is pinned to (transports), else the latest
//   published one, with the {{variables}} it asks for. Recorded as a Prompt
//   Hub download from "office_addin".

async function GETHandler(_request: Request, caller: AddinCaller, context: { params?: { id?: string } }) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isPromptId(id)) return Response.json({ err: m.OFFICE_ADDIN_INVALID_FIELD("id") }, { status: 400 });
	const prompt = await promptForAddin(caller.databaseConfigId, id).catch(() => null);
	if (!prompt) return Response.json({ err: m.OFFICE_ADDIN_PROMPT_NOT_FOUND }, { status: 404 });
	return Response.json({ data: { prompt } });
}

export const GET = withResolvedParams(withAddinAccess("prompt.read", GETHandler));
