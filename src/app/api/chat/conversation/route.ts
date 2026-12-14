import {
	getConversations,
	createConversation,
} from "@/lib/platform/chat/conversation";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { NextRequest } from "next/server";
import { withDemoReadOnly } from "@/lib/demo/read-only";

export async function GET(request: NextRequest) {
	const [authErr, auth] = await resolveRequestAuth(request);
	if (authErr || !auth) {
		return Response.json("Unauthorized", { status: 401 });
	}

	const { data, err } = await getConversations(auth.databaseConfigId);

	if (err) {
		return Response.json(err, { status: 400 });
	}

	return Response.json({ data });
}

async function handlePost(request: NextRequest) {
	const [authErr, auth] = await resolveRequestAuth(request);
	if (authErr || !auth) {
		return Response.json("Unauthorized", { status: 401 });
	}

	const body = await request.json();

	const { data, err } = await createConversation(
		body.title || "",
		body.provider || "",
		body.model || "",
		undefined,
		auth.databaseConfigId
	);

	if (err) {
		return Response.json(err, { status: 400 });
	}

	return Response.json({ data });
}

// SHIELD: demo — refused in the read-only demo organisation (lib/demo/read-only.ts).
export const POST = withDemoReadOnly(handlePost);
