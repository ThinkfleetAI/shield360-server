import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { isAlertSeverity } from "@/lib/alerts/kinds";
import { ANALYST_DEFAULTS, ANALYST_LIMITS, type AnalystSettingsValues } from "./types";

// The AI analyst's settings: one row per organisation, defaults when there is
// none. They are the organisation's — budgets and caps are counted across all
// of its projects and environments — so only the organisation role may change
// them (analyst.settings is organisation-level in the catalog). The budgets and
// the hourly cap are optional: null is no cap.

export type StoredSettings = AnalystSettingsValues & { updatedAt: Date | null };

export async function getAnalystSettings(organisationId: string): Promise<StoredSettings> {
	const row = await prisma.analystSettings.findUnique({ where: { organisationId } });
	if (!row) return { ...ANALYST_DEFAULTS, updatedAt: null };
	return {
		enabled: row.enabled,
		severityFloor: isAlertSeverity(row.severityFloor) ? row.severityFloor : ANALYST_DEFAULTS.severityFloor,
		// SHIELD: optional caps — null is no cap.
		dailyTokenBudget: row.dailyTokenBudget ?? null,
		dailyCostBudgetUsd: row.dailyCostBudgetUsd ?? null,
		hourlyRunCap: row.hourlyRunCap ?? null,
		pseudonymise: row.pseudonymise,
		autoRun: row.autoRun === true,
		storyWindowHours: row.storyWindowHours ?? ANALYST_DEFAULTS.storyWindowHours,
		storyTopN: row.storyTopN ?? ANALYST_DEFAULTS.storyTopN,
		storyScoreFloor: row.storyScoreFloor ?? ANALYST_DEFAULTS.storyScoreFloor,
		updatedAt: row.updatedAt,
	};
}

const SETTING_KEYS = Object.keys(ANALYST_DEFAULTS) as (keyof AnalystSettingsValues)[];

function inRange(value: unknown, { min, max }: { min: number; max: number }, integer: boolean): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max && (!integer || Number.isInteger(value));
}

/** A settings change from a request body, or why it is refused. Unknown keys are refused, not ignored. */
export function parseSettingsPatch(input: unknown): [string | null, Partial<AnalystSettingsValues> | null] {
	const m = getMessage();
	if (!input || typeof input !== "object" || Array.isArray(input)) return [m.ANALYST_SETTINGS_INVALID, null];
	const raw = input as Record<string, unknown>;
	const unknown = Object.keys(raw).filter((key) => !(SETTING_KEYS as string[]).includes(key));
	if (unknown.length) return [m.ANALYST_SETTINGS_UNKNOWN_FIELD(unknown[0].slice(0, 40)), null];
	const patch: Partial<AnalystSettingsValues> = {};
	if ("enabled" in raw) {
		if (typeof raw.enabled !== "boolean") return [m.ANALYST_SETTINGS_INVALID, null];
		patch.enabled = raw.enabled;
	}
	// SHIELD: AI analyst on demand.
	if ("autoRun" in raw) {
		if (typeof raw.autoRun !== "boolean") return [m.ANALYST_SETTINGS_INVALID, null];
		patch.autoRun = raw.autoRun;
	}
	if ("pseudonymise" in raw) {
		if (typeof raw.pseudonymise !== "boolean") return [m.ANALYST_SETTINGS_INVALID, null];
		patch.pseudonymise = raw.pseudonymise;
	}
	if ("severityFloor" in raw) {
		if (!isAlertSeverity(raw.severityFloor)) return [m.ANALYST_SETTINGS_INVALID_FLOOR, null];
		patch.severityFloor = raw.severityFloor;
	}
	// SHIELD: optional caps — null removes the cap; a number must be in range.
	if ("dailyTokenBudget" in raw) {
		if (raw.dailyTokenBudget !== null && !inRange(raw.dailyTokenBudget, ANALYST_LIMITS.dailyTokenBudget, true)) return [m.ANALYST_SETTINGS_INVALID_TOKENS, null];
		patch.dailyTokenBudget = raw.dailyTokenBudget;
	}
	if ("dailyCostBudgetUsd" in raw) {
		if (raw.dailyCostBudgetUsd !== null && !inRange(raw.dailyCostBudgetUsd, ANALYST_LIMITS.dailyCostBudgetUsd, false)) return [m.ANALYST_SETTINGS_INVALID_COST, null];
		patch.dailyCostBudgetUsd = raw.dailyCostBudgetUsd === null ? null : Math.round(raw.dailyCostBudgetUsd * 100) / 100;
	}
	if ("hourlyRunCap" in raw) {
		if (raw.hourlyRunCap !== null && !inRange(raw.hourlyRunCap, ANALYST_LIMITS.hourlyRunCap, true)) return [m.ANALYST_SETTINGS_INVALID_CAP, null];
		patch.hourlyRunCap = raw.hourlyRunCap;
	}
	if ("storyWindowHours" in raw) {
		if (!inRange(raw.storyWindowHours, ANALYST_LIMITS.storyWindowHours, true)) return [m.ANALYST_SETTINGS_INVALID_STORY_WINDOW, null];
		patch.storyWindowHours = raw.storyWindowHours;
	}
	if ("storyTopN" in raw) {
		if (!inRange(raw.storyTopN, ANALYST_LIMITS.storyTopN, true)) return [m.ANALYST_SETTINGS_INVALID_STORY_TOP_N, null];
		patch.storyTopN = raw.storyTopN;
	}
	if ("storyScoreFloor" in raw) {
		if (!inRange(raw.storyScoreFloor, ANALYST_LIMITS.storyScoreFloor, false)) return [m.ANALYST_SETTINGS_INVALID_STORY_FLOOR, null];
		patch.storyScoreFloor = Math.round(raw.storyScoreFloor * 10) / 10;
	}
	if (!Object.keys(patch).length) return [m.ANALYST_SETTINGS_INVALID, null];
	return [null, patch];
}

/** Saves a change; returns the settings before and after, for the audit record. */
export async function saveAnalystSettings(
	organisationId: string,
	patch: Partial<AnalystSettingsValues>,
	userId: string
): Promise<{ before: StoredSettings; after: StoredSettings }> {
	const before = await getAnalystSettings(organisationId);
	await prisma.analystSettings.upsert({
		where: { organisationId },
		create: { organisationId, ...ANALYST_DEFAULTS, ...patch, updatedByUserId: userId },
		update: { ...patch, updatedByUserId: userId },
	});
	return { before, after: await getAnalystSettings(organisationId) };
}
