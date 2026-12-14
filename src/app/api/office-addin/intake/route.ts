import getMessage from "@/constants/messages";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { createIntake, parseIntakeCreate } from "@/lib/platform/governance/intake";
import { alertSubmitted } from "@/lib/platform/governance/intake/alerts";
import { channelReply, notifyScreeningNeeded, screeningStateOf } from "@/lib/platform/governance/intake/screening";
import { withAddinAccess, type AddinCaller } from "@/lib/platform/office-addin/access";
import { parseHost } from "@/lib/platform/office-addin/sessions";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: Shield360 for Microsoft 365 — "Request approval".
//
// POST /api/office-addin/intake
//   { assetType?, assetKey?, name, vendor?, purpose, justification,
//     dataCategories?, requestedDays?, host, procedure?, prohibitedScreening }
//   Files an AI request (the same record /api/governance/intake makes) as the
//   caller, in the add-in's environment. The use case says it came from the
//   add-in, which Office app, and which procedure. With an API key the
//   requester is the key's creator: per-person sign-in is what names the
//   person asking.

// eslint-disable-next-line no-control-regex
const LINE = /[\u0000-\u001f\u007f]/g;

async function POSTHandler(request: Request, caller: AddinCaller) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data;
	if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ err: m.OFFICE_ADDIN_INVALID_BODY }, { status: 400 });
	const b = body as Record<string, unknown>;
	const host = parseHost(b.host);
	const procedure = typeof b.procedure === "string" ? b.procedure.replace(LINE, " ").trim().slice(0, 120) : "";
	const useCase = `Microsoft 365 (${host})${procedure ? `: ${procedure}` : ""}`.slice(0, 200);
	// SHIELD: EU AI Act Art. 5 — the add-in's form sends the screening, read as the web form's is (malformed: 400).
	// A request sent without it (an older add-in) is filed, held until the requester answers it in Shield360.
	const [parseErr, input] = parseIntakeCreate({
		prohibitedScreening: b.prohibitedScreening,
		assetType: b.assetType ?? "tool",
		assetKey: b.assetKey,
		name: b.name,
		vendor: b.vendor,
		purpose: b.purpose,
		justification: b.justification,
		dataCategories: b.dataCategories,
		requestedDays: b.requestedDays,
		useCase,
	}, { requireScreening: false });
	if (parseErr || !input) return Response.json({ err: parseErr }, { status: 400 });

	try {
		const [refusal, created] = await createIntake(caller.databaseConfigId, input, caller.userId);
		if (refusal || !created) return Response.json({ err: refusal?.err || m.OPERATION_FAILED }, { status: refusal?.status ?? 400 });
		// Ids, codes and counts only: the free text may name a person.
		await recordAuditEvent({
			action: "intake.submit",
			category: "change",
			targetType: "ai_intake_request",
			targetId: created.id,
			metadata: {
				tenantId: caller.databaseConfigId,
				userId: caller.userId,
				via: caller.via,
				surface: "office_addin",
				host,
				assetType: created.assetType,
				dataCategories: created.dataCategories.join(","),
				requestedDays: created.requestedDays,
				status: created.status,
				screening: screeningStateOf(created.prohibitedScreening),
			},
		}).catch(() => undefined);
		await alertSubmitted(caller.databaseConfigId, created);
		// SHIELD: held for the screening — the requester is asked to answer it; the reply links to it (same origin, so relative).
		await notifyScreeningNeeded(caller.databaseConfigId, created);
		const reply = channelReply(created, "");
		return Response.json({ data: { request: { id: created.id, status: created.status }, ...reply } }, { status: 201 });
	} catch (err) {
		consoleLog(`AI request from the Office add-in could not be submitted: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const POST = withAddinAccess("intake.submit", POSTHandler);
