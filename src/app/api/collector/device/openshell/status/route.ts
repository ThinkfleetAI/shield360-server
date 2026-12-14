import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { openShellCollectorOf } from "@/lib/platform/openshell/routes";
import { recordDelivery } from "@/lib/platform/openshell/store";
import { parseDeliveryReport } from "@/lib/platform/openshell/target";
import asaw from "@/utils/asaw";

export const dynamic = "force-dynamic";

// POST /api/collector/device/openshell/status
//
// SHIELD: OpenShell enforcement — what a collector did with the bundle: the
// gateway, the mode, the outcome (applied, unchanged, partial, failed,
// refused), the policy hash and versions, per-sandbox results and any error.
// One row per collector and gateway is kept (openshell_delivery); a change of
// outcome or of policy is also an audit record in the environment's
// organisation. Errors are scrubbed of anything shaped like a credential
// before they are kept.

async function POSTHandler(request: Request) {
	const m = getMessage();
	const [denied, collector] = await openShellCollectorOf(request);
	if (denied) return denied;
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const report = parseDeliveryReport(body);
	if (!report) return Response.json({ err: m.OPENSHELL_INVALID_REPORT }, { status: 400 });
	const [err, result] = await asaw(recordDelivery(collector, report));
	if (err || !result) return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	const changed = !result.previous || result.previous.state !== report.state || result.previous.policyHash !== report.policyHash;
	if (changed) {
		await recordAuditEvent({
			action: `compliance.openshell.delivery.${report.state}`,
			category: "change",
			targetType: "openshell_delivery",
			targetId: collector.id,
			metadata: {
				tenantId: collector.databaseConfigId,
				outcome: report.state === "failed" || report.state === "refused" ? "error" : "success",
				hostname: collector.hostname,
				gateway: report.gateway,
				mode: report.mode,
				policyHash: report.policyHash,
				previousPolicyHash: result.previous?.policyHash ?? null,
				organisationVersion: report.organisationVersion,
				environmentVersion: report.environmentVersion,
				translatorVersion: report.translatorVersion,
				sandboxes: report.sandboxes.length,
				error: report.error,
			},
		}).catch(() => undefined);
	}
	return Response.json({ ok: true });
}

export const POST = POSTHandler;
