import getMessage from "@/constants/messages";
import type { ModuleOrCore } from "@/lib/modules/catalog";

// SHIELD: the report center — the report types anyone with the report
// center's permission may generate on demand for the current environment,
// and the request to generate one. Pure and client-safe: the page reads the
// same lists the server validates against.

// SHIELD: managed tiers — managed_monthly: the managed service report, by the grant's tier.
export const REPORT_TYPES = ["ai_spend_risk", "cve_impact", "security_posture", "managed_monthly"] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

/** The module an organisation must hold for each type (lib/modules); "core": none, but managed_monthly needs a managed service grant. */
export const REPORT_TYPE_MODULES: Record<ReportType, ModuleOrCore> = { ai_spend_risk: "finance", cve_impact: "security", security_posture: "security", managed_monthly: "core" };

/** Days of exploit activity a CVE impact report reads (the RASP window is at most 30). */
export const CVE_WINDOWS = [7, 30] as const;
/** Days a security posture summary covers. */
export const POSTURE_WINDOWS = [7, 30, 90] as const;
export const SPEND_PERIODS = ["last30", "month"] as const;

export const ADVISORY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

export type GenerateInput =
	| { type: "ai_spend_risk"; period: (typeof SPEND_PERIODS)[number]; month: string | null }
	| { type: "managed_monthly"; period: (typeof SPEND_PERIODS)[number]; month: string | null }
	| { type: "cve_impact"; advisory: string | null; windowDays: number }
	| { type: "security_posture"; windowDays: number };

/** One generated report as the history lists it (never its content). */
export type ReportRow = {
	id: string;
	type: ReportType;
	title: string;
	scope: Record<string, unknown>;
	trigger: "on_demand" | "cve_impact";
	named: boolean;
	/** The generator's name, "Shield360" for a notification, or the provider's name. */
	generatedBy: string;
	createdAt: string;
	/** False when it names people this reader may not see. */
	canView: boolean;
};

export type ReportTypeView = { type: ReportType; available: boolean };

export type CenterView = {
	types: ReportTypeView[];
	history: ReportRow[];
	/** Whether this reader may download PDFs (a monitoring provider's staff may not). */
	canDownload: boolean;
	canManage: boolean;
};

const isOneOf = <T extends string | number>(values: readonly T[], value: unknown): value is T => (values as readonly unknown[]).includes(value);

/**
 * Reads `{ type, … }`:
 *   ai_spend_risk:    { period: "last30" | "month", month?: "YYYY-MM" }
 *   cve_impact:       { advisory?: "<id>" (none: all open), windowDays: 7 | 30 }
 *   security_posture: { windowDays: 7 | 30 | 90 }
 *   managed_monthly:  { period: "last30" | "month", month?: "YYYY-MM" }
 * Anything else is refused.
 */
export function parseGenerateInput(body: unknown): [string | null, GenerateInput | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.MALFORMED_INPUTS, null];
	const raw = body as Record<string, unknown>;
	if (!isOneOf(REPORT_TYPES, raw.type)) return [m.RC_INVALID_TYPE, null];
	if (raw.type === "ai_spend_risk" || raw.type === "managed_monthly") {
		if (!isOneOf(SPEND_PERIODS, raw.period)) return [m.AI_SPEND_RISK_PERIOD_INVALID, null];
		if (raw.period === "month" && (typeof raw.month !== "string" || !MONTH.test(raw.month))) return [m.AI_SPEND_RISK_PERIOD_INVALID, null];
		return [null, { type: raw.type, period: raw.period, month: raw.period === "month" ? (raw.month as string) : null }];
	}
	if (raw.type === "cve_impact") {
		let advisory: string | null = null;
		if (raw.advisory !== undefined && raw.advisory !== null && raw.advisory !== "") {
			if (typeof raw.advisory !== "string" || !ADVISORY_ID.test(raw.advisory)) return [m.KCVE_INPUT_ERRORS.advisory, null];
			advisory = raw.advisory;
		}
		const windowDays = raw.windowDays ?? CVE_WINDOWS[0];
		if (!isOneOf(CVE_WINDOWS, windowDays)) return [m.RC_INVALID_WINDOW, null];
		return [null, { type: "cve_impact", advisory, windowDays }];
	}
	const windowDays = raw.windowDays ?? POSTURE_WINDOWS[1];
	if (!isOneOf(POSTURE_WINDOWS, windowDays)) return [m.RC_INVALID_WINDOW, null];
	return [null, { type: "security_posture", windowDays }];
}

export const REPORT_ID = /^[A-Za-z0-9_-]{1,64}$/;
