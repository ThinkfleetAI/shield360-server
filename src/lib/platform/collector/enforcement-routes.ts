import getMessage from "@/constants/messages";
import { requireRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import {
	type EnforcementSettings,
	type SettingsError,
	type SettingsErrorDetail,
	changedSettings,
	parseEnforcementSettings,
} from "@/lib/platform/collector/enforcement-settings";

// SHIELD: central policy — what the enforcement policy routes share: reading
// and validating a body, the permission to change the policy, and the audit
// record of what changed.

/** Changing enforcement needs both: the policies permission and the one that used to govern these settings. */
export const ENFORCEMENT_CHANGE_ACCESS = ["policies.manage", "collector.policy"] as const;

/** Whether the caller could change the policy (for the screen to say so; the write routes check again). */
export async function canChangeEnforcement(request: Request): Promise<boolean> {
	for (const access of ENFORCEMENT_CHANGE_ACCESS) {
		if (await requireRouteAccess(access, request)) return false;
	}
	return true;
}

export function settingsErrorMessage(error: SettingsError, key = "", detail?: SettingsErrorDetail): string {
	const m = getMessage();
	switch (error) {
		case "not_object":
			return m.CENTRAL_POLICY_INVALID_NOT_OBJECT;
		case "unknown_key":
			return m.CENTRAL_POLICY_INVALID_UNKNOWN_KEY(key);
		case "coding_mask":
			return m.CENTRAL_POLICY_INVALID_CODING_MASK(key);
		case "missing_required":
			return m.CENTRAL_POLICY_INVALID_MISSING(key);
		case "too_many_tools":
			return m.CENTRAL_POLICY_INVALID_TOO_MANY_TOOLS;
		case "invalid_edit_rules":
			return m.COLLECTOR_POLICY_INVALID_EDITS;
		case "invalid_custom_hosts":
			// SHIELD: custom AI hosts — name the entry and say what is wrong with it.
			return m.CENTRAL_POLICY_INVALID_CUSTOM_HOST(detail?.host ?? "", m.CUSTOM_AI_HOST_REASONS[detail?.reason ?? ""] ?? m.CUSTOM_AI_HOST_REASONS.invalid_entry);
		// SHIELD: sandbox policy — name the rule or path and say what is wrong with it.
		case "invalid_sandbox_egress":
			return m.CENTRAL_POLICY_INVALID_SANDBOX_EGRESS(detail?.name ?? "", m.SANDBOX_EGRESS_REASONS[detail?.reason ?? ""] ?? m.SANDBOX_EGRESS_REASONS.invalid_entry);
		case "invalid_sandbox_paths":
			return m.CENTRAL_POLICY_INVALID_SANDBOX_PATHS(detail?.path ?? "", m.SANDBOX_PATHS_REASONS[detail?.reason ?? ""] ?? m.SANDBOX_PATHS_REASONS.invalid_path);
		// SHIELD: custom data kinds — name the kind, and the keyword or format when it is one.
		case "invalid_custom_kinds": {
			const reason = m.CUSTOM_KIND_REASONS[detail?.reason ?? ""] ?? m.CUSTOM_KIND_REASONS.invalid_entry;
			return m.CENTRAL_POLICY_INVALID_CUSTOM_KIND(detail?.name ?? "", detail?.value ? m.CUSTOM_KIND_VALUE_REASON(detail.value, reason) : reason);
		}
		default:
			return m.CENTRAL_POLICY_INVALID_VALUE(key);
	}
}

/**
 * The settings under `field` of a JSON body: `{ settings: {...} }` for the
 * organisation (complete), `{ overrides: {...} }` for an environment. A 400
 * response for anything malformed or invalid. SHIELD: change control — and
 * the body itself, which carries the change comment beside the settings.
 */
export async function readSettingsBody(
	request: Request,
	field: "settings" | "overrides",
	complete: boolean
): Promise<[Response, null, null] | [null, EnforcementSettings, Record<string, unknown>]> {
	const m = getMessage();
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return [Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 }), null, null];
	}
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return [Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 }), null, null];
	}
	const parsed = parseEnforcementSettings((body as Record<string, unknown>)[field], { complete });
	if (!parsed.ok) {
		return [
			Response.json(
				{ err: settingsErrorMessage(parsed.error, parsed.key, parsed.detail), key: parsed.key, ...(parsed.detail ? { detail: parsed.detail } : {}) },
				{ status: 400 }
			),
			null,
			null,
		];
	}
	return [null, parsed.settings, body as Record<string, unknown>];
}

/** Records which settings changed, before and after. Policy settings hold no secrets. */
export async function auditEnforcementChange(
	action: string,
	target: { type: "enforcement_policy" | "enforcement_policy_override" | "enforcement_target"; id: string },
	before: EnforcementSettings,
	after: EnforcementSettings,
	metadata: Record<string, unknown>
): Promise<void> {
	const changes = changedSettings(before, after);
	if (!Object.keys(changes).length) return;
	await recordAuditEvent({
		action,
		category: "change",
		targetType: target.type,
		targetId: target.id,
		metadata: { ...metadata, changes },
	}).catch(() => undefined);
}
