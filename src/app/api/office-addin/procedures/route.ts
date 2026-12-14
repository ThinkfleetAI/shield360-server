import { withAddinAccess, type AddinCaller } from "@/lib/platform/office-addin/access";
import { procedures } from "@/lib/platform/office-addin/contexts";

export const dynamic = "force-dynamic";

// SHIELD: Shield360 for Microsoft 365 — procedure checklists.
//
// GET /api/office-addin/procedures
//   The environment's active Context hub entries tagged "procedure", each as
//   a name, a description and its steps (one per list item or line). There
//   is no playbook engine yet; the checklist is what the add-in shows, and
//   "Request approval" files an AI request (/api/office-addin/intake).

async function GETHandler(_request: Request, caller: AddinCaller) {
	return Response.json({ data: { procedures: await procedures(caller.databaseConfigId) } });
}

export const GET = withAddinAccess("context.read", GETHandler);
