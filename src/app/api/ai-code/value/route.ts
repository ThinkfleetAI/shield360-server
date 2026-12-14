import { withRouteAccess } from "@/lib/access/route-access";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { summariseAiCode, windowFrom } from "@/lib/platform/ai-code/queries";
import { readAiCodeSettings } from "@/lib/platform/ai-code/settings";
import { aiCodeNetValue } from "@/lib/platform/ai-code/net-value";
import { cached } from "@/lib/platform/command-center/cache";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { aiCodeRequestContext } from "../context";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/ai-code/value — net value of AI code for a window: hours
// a person would have needed to write the agent-written lines, minus the
// rework effort, valued at the loaded hourly rate, minus what the coding tools
// cost in the same repositories (lib/platform/ai-code/net-value.ts). The AI
// cost is the spend report's repository rows — the figure the cost ledger is
// built from — and needs costs.read; without it the panel says so.

const SPEND_TTL_MS = 5 * 60_000;
const SPEND_STALE_MS = 10 * 60_000;
const STEP_MS = 5 * 60_000;

async function POSTHandler(request: Request) {
	const context = await aiCodeRequestContext(request);
	if (context.denied) return context.denied;
	const tenantId = context.tenantId!;
	const window = windowFrom(context.body);
	try {
		const principal = await currentPrincipal(request);
		const canReadCosts = !!principal && allows(principal.permissions, "costs.read");
		const settings = await readAiCodeSettings(tenantId, context.projectId!);
		const start = new Date(Math.floor(window.since.getTime() / STEP_MS) * STEP_MS);
		const end = new Date(Math.max(start.getTime() + STEP_MS, Math.floor(window.until.getTime() / STEP_MS) * STEP_MS));
		const spendRead = canReadCosts
			? cached(
					`ai-code-value-spend:${tenantId}:${start.getTime()}:${end.getTime()}`,
					SPEND_TTL_MS,
					async () => (await import("@/lib/platform/collector/spend-report")).getSpendReport({ start, end }, tenantId, {}, "UTC"),
					Date.now(),
					SPEND_STALE_MS
				)
					.then((report) => report.output.map((r) => ({ repository: r.repository, withSubscriptions: r.withSubscriptions, withoutSubscriptions: r.withoutSubscriptions })))
					.catch((err) => {
						consoleLog(`AI code value: spend could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
						return null;
					})
			: Promise.resolve("no_access" as const);
		const [summary, spend] = await Promise.all([summariseAiCode(tenantId, window, settings), spendRead]);
		return Response.json({ data: aiCodeNetValue({ settings, summary, spend }) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("ai_code.read", POSTHandler, { requireDbConfig: true });
