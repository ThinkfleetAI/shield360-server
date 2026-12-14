import getMessage from "@/constants/messages";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { consoleLog } from "@/utils/log";

// Shared plumbing for the Visibility read routes: parse the body once, and
// resolve which tenant the caller reads as.
//
// A caller who cannot be resolved to a database config is refused. There is no
// unscoped fallback, because a collector query without a tenant would return
// every tenant that shares the table.

export type CollectorRequestContext = {
	denied?: Response;
	body: unknown;
	/** Present whenever `denied` is not. */
	tenantId?: string;
};

export async function collectorRequestContext(
	request: Request
): Promise<CollectorRequestContext> {
	let body: unknown = {};
	try {
		body = await request.json();
	} catch {
		// An empty body is fine; the window then defaults.
	}

	const [err, tenantId] = await resolveCollectorTenant(request);
	if (err || !tenantId) {
		return {
			body,
			denied: Response.json(
				{ err: err || getMessage().DATABASE_CONFIG_NOT_FOUND },
				{ status: err === "Unauthorized" ? 401 : 403 }
			),
		};
	}

	return { body, tenantId };
}

/**
 * Collector tables are created by a migration that runs on first start, so a
 * deployment that has never run it has no tables. That reads as "nothing yet",
 * not as a broken dashboard.
 */
export function collectorReadError(err: unknown): Response {
	const message = err instanceof Error ? err.message : String(err);
	if (/UNKNOWN_TABLE|doesn't exist|does not exist/i.test(message)) {
		return Response.json({ data: [], unavailable: true });
	}
	consoleLog(`Visibility query failed: ${message}`);
	return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
}
