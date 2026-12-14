import { isValidCronJobRequest } from "@/helpers/server/cron-auth";
import { runKnownCveImportForAll } from "@/lib/security/patch-feed/import-job";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// SHIELD: POST /api/security/virtual-patching/import — the daily import of
// public advisories (OSV.dev, CISA KEV, FIRST EPSS) behind Known CVEs
// (lib/security/patch-feed/import-run.ts). Cron-only: the middleware checks
// the header against CRON_JOB_ROUTES too, and this repeats it so the route is
// safe on its own. Does nothing unless SHIELD360_KNOWN_CVE_IMPORT is on.
// Answers counts only.

export async function POST(request: Request) {
	if (!isValidCronJobRequest(request)) return Response.json({ err: "Unauthorized" }, { status: 401 });
	return Response.json(await runKnownCveImportForAll());
}
