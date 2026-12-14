import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { scanOptedInRepositories } from "@/lib/security/code/repo-scan";
import { runRuntimeScaForAll } from "@/lib/security/code/runtime-sca";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// POST /api/code-security/cron — SHIELD: code security, the daily match of
// every app's runtime packages (lib/security/code/runtime-sca.ts) and every
// opted-in repository's lock files (repo-scan.ts) against OSV.
// Cron-only. Safe to run twice: each target keeps its latest match only.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const runtime = await runRuntimeScaForAll();
	const repositories = await scanOptedInRepositories();
	return Response.json({ runtime, repositories });
}
