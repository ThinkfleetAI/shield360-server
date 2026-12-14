import prisma from "@/lib/prisma";
import { getCurrentUser } from "@/lib/session";
import { SERVER_EVENTS } from "@/constants/events";
import PostHogServer from "@/lib/posthog";
import asaw from "@/utils/asaw";
import { withDemoReadOnly } from "@/lib/demo/read-only";

async function handlePost() {
	const startTimestamp = Date.now();
	const [err, user] = await asaw(getCurrentUser());

	if (err || !user) {
		PostHogServer.fireEvent({
			event: SERVER_EVENTS.USER_ONBOARDING_COMPLETE_FAILURE,
			startTimestamp,
		});
		return Response.json("Unauthorized", {
			status: 401,
		});
	}

	await prisma.user.update({
		where: { id: user.id },
		data: { hasCompletedOnboarding: true },
	});

	PostHogServer.fireEvent({
		event: SERVER_EVENTS.USER_ONBOARDING_COMPLETE_SUCCESS,
		startTimestamp,
	});
	return Response.json({ success: true });
}

// SHIELD: demo — refused in the read-only demo organisation (lib/demo/read-only.ts).
export const POST = withDemoReadOnly(handlePost);
