import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { createIntake, filterIntake, listIntake, parseIntakeCreate, parseIntakeFilters, summariseIntake } from "@/lib/platform/governance/intake";
import { alertSubmitted } from "@/lib/platform/governance/intake/alerts";
import { intakeCaller, userNames } from "@/lib/platform/governance/intake/caller";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: AI intake — requests to use an AI tool, model, MCP server, agent or vendor.
//
// GET  /api/governance/intake?status=&mine=1&type=&q=
//   The environment's requests, newest first, narrowed by the filters, with
//   counts over them. A caller who may neither review requests nor read the
//   compliance views sees only their own. Auditors read every request
//   (lib/auditor/policy.ts).
// POST /api/governance/intake
//   { assetType, assetKey?, name, vendor?, purpose, useCase?, dataCategories?,
//     users?, justification, requestedDays? } — submit a request as the
//   signed-in user.
//
// Both act on the caller's own database config; a config id or a requester
// in the request is ignored.

async function GETHandler(request: Request) {
	const m = getMessage();
	const [filterErr, filters] = parseIntakeFilters(new URL(request.url).searchParams);
	if (filterErr || !filters) return Response.json({ err: filterErr }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const caller = await intakeCaller(request, null);
		if (!caller) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 });
		const all = await listIntake(tenantId, caller.readsAll ? null : caller.userId);
		const requests = filterIntake(all, filters, caller.userId);
		const names = await userNames(requests.flatMap((r) => [r.requesterUserId, r.reviewerUserId]), caller);
		return Response.json({
			data: {
				requests,
				summary: summariseIntake(all),
				names,
				// Whether to offer the forms. Every change checks again.
				canReview: caller.canReview,
				canSubmit: caller.canSubmit,
				readsAll: caller.readsAll,
				userId: caller.userId,
			},
		});
	} catch (err) {
		consoleLog(`AI requests could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;

	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [parseErr, input] = parseIntakeCreate(parsed.data);
	if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });

	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	try {
		const [refusal, created] = await createIntake(session.databaseConfigId, input, session.userId);
		if (refusal || !created) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		// Ids, codes and counts. Not the name, purpose, users or justification:
		// they are free text that may name a person, and the audit log outlives them.
		await recordAuditEvent({
			action: "intake.submit",
			category: "change",
			targetType: "ai_intake_request",
			targetId: created.id,
			metadata: {
				tenantId: session.databaseConfigId,
				assetType: created.assetType,
				assetKey: created.assetKey ?? "",
				dataCategories: created.dataCategories.join(","),
				requestedDays: created.requestedDays,
				status: created.status,
			},
		});
		await alertSubmitted(session.databaseConfigId, created);
		return Response.json({ data: { request: created } }, { status: 201 });
	} catch (err) {
		consoleLog(`AI request could not be submitted: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		await recordAuditEvent({
			action: "intake.submit",
			category: "change",
			targetType: "ai_intake_request",
			metadata: { tenantId: session.databaseConfigId, outcome: "error" },
		}).catch(() => undefined);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("intake.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("intake.submit", POSTHandler, { requireDbConfig: true });
