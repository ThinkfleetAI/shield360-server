import { resolveRequestAuth } from "@/helpers/server/auth";
import { saveQueryAsWidget } from "@/lib/platform/chat/save-widget";
import { NextRequest } from "next/server";
// SHIELD: audited, and refused while a self-hosted licence is read-only.
import { withAudit } from "@/lib/audit/route";

async function POSTHandler(request: NextRequest) {
	const [authErr, auth] = await resolveRequestAuth(request);
	if (authErr || !auth) {
		return Response.json("Unauthorized", { status: 401 });
	}

	const body = await request.json();
	const { title, description, type, query, properties, boardId } = body;

	if (!title || !type || !query) {
		return Response.json("Missing required fields: title, type, query", {
			status: 400,
		});
	}

	const result = await saveQueryAsWidget({
		title,
		description,
		type,
		query,
		properties,
		boardId,
	});

	if (result.err) {
		return Response.json({ err: result.err }, { status: 400 });
	}

	return Response.json(result);
}

// SHIELD: audited; refused while a self-hosted licence is read-only (withAudit).
export const POST = withAudit(POSTHandler);
