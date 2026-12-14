import getMessage from "@/constants/messages";
import { getRequestEnvironment } from "@/constants/shield360-context";
import { requireRouteAccess, withRouteAccess } from "@/lib/access/route-access";
import { repoConnectorsFor } from "@/lib/platform/ai-code/run";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { requireCurrentProject } from "@/lib/platform/connectors/pull/crud";
import { parseObject } from "@/lib/platform/connectors/pull/secrets";
import { scannerRepoKey } from "@/lib/platform/connectors/scanner/target";
import { isReportLimitError } from "@/lib/platform/cost-of-code/limits";
import { costOfCode } from "@/lib/platform/cost-of-code/queries";
import { consoleLog } from "@/utils/log";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { getCurrentUser } from "@/lib/session";

export const dynamic = "force-dynamic";

// POST /api/costs/code — what application code spends on model calls, by
// service, request and operation, and the waste in it, for the caller's
// current project database. Reads only; the tenant is the caller's own
// database config, never one named in the body.

/**
 * The current project's connected repositories, for joining builds to the
 * AI-code ledger. Scoped by the session's project and environment, never the
 * body; no project (an API key without one, say) means no join.
 */
async function projectRepoKeys(request: Request): Promise<string[]> {
	try {
		const { projectId } = await requireCurrentProject();
		const rows = await repoConnectorsFor(projectId, getRequestEnvironment(request) || "production");
		const keys = rows.map((row) => scannerRepoKey(String(parseObject(row.settings).target || ""))).filter((key): key is string => !!key);
		return Array.from(new Set(keys));
	} catch {
		return [];
	}
}

/** Reports per person per minute; each runs up to seven ClickHouse statements. */
const RATE_WINDOW_MS = 60_000;
function reportsPerMinute(): number {
	const parsed = Number(process.env.SHIELD360_COST_OF_CODE_RUNS_PER_MINUTE);
	return Number.isInteger(parsed) && parsed > 0 ? parsed : 30;
}

/** A 429 when the caller (the signed-in person, else the database config) is over the limit. */
async function rateLimited(tenantId: string): Promise<Response | null> {
	const user = await getCurrentUser().catch(() => null);
	const who = user?.id ? `user-${String(user.id)}` : `config-${tenantId}`;
	const result = await getLimiter().consume(`cost-of-code/${who}`, reportsPerMinute(), RATE_WINDOW_MS);
	if (result.allowed) return null;
	return Response.json(
		{ err: getMessage().COST_OF_CODE_RATE_LIMITED },
		{ status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(result.resetMs / 1000))) } }
	);
}

/** Longest service name accepted as a filter; OTel service names are short. */
const MAX_SERVICE_LENGTH = 256;

type Body = { timeLimit?: { start?: unknown; end?: unknown }; service?: unknown };

/** The body, or null when it is present and not a JSON object. An empty body is the default window. */
async function readBody(request: Request): Promise<Body | null> {
	let text = "";
	try {
		text = await request.text();
	} catch {
		return null;
	}
	if (!text.trim()) return {};
	try {
		const parsed = JSON.parse(text) as unknown;
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Body) : null;
	} catch {
		return null;
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}

	const limited = await rateLimited(tenantId);
	if (limited) return limited;

	const body = await readBody(request);
	if (!body) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });

	const service = body.service ?? "";
	if (typeof service !== "string" || service.length > MAX_SERVICE_LENGTH) {
		return Response.json({ err: m.COST_OF_CODE_BAD_SERVICE }, { status: 400 });
	}

	const [rangeErr, window] = parseWindow(body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	// Authorship is AI-code data: included only for roles that may read it.
	const canReadAiCode = (await requireRouteAccess("ai_code.read", request)) === null;
	const repoKeys = canReadAiCode ? await projectRepoKeys(request) : [];

	try {
		return Response.json({ data: await costOfCode(tenantId, window, { service: service.trim(), repoKeys, canReadAiCode, signal: request.signal }) });
	} catch (err) {
		// Too much data for one report: say so, so the caller can narrow it.
		if (isReportLimitError(err)) {
			consoleLog(`Cost of code stopped at a read limit: ${err instanceof Error ? err.message : String(err)}`);
			return Response.json({ err: m.COST_OF_CODE_TOO_MUCH_DATA }, { status: 422 });
		}
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("costs.read", POSTHandler, { requireDbConfig: true });
