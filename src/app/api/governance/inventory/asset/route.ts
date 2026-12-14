import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAccessLog } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { getInventory } from "@/lib/platform/governance/inventory";
import { directoryNames } from "@/lib/platform/governance/approved-models";
import { isAssetKey } from "@/lib/platform/governance/inventory/keys";
import { parseHumanFieldsUpdate, saveRecord } from "@/lib/platform/governance/inventory/records";
// SHIELD: the asset's risk score and the risks linked to it.
import { scoreInventory } from "@/lib/platform/governance/risk";
import { listRiskRows, toView } from "@/lib/platform/governance/risk/records";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// GET /api/governance/inventory/asset?key=… — one asset: its evidence, the
//   people and machines using it, and what was recorded about it. It names
//   people, so it is recorded as data access.
// PUT /api/governance/inventory/asset — change what people record about an
//   asset (owners, purpose and use case, risk rating and rationale, notes,
//   review date, and the status decision with its conditions and expiry).
//
// Both act on the caller's own database config; a config id in the request
// is ignored.

async function GETHandler(request: Request, _context?: unknown) {
	const m = getMessage();
	const key = new URL(request.url).searchParams.get("key");
	if (!isAssetKey(key)) return Response.json({ err: m.INVENTORY_INVALID_KEY }, { status: 400 });
	// SHIELD: auditor access — the asset page names people and machines and carries spend.
	const { refuseAuditor } = await import("@/lib/auditor/route");
	const auditorRefused = await refuseAuditor(request);
	if (auditorRefused) return auditorRefused;
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const report = await getInventory(tenantId);
		const asset = report.assets.find((a) => a.key === key);
		if (!asset) return Response.json({ err: m.INVENTORY_ASSET_NOT_FOUND }, { status: 404 });
		const principal = await currentPrincipal(request);
		// Whether to offer the form. The PUT checks the permission itself.
		const canManage = !!principal && allows(principal.permissions, "inventory.manage");
		const related = report.assets
			.filter((a) => asset.related.includes(a.key))
			.map((a) => ({ key: a.key, type: a.type, name: a.name, status: a.status }));
		// SHIELD: the score and its breakdown; the linked risks only for a role that may read the register.
		const { scores, threshold } = await scoreInventory(tenantId, [asset]);
		const canReadRisks = !!principal && allows(principal.permissions, "risk.read");
		const risks = canReadRisks
			? await listRiskRows(tenantId)
					.then((rows) =>
						rows
							.filter((row) => row.assetKeys.includes(asset.key))
							.map((row) => toView(row))
							.map(({ id, title, category, score, level, status, source }) => ({ id, title, category, score, level, status, source }))
					)
					// The asset page still shows when the register cannot be read.
					.catch(() => null)
			: null;
		// SHIELD: people by their directory name; none when the directory cannot be read.
		const names = await directoryNames(tenantId, asset.people);
		return Response.json({
			data: { asset, related, canManage, policyEnabled: report.policyEnabled, lookbackDays: report.lookbackDays, riskScore: scores.get(asset.key) ?? null, scoreThreshold: threshold, risks, names },
		});
	} catch (err) {
		consoleLog(`AI inventory asset could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	// Refused while the organisation is closing, as every change is (withAudit
	// does the same); this route records its own, more specific, audit event.
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, update] = parseHumanFieldsUpdate(parsed.data);
	if (parseErr || !update) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	try {
		const [saveErr, saved] = await saveRecord(session.databaseConfigId, update.key, update.patch, session.userId);
		if (saveErr || !saved) return Response.json({ err: saveErr }, { status: 400 });
		// What changed, and the new rating and decision. Not the owners, notes or
		// conditions themselves: they may name a person, and the audit log outlives them.
		await recordAuditEvent({
			action: "inventory.asset.update",
			category: "change",
			targetType: "ai_inventory_asset",
			targetId: update.key,
			metadata: {
				tenantId: session.databaseConfigId,
				changed: saved.changed,
				riskRating: saved.after.riskRating,
				statusOverride: saved.after.statusOverride,
				decisionExpiresAt: saved.after.decisionExpiresAt,
				decidedAt: saved.after.decidedAt,
				reviewedAt: saved.after.reviewedAt,
				previousRiskRating: saved.before?.riskRating ?? null,
				previousStatusOverride: saved.before?.statusOverride ?? null,
			},
		});
		return Response.json({ data: { key: update.key, record: saved.after, changed: saved.changed } });
	} catch (err) {
		consoleLog(`AI inventory record could not be saved: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		await recordAuditEvent({
			action: "inventory.asset.update",
			category: "change",
			targetType: "ai_inventory_asset",
			targetId: update.key,
			metadata: { tenantId: session.databaseConfigId, outcome: "error" },
		}).catch(() => undefined);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

const readAsset = withRouteAccess("inventory.read", GETHandler, { requireDbConfig: true });

export async function GET(request: Request, context: unknown) {
	// The access record names the asset read, from the same query parameter.
	const key = new URL(request.url).searchParams.get("key");
	const describe = () => ({ targetType: "ai_inventory_asset", targetId: isAssetKey(key) ? key : undefined });
	return withAccessLog("inventory.asset.read", readAsset, describe)(request, context);
}
export const PUT = withRouteAccess("inventory.manage", PUTHandler, { requireDbConfig: true });
