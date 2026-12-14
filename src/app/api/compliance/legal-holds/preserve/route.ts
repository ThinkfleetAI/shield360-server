import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { preserveDueHolds } from "@/lib/platform/compliance/legal-holds";
import { withDemoReadOnly } from "@/lib/demo/read-only";

export const dynamic = "force-dynamic";

// POST /api/compliance/legal-holds/preserve — the hourly job: copies what
// every active hold covers since its last run. Cron-only.

async function handlePost(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await preserveDueHolds());
}

// SHIELD: demo — refused in the read-only demo organisation (lib/demo/read-only.ts).
export const POST = withDemoReadOnly(handlePost);
