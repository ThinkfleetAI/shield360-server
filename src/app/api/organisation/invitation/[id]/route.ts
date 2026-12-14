import {
	acceptInvitation,
	declineInvitation,
	cancelInvitation,
} from "@/lib/organisation";
import asaw from "@/utils/asaw";
import { isPlanLimitError, planLimitResponse } from "@/lib/billing/limits";
import { withDemoReadOnly } from "@/lib/demo/read-only";

// Accept invitation
async function handlePost(
	request: Request,
	{ params }: { params: Promise<{ id: string }> }
) {
	const { id } = await params;

	const [err, res] = await asaw(acceptInvitation(id));

	// SHIELD: plans — the organisation is over its hosted plan's seats.
	if (isPlanLimitError(err)) return planLimitResponse(err);
	if (err)
		return Response.json(err, {
			status: 400,
		});

	return Response.json(res);
}

// Decline or cancel invitation
async function handleDelete(
	request: Request,
	{ params }: { params: Promise<{ id: string }> }
) {
	const { id } = await params;
	const url = new URL(request.url);
	const isCancel = url.searchParams.get("cancel") === "true";

	const [err, res] = await asaw(
		isCancel ? cancelInvitation(id) : declineInvitation(id)
	);

	if (err)
		return Response.json(err, {
			status: 400,
		});

	return Response.json(res);
}

// SHIELD: demo — refused in the read-only demo organisation (lib/demo/read-only.ts).
export const POST = withDemoReadOnly(handlePost);
export const DELETE = withDemoReadOnly(handleDelete);
