import prisma from "@/lib/prisma";
import { getChatHealth } from "@/lib/platform/chat/health";
import { platformChatConfig } from "@/lib/platform/chat/litellm";
import { withDemoReadOnly } from "@/lib/demo/read-only";
import { isValidCronJobRequest } from "@/helpers/server/cron-auth";

/**
 * POST /api/chat/health — the scheduled check that Rex's model answers.
 *
 * Probes the configured model for every data source that has one, plus the
 * platform gateway when this deployment runs one, and logs each that does
 * not answer with the provider's own words. Authentication is enforced in
 * middleware against CRON_JOB_ROUTES with CRON_JOB_SECRET, and again below
 * with the same isValidCronJobRequest (never a hard-coded "true").
 */

export const dynamic = "force-dynamic";

const runningLock = { active: false };

async function handlePost(request: Request) {
	// SHIELD: security — checked here as well as in middleware: the job probes
	// every tenant's model and answers with every tenant's failures, so the
	// cron secret is required even if a request reaches it some other way.
	if (!isValidCronJobRequest(request)) {
		return Response.json({ success: false, error: "forbidden" }, { status: 403 });
	}
	if (runningLock.active) {
		return Response.json({ success: false, reason: "already_running" }, { status: 202 });
	}
	runningLock.active = true;

	const failures: Array<{ databaseConfigId: string; provider: string; model: string; error?: string }> = [];
	let checked = 0;
	try {
		const configs = await prisma.databaseConfig.findMany({
			select: { id: true },
			orderBy: { createdAt: "asc" },
		});
		for (const { id } of configs) {
			try {
				const health = await getChatHealth(id, { force: true });
				if (!health) continue;
				checked += 1;
				if (!health.ok) {
					failures.push({ databaseConfigId: id, provider: health.provider, model: health.model, error: health.error });
				}
			} catch (error) {
				failures.push({
					databaseConfigId: id,
					provider: "?",
					model: "?",
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}

		if (platformChatConfig()) {
			// The platform gateway serves every tenant without a config of its
			// own; checked once, under no tenant.
			const health = await getChatHealth(undefined, { force: true });
			if (health) {
				checked += 1;
				if (!health.ok) failures.push({ databaseConfigId: "platform", provider: health.provider, model: health.model, error: health.error });
			}
		}

		for (const failure of failures) {
			console.error(
				`[chat-health] Rex's model is not answering for ${failure.databaseConfigId}: ${failure.provider}/${failure.model} — ${failure.error}`
			);
		}
		return Response.json({ success: true, checked, failed: failures.length, failures });
	} catch (e) {
		console.error("[chat-health] check failed", e);
		return Response.json({ success: false, error: "check_failed" }, { status: 500 });
	} finally {
		runningLock.active = false;
	}
}

// SHIELD: demo — refused in the read-only demo organisation (lib/demo/read-only.ts).
export const POST = withDemoReadOnly(handlePost, { ai: true });
