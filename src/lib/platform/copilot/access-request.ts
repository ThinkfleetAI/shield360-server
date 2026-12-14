import getMessage from "@/constants/messages";
import { organisationOfConfig } from "@/lib/audit/record";
import { allows } from "@/lib/rbac/permissions";
import { permissionsForUserInOrganisation } from "@/lib/rbac/organisation";
import { vendorForService } from "@/lib/platform/collector/ai-catalog";
import { createIntake, parseIntakeCreate, type IntakeView } from "@/lib/platform/governance/intake";
import { alertSubmitted } from "@/lib/platform/governance/intake/alerts";
import { channelReply, notifyScreeningNeeded, type ChannelReply } from "@/lib/platform/governance/intake/screening";
import { PROHIBITED_PRACTICES } from "@/lib/platform/governance/eu-ai-act/types";
import { consoleLog } from "@/utils/log";

// SHIELD: Copilot integration — "Request access to <tool>".
//
// Files an AI request (intake) exactly as the Shield360 form does, as the
// person signed in to the Copilot agent (the OAuth token names them). The
// request goes through the same validation, the same review workflow and the
// same "submitted" alert. With an agent token alone there is no person to
// file it for, so it is refused.

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const VENDOR = /^[a-z0-9][a-z0-9 ._-]{0,63}$/i;

/** The Copilot action's simpler body, mapped onto the intake form's. */
export function toIntakeBody(body: unknown): unknown {
	if (!isObject(body)) return body;
	const tool = typeof body.tool === "string" ? body.tool.trim() : body.tool;
	const vendor =
		typeof body.vendor === "string" && body.vendor.trim()
			? body.vendor.trim()
			: typeof tool === "string" && tool
				? vendorForService(tool)
				: undefined;
	// SHIELD: EU AI Act Art. 5 — the eight screening answers, sent as top-level
	// booleans named after the practices (Copilot asks for each one), or as the
	// web form's `prohibitedScreening` object. Some but not all is refused by the
	// shared parser; none files the request held until it is answered.
	const answered = PROHIBITED_PRACTICES.filter((p) => body[p] !== undefined);
	const prohibitedScreening = answered.length ? Object.fromEntries(answered.map((p) => [p, body[p]])) : body.prohibitedScreening;
	return {
		...(prohibitedScreening !== undefined ? { prohibitedScreening } : {}),
		assetType: body.assetType ?? "tool",
		name: tool,
		vendor: typeof vendor === "string" && VENDOR.test(vendor) ? vendor : undefined,
		purpose: body.purpose,
		useCase: body.useCase,
		justification: body.justification,
		dataCategories: body.dataTypes,
		requestedDays: body.days,
	};
}

export type AccessRequestOutcome =
	| { ok: true; request: IntakeView; reply: ChannelReply }
	| { ok: false; status: 400 | 403 | 409 | 500; err: string };

export async function requestAccess(tenantId: string, userId: string | null, body: unknown, base: string | null): Promise<AccessRequestOutcome> {
	const m = getMessage();
	// SHIELD: EU AI Act Art. 5 — answers sent are read as the web form's are (malformed: 400); a request sent without them is filed, held until answered.
	const [parseErr, input] = parseIntakeCreate(toIntakeBody(body), { requireScreening: false });
	if (parseErr || !input) return { ok: false, status: 400, err: parseErr || m.COPILOT_INVALID_BODY };
	if (!userId) return { ok: false, status: 403, err: m.COPILOT_SIGN_IN_REQUIRED };
	const organisationId = await organisationOfConfig(tenantId).catch(() => undefined);
	const permissions = organisationId ? await permissionsForUserInOrganisation(userId, organisationId) : null;
	if (!permissions || !allows(permissions, "intake.submit")) return { ok: false, status: 403, err: m.COPILOT_REQUEST_NOT_ALLOWED };
	const [refusal, created] = await createIntake(tenantId, input, userId);
	if (refusal || !created) return { ok: false, status: (refusal?.status as 400 | 403 | 409) ?? 400, err: refusal?.err || m.OPERATION_FAILED };
	await alertSubmitted(tenantId, created).catch((err) => consoleLog(`AI request alert failed: ${err instanceof Error ? err.name : "error"}`));
	// SHIELD: held for the screening — the requester is asked to answer it, and the reply links straight to it.
	await notifyScreeningNeeded(tenantId, created);
	return { ok: true, request: created, reply: channelReply(created, base) };
}
