import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { deletePrompt } from "@/lib/platform/prompt";
import { withResolvedParams } from "@/lib/next/route-params";

async function DELETEHandler(_: Request, context: { params: { id: string } }) {
	const { id } = context.params;
	const [err, res] = await deletePrompt(id);
	if (err) {
		return Response.json(err, {
			status: 400,
		});
	}

	return Response.json(res);
}

export const DELETE = withResolvedParams(withAudit(withCurrentOrganisationPermission("prompt:delete", DELETEHandler)));
