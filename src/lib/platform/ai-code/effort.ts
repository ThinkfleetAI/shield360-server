import { connectorDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { escape } from "@/lib/platform/coding-agents/query-builders";

// Measured rework effort.
//
// The rework cost was an estimate: minutes per reworked line, a number a
// person typed in. The collector already records how long each person had
// each application in front of them, so for a commit by a person who has a
// reporting machine, the time they spent in an editor or a terminal between
// their previous commit and this one is a measurement of the effort behind
// it. That replaces the estimate wherever it exists, and the page says what
// share of the effort was measured and what share is still assumed.
//
// The window is capped: a first commit in days is not eight days of work.

export const MAX_EFFORT_WINDOW_MS = 8 * 3600 * 1000;
const MIN_EFFORT_WINDOW_MS = 5 * 60 * 1000;

const EDITOR_APP =
	/\b(code|vs ?code|cursor|windsurf|intellij|idea|pycharm|webstorm|goland|rider|clion|rustrover|phpstorm|datagrip|fleet|android studio|xcode|zed|sublime|neovim|nvim|vim|emacs|terminal|iterm|warp|alacritty|kitty|ghostty|hyper|tmux|nova|bbedit|textmate|visual studio|eclipse|netbeans|jupyter|rstudio|github desktop|fork|sourcetree|tower|gitkraken|claude)\d*\b/i;

/** Whether an application the collector saw in front is where code gets written or run. */
export function isEditorApp(appName: string): boolean {
	return EDITOR_APP.test(String(appName || ""));
}

/**
 * The names the collector might know a commit's author by: the login, the
 * email, and the email's local part, which is what an OS account is usually
 * called. Lower case, distinct, nothing empty.
 */
export function authorCandidates(email: string, login: string): string[] {
	const out = new Set<string>();
	for (const raw of [login, email, email.includes("@") ? email.split("@")[0] : ""]) {
		const value = String(raw || "").trim().toLowerCase();
		if (value) out.add(value);
	}
	return Array.from(out);
}

/** The window of effort behind a commit: since the author's previous commit, capped, never shorter than a few minutes. */
export function effortWindow(committedAt: Date, previousAt: Date | null): { from: Date; to: Date } {
	const to = committedAt;
	const floor = to.getTime() - MAX_EFFORT_WINDOW_MS;
	let from = previousAt ? Math.max(previousAt.getTime(), floor) : floor;
	if (to.getTime() - from < MIN_EFFORT_WINDOW_MS) from = to.getTime() - MIN_EFFORT_WINDOW_MS;
	return { from: new Date(from), to };
}

function chTime(value: Date): string {
	return value.toISOString().slice(0, 19).replace("T", " ");
}

/**
 * Seconds the author had an editor or terminal in front between `from` and
 * `to`, from the collector's application activity. Null when no reporting
 * machine belongs to any of the candidate names, so the caller can tell
 * "no activity" from "nobody we know".
 */
export async function measuredEditorSeconds(options: {
	tenantId: string;
	candidates: string[];
	from: Date;
	to: Date;
}): Promise<{ seconds: number; userName: string } | null> {
	const names = options.candidates.filter(Boolean);
	if (!names.length) return null;
	const list = names.map((name) => `'${escape(name)}'`).join(", ");
	const { data, err } = await connectorDataCollector(
		{
			query: `SELECT user_name, app_name, sum(seconds) AS seconds
				FROM ${COLLECTOR_TABLES.appActivity} FINAL
				WHERE ${tenantPredicate(options.tenantId)}
					AND lower(user_name) IN (${list})
					AND timestamp >= parseDateTimeBestEffort('${chTime(options.from)}')
					AND timestamp <= parseDateTimeBestEffort('${chTime(options.to)}')
				GROUP BY user_name, app_name`,
		},
		"query",
		options.tenantId
	);
	if (err) {
		if (isMissingTable(err)) return null;
		throw new Error(typeof err === "string" ? err : "Could not read application activity.");
	}
	const rows = (Array.isArray(data) ? data : []) as { user_name: string; app_name: string; seconds: unknown }[];
	if (!rows.length) return null;
	let seconds = 0;
	for (const row of rows) if (isEditorApp(row.app_name)) seconds += Number(row.seconds) || 0;
	return { seconds, userName: rows[0].user_name };
}

/**
 * One commit's measured minutes, shared across its rework rows in proportion
 * to the agent lines each changed, so a commit that fixed two files does not
 * count its effort twice.
 */
export function shareMinutes<T extends { ai_lines_changed: number }>(rows: T[], minutes: number): number[] {
	const total = rows.reduce((sum, row) => sum + (Number(row.ai_lines_changed) || 0), 0);
	if (!rows.length || minutes <= 0) return rows.map(() => 0);
	if (total <= 0) return rows.map(() => Math.round((minutes / rows.length) * 100) / 100);
	return rows.map((row) => Math.round(((Number(row.ai_lines_changed) || 0) / total) * minutes * 100) / 100);
}
