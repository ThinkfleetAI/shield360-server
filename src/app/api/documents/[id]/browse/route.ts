import { withAccessLog } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { listFolder, searchDocuments } from "@/lib/platform/agent-gateway/documents";
import { documentSource } from "@/lib/platform/connectors/documents/source";
import { adminContext } from "../../../agent-access/shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// GET /api/documents/:id/browse?folder=&q= — an administrator browsing a
// document connector through its admin connection, to pick the folders an
// agent may read or the files to link to a context. Names and ids only; no
// file content.

async function GETHandler(request: Request, { params }: { params: { id: string } }) {
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	const source = await documentSource(ctx.tenantId, decodeURIComponent(params.id));
	if (!source) return Response.json({ err: "Document source not found." }, { status: 404 });
	const search = new URL(request.url).searchParams;
	const q = search.get("q")?.trim();
	const folder = search.get("folder") || undefined;
	try {
		const items = q ? await searchDocuments(source, [], q) : await listFolder(source, [], folder);
		return Response.json({ data: items.slice(0, 200) });
	} catch (error) {
		return Response.json({ err: (error as Error).message }, { status: 502 });
	}
}

export const GET = withResolvedParams(withAccessLog(
	"documents.browse",
	withCurrentOrganisationPermission("agent_access:read", GETHandler),
	(_body, context) => ({ targetType: "document-source", targetId: context?.params?.id })
));
