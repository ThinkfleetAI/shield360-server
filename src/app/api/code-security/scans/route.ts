import getMessage from "@/constants/messages";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { CODE_SCAN_MAX_BYTES, parseCodeScan } from "@/lib/security/code/scan-input";
import { saveCodeScan } from "@/lib/security/code/scans";
import { consoleLog } from "@/utils/log";
import { vulnerabilitiesHref } from "@/lib/security/vulnerabilities/links";

export const dynamic = "force-dynamic";

// SHIELD: code security — POST /api/code-security/scans, sent by `shield360 scan`.
//
//   Authorization: Bearer <project API key>
//   { schema: 1, app, target: { type, name }, commit?, branch?, scanner, components, vulnerabilities, misconfigurations, secrets }
//
// The environment is the one the key is bound to (or the signed-in user's
// current one); nothing in the body names it. The key's creator needs
// ai_security.manage. The body is read with a size cap and checked field by
// field (lib/security/code/scan-input.ts); a secret can only arrive as rule,
// file and line. Answers 201 with the scan's id, its counts and the page that
// shows it. Audited with the counts, never the findings.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function readBody(request: Request): Promise<{ ok: true; body: unknown } | { ok: false; status: number }> {
	const declared = Number(request.headers.get("content-length") || 0);
	if (declared > CODE_SCAN_MAX_BYTES) return { ok: false, status: 413 };
	const text = await request.text();
	if (Buffer.byteLength(text) > CODE_SCAN_MAX_BYTES) return { ok: false, status: 413 };
	try {
		return { ok: true, body: JSON.parse(text) };
	} catch {
		return { ok: false, status: 400 };
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const [tenantError, tenantId] = await resolveCollectorTenant(request);
	if (tenantError || !tenantId) {
		return Response.json({ err: tenantError || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantError === "Unauthorized" ? 401 : 403, headers: NO_STORE });
	}
	const read = await readBody(request);
	if (!read.ok) {
		return Response.json({ err: read.status === 413 ? m.CODE_SCAN_TOO_LARGE : m.MALFORMED_INPUTS }, { status: read.status, headers: NO_STORE });
	}
	const parsed = parseCodeScan(read.body);
	if (!parsed.ok) {
		return Response.json({ err: `${m.CODE_SCAN_INVALID} (${parsed.reason})` }, { status: 400, headers: NO_STORE });
	}
	const [, auth] = await resolveRequestAuth(request);
	const uploadedBy = auth?.via === "apiKey" ? "api-key" : auth?.userId || "unknown";
	try {
		const saved = await saveCodeScan(tenantId, parsed.scan, uploadedBy);
		await recordAuditEvent({
			action: "code_security.scan.create",
			targetType: "code-scan",
			targetId: saved.id,
			metadata: {
				tenantId,
				app: parsed.scan.app,
				targetType: parsed.scan.targetType,
				targetName: parsed.scan.targetName,
				commit: parsed.scan.commit,
				...saved.counts,
			},
		}).catch(() => undefined);
		return Response.json(
			{ data: { scanId: saved.id, counts: saved.counts, url: vulnerabilitiesHref("code", { scan: saved.id }) } },
			{ status: 201, headers: NO_STORE }
		);
	} catch (err) {
		consoleLog(`Code scan could not be saved: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.CODE_SCAN_SAVE_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const POST = withLicensedChange(withRouteAccess("ai_security.manage", POSTHandler));
