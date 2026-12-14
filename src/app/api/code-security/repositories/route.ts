import getMessage from "@/constants/messages";
import { getRequestEnvironment } from "@/constants/shield360-context";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { withRouteAccess } from "@/lib/access/route-access";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { repoConnectorsFor } from "@/lib/platform/ai-code/run";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { requireCurrentProject } from "@/lib/platform/connectors/pull/crud";
import { parseObject } from "@/lib/platform/connectors/pull/secrets";
import { dependencyScanEnabled, readRepoScanState, repoOf, scanRepositoryNow, setDependencyScan } from "@/lib/security/code/repo-scan";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

// SHIELD: code security — repository dependency scanning, per repository.
//
//   GET   /api/code-security/repositories — the GitHub repositories this
//         project and environment's scanner connectors point at, whether
//         dependency scanning is on for each (off by default), the last run,
//         and whether the caller may change it (canManage).
//   PATCH /api/code-security/repositories { connectorId, dependencyScan }
//         turns it on (and runs a first scan) or off (and deletes what the
//         scans stored for the repository). Audited with before and after.
//
// Only connectors of the current project and environment can be named; the
// token stays on the connector and is never returned.

const NO_STORE = { "Cache-Control": "private, no-store" };
// Connector ids carry their category, e.g. "scanner:<uuid>". The id must also
// belong to a scanner connector of this project and environment (checked below).
const CONNECTOR_ID = /^(?:[a-z]{1,32}:)?[A-Za-z0-9_-]{1,64}$/;

async function scope(request: Request): Promise<{ denied: Response } | { tenantId: string; projectId: string; environment: string }> {
	const m = getMessage();
	const [err, tenantId] = await resolveCollectorTenant(request);
	if (err || !tenantId) return { denied: Response.json({ err: err || m.DATABASE_CONFIG_NOT_FOUND }, { status: err === "Unauthorized" ? 401 : 403, headers: NO_STORE }) };
	try {
		const { projectId } = await requireCurrentProject();
		return { tenantId, projectId, environment: getRequestEnvironment(request) || "production" };
	} catch {
		return { denied: Response.json({ err: m.CODE_REPO_SCAN_NO_PROJECT }, { status: 400, headers: NO_STORE }) };
	}
}

async function GETHandler(request: Request) {
	const s = await scope(request);
	if ("denied" in s) return s.denied;
	const rows = await repoConnectorsFor(s.projectId, s.environment);
	const principal = await currentPrincipal(request);
	const repositories = rows.map((row) => ({
		connectorId: row.id,
		name: row.name,
		repoKey: repoOf(row)?.repoKey ?? null,
		// The app its scans are stored under (repositoryTarget), so the page can open Findings on it.
		app: repoOf(row)?.slug ?? null,
		dependencyScan: dependencyScanEnabled(row.settings),
		lastScan: readRepoScanState(row.metadata),
	}));
	return Response.json({ data: { repositories, canManage: principal ? allows(principal.permissions, "ai_security.manage") : false } }, { headers: NO_STORE });
}

async function PATCHHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const s = await scope(request);
	if ("denied" in s) return s.denied;
	let body: unknown;
	try {
		body = JSON.parse(await request.text());
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	}
	const input = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
	if (typeof input.connectorId !== "string" || !CONNECTOR_ID.test(input.connectorId) || typeof input.dependencyScan !== "boolean") {
		return Response.json({ err: m.CODE_REPO_SCAN_INVALID }, { status: 400, headers: NO_STORE });
	}
	const row = (await repoConnectorsFor(s.projectId, s.environment)).find((r) => r.id === input.connectorId);
	if (!row) return Response.json({ err: m.CODE_REPO_SCAN_NOT_FOUND }, { status: 404, headers: NO_STORE });
	const enabled = input.dependencyScan;
	const [, auth] = await resolveRequestAuth(request);
	try {
		const change = await setDependencyScan(row, enabled);
		await recordAuditEvent({
			action: enabled ? "code_security.repository_scan.enable" : "code_security.repository_scan.disable",
			targetType: "connector",
			targetId: row.id,
			metadata: { tenantId: s.tenantId, projectId: s.projectId, environment: s.environment, repoKey: repoOf(row)?.repoKey ?? null, before: change.before, after: change.after, removedScans: change.removedScans, userId: auth?.userId },
		}).catch(() => undefined);
		const lastScan = enabled ? await scanRepositoryNow({ ...row, settings: JSON.stringify({ ...parseObject(row.settings), dependencyScan: true }) }) : null;
		return Response.json({ data: { connectorId: row.id, dependencyScan: enabled, removedScans: change.removedScans, lastScan } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Repository dependency scan setting failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.CODE_REPO_SCAN_SAVE_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("ai_security.read", GETHandler, { requireDbConfig: true });
export const PATCH = withLicensedChange(withRouteAccess("ai_security.manage", PATCHHandler, { requireDbConfig: true }));
