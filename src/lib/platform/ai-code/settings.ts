import { connectorDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { TENANT_COLUMN, tenantPredicate } from "@/lib/platform/collector/tenant";
import { escape } from "@/lib/platform/coding-agents/query-builders";
import { AI_CODE_SETTINGS_TABLE } from "./tables";

// The cost assumptions a project's report is built on. A report that shows a
// figure in money says where the figure came from, so these are stored, not
// hard-coded, and the page shows them beside the total.

export type AiCodeSettings = {
	/** Loaded cost of an engineering hour. Zero means "do not show money". */
	hourlyRate: number;
	/** Minutes of engineering time per agent-written line a person had to fix. */
	minutesPerLine: number;
	/** A change to agent lines older than this is evolution, not rework. */
	windowDays: number;
	/** Whether the walk comments on open pull requests and sets a commit status. Off until a person turns it on. */
	prChecks: boolean;
	/**
	 * SHIELD: net value of AI code — minutes a person would have needed to
	 * write one line an agent wrote. Null until someone sets it: the page then
	 * asks for it instead of assuming a number.
	 */
	minutesPerWrittenLine: number | null;
};

export const DEFAULT_AI_CODE_SETTINGS: AiCodeSettings = {
	hourlyRate: 0,
	minutesPerLine: 3,
	windowDays: 30,
	prChecks: false,
	minutesPerWrittenLine: null,
};

const PROJECT_ID = /^[A-Za-z0-9_-]{1,64}$/;

function requireProjectId(projectId: string): string {
	if (!PROJECT_ID.test(projectId)) throw new Error("A project is required.");
	return projectId;
}

export function normaliseAiCodeSettings(input: unknown): AiCodeSettings {
	const raw = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
	const hourlyRate = Number(raw.hourlyRate);
	const minutesPerLine = Number(raw.minutesPerLine);
	const windowDays = Number(raw.windowDays);
	return {
		hourlyRate: Number.isFinite(hourlyRate) && hourlyRate >= 0 && hourlyRate <= 10000 ? Math.round(hourlyRate * 100) / 100 : DEFAULT_AI_CODE_SETTINGS.hourlyRate,
		minutesPerLine:
			Number.isFinite(minutesPerLine) && minutesPerLine >= 0 && minutesPerLine <= 600 ? Math.round(minutesPerLine * 10) / 10 : DEFAULT_AI_CODE_SETTINGS.minutesPerLine,
		windowDays: Number.isFinite(windowDays) && windowDays >= 1 && windowDays <= 365 ? Math.round(windowDays) : DEFAULT_AI_CODE_SETTINGS.windowDays,
		prChecks: raw.prChecks === true || raw.prChecks === 1 || raw.prChecks === "1" || raw.prChecks === "true",
		minutesPerWrittenLine: writtenLineMinutes(raw.minutesPerWrittenLine),
	};
}

/** SHIELD: minutes per written line: 0–600 to a tenth, anything else (blank included) unset. */
function writtenLineMinutes(value: unknown): number | null {
	if (value === null || value === undefined || value === "") return null;
	const n = Number(value);
	return Number.isFinite(n) && n >= 0 && n <= 600 ? Math.round(n * 10) / 10 : null;
}

export async function readAiCodeSettings(tenantId: string, projectId: string): Promise<AiCodeSettings> {
	const { data, err } = await connectorDataCollector(
		{
			query: `SELECT hourly_rate, minutes_per_line, window_days, pr_checks, minutes_per_written_line
				FROM ${AI_CODE_SETTINGS_TABLE}
				WHERE ${tenantPredicate(tenantId)} AND project_id = '${escape(requireProjectId(projectId))}'
				ORDER BY updated_at DESC LIMIT 1`,
		},
		"query",
		tenantId
	);
	if (err) {
		if (isMissingTable(err)) return { ...DEFAULT_AI_CODE_SETTINGS };
		throw new Error(typeof err === "string" ? err : "Could not read the AI code settings.");
	}
	const row = (Array.isArray(data) ? data : [])[0] as
		| { hourly_rate?: unknown; minutes_per_line?: unknown; window_days?: unknown; pr_checks?: unknown; minutes_per_written_line?: unknown }
		| undefined;
	if (!row) return { ...DEFAULT_AI_CODE_SETTINGS };
	return normaliseAiCodeSettings({
		hourlyRate: row.hourly_rate,
		minutesPerLine: row.minutes_per_line,
		windowDays: row.window_days,
		prChecks: row.pr_checks,
		minutesPerWrittenLine: row.minutes_per_written_line,
	});
}

export async function writeAiCodeSettings(tenantId: string, projectId: string, input: unknown): Promise<AiCodeSettings> {
	const settings = normaliseAiCodeSettings(input);
	const { err } = await connectorDataCollector(
		{
			table: AI_CODE_SETTINGS_TABLE,
			values: [
				{
					[TENANT_COLUMN]: tenantId,
					project_id: requireProjectId(projectId),
					hourly_rate: settings.hourlyRate,
					minutes_per_line: settings.minutesPerLine,
					window_days: settings.windowDays,
					pr_checks: settings.prChecks ? 1 : 0,
					minutes_per_written_line: settings.minutesPerWrittenLine,
				},
			],
			format: "JSONEachRow",
		},
		"insert",
		tenantId
	);
	if (err) throw new Error(typeof err === "string" ? err : "Could not save the AI code settings.");
	return settings;
}

/** Hours and money for a number of reworked lines, under these settings. */
export function reworkCost(settings: AiCodeSettings, linesReworked: number): { hours: number; cost: number | null } {
	const hours = (Math.max(0, linesReworked) * settings.minutesPerLine) / 60;
	return { hours, cost: settings.hourlyRate > 0 ? hours * settings.hourlyRate : null };
}
