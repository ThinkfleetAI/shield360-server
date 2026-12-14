import { getServerSession } from "next-auth/next";
import { authOptions } from "@/app/auth";
import { getCurrentUser } from "@/lib/session";
import getMessage from "@/constants/messages";
import { usesBase316 } from "@/lib/base316/config";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { withDemoReadOnly } from "@/lib/demo/read-only";

// POST /api/organisation/base316-sync — SHIELD: plans. Adds the signed-in
// person to the Shield360 organisations whose Base316 tenant lists them, when
// the membership webhook did not (lib/base316/membership-sync.ts). Reachable
// before onboarding is complete: it is how somebody who accepted an invitation
// gets out of onboarding. Acts only on the caller, with their own session.

const PER_HOUR = 30;

async function handlePost() {
	const m = getMessage();
	if (!usesBase316()) return Response.json({ outcomes: [] });
	const user = await getCurrentUser().catch(() => null);
	if (!user?.id || !user.email) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
	const session = (await getServerSession(authOptions).catch(() => null)) as { base316Token?: string } | null;
	if (!session?.base316Token) return Response.json({ outcomes: [] });

	const limit = await getLimiter().consume(`base316-sync:${user.id}`, PER_HOUR, 60 * 60 * 1000);
	if (!limit.allowed) return Response.json({ outcomes: [] });

	const { syncOwnMemberships } = await import("@/lib/base316/membership-sync");
	const outcomes = await syncOwnMemberships({ id: user.id, email: user.email }, session.base316Token).catch(() => []);
	return Response.json({ outcomes });
}

// Refused in the read-only demo organisation, as completing onboarding is.
export const POST = withDemoReadOnly(handlePost);
