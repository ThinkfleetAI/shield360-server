import { ch } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import type { CommandAppProtection, CommandGuardProtection, CommandRuntimeProtection } from "@/lib/command/shared";

// SHIELD: Command center — whether each app is protected, for the apps grid.
//
//   runtime  the SDK's runtime protection reported its packages in the last
//            24 hours (it does at start and daily), read with the app's
//            settings: switched off or kill switch → off; block as the
//            default or for any attack type → blocking; otherwise monitoring.
//            No report in 24 hours → not reporting, whatever the settings.
//   guard    the SDK's guard heartbeat in the last 24 hours: any guard kind
//            in warn or block → enforcing; heartbeats with every kind off →
//            not enforcing; none → not reporting.
//
// Names, flags and times only. The settings are read as stored; a mode set
// only in the app's own code (SHIELD360_RASP=block) is not visible here, so
// such an app shows as monitoring.

export const PROTECTION_WINDOW_MS = 24 * 3_600_000;
export const PROTECTION_LIMITS = { apps: 1000 } as const;

/** The two reads per environment, tenant-scoped, built without running them. */
export function protectionQueries(tenantId: string, now: Date) {
	const t = tenantPredicate(tenantId);
	const since = ch(new Date(now.getTime() - PROTECTION_WINDOW_MS));
	return {
		runtime: `SELECT app, toString(max(seen_at)) AS last FROM ${COLLECTOR_TABLES.raspComponents}
			WHERE ${t} AND seen_at >= ${since} AND app != '' GROUP BY app ORDER BY app LIMIT ${PROTECTION_LIMITS.apps}`,
		guard: `SELECT app, toString(max(seen_at)) AS last, max(enforcing) AS enforcing FROM ${COLLECTOR_TABLES.guardHeartbeats}
			WHERE ${t} AND seen_at >= ${since} AND app != '' GROUP BY app ORDER BY app LIMIT ${PROTECTION_LIMITS.apps}`,
	};
}

/** The stored runtime protection settings that decide the status (RaspSetting). */
export type ProtectionSetting = { app: string; enabled: boolean; killSwitch: boolean; mode: string; attacks: unknown };
/** SHIELD: RASP environment defaults — the modes an app with nothing saved runs. */
export type ProtectionFallback = Pick<ProtectionSetting, "mode" | "attacks">;

const blocks = (setting: ProtectionSetting) =>
	setting.mode === "block" ||
	(Boolean(setting.attacks) && typeof setting.attacks === "object" && Object.values(setting.attacks as Record<string, unknown>).includes("block"));

export function runtimeStatus(reported: boolean, setting: ProtectionSetting | undefined): CommandRuntimeProtection {
	if (setting && (!setting.enabled || setting.killSwitch)) return "off";
	if (!reported) return "not_reporting";
	return setting && blocks(setting) ? "blocking" : "monitoring";
}

export function guardStatus(heartbeat: { enforcing: boolean } | undefined): CommandGuardProtection {
	if (!heartbeat) return "not_reporting";
	return heartbeat.enforcing ? "enforcing" : "not_enforcing";
}

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const truthy = (v: unknown) => v === true || v === 1 || v === "1" || v === "true";

/** A ClickHouse time we stored ("2026-10-29 12:00:00.123", UTC) as ISO 8601, or null. */
function isoOrNull(value: unknown): string | null {
	const text = str(value);
	if (!text) return null;
	const date = new Date(`${text.replace(" ", "T").replace(/(\.\d{3})\d*$/, "$1")}Z`);
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

const later = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);

/**
 * One project's apps, from every environment's reads and settings. An app is
 * listed when it reported either way or has settings; an app known only from
 * telemetry is not here, and reads as not reporting on the page.
 */
export function mergeProtection(
	project: { projectId: string; projectName: string },
	reads: { runtime: Row[]; guard: Row[]; settings: ProtectionSetting[]; fallback?: ProtectionFallback }[]
): CommandAppProtection[] {
	const runtime = new Map<string, string | null>();
	const guard = new Map<string, { enforcing: boolean; last: string | null }>();
	const settings = new Map<string, ProtectionSetting>();
	for (const read of reads) {
		for (const r of read.runtime) {
			const app = str(r.app);
			if (app) runtime.set(app, later(runtime.get(app) ?? null, isoOrNull(r.last)));
		}
		for (const r of read.guard) {
			const app = str(r.app);
			if (!app) continue;
			const prev = guard.get(app);
			guard.set(app, { enforcing: Boolean(prev?.enforcing) || truthy(r.enforcing), last: later(prev?.last ?? null, isoOrNull(r.last)) });
		}
		// The same app in several environments: the one that protects least decides.
		for (const s of read.settings) {
			const prev = settings.get(s.app);
			if (!prev || rank(runtimeStatus(true, s)) < rank(runtimeStatus(true, prev))) settings.set(s.app, s);
		}
	}
	// SHIELD: RASP environment defaults — an app with nothing saved runs them; across
	// environments the defaults that protect least decide, and none when one is unknown.
	const fallbacks = reads.map((r) => r.fallback);
	const fallback = fallbacks.length && fallbacks.every(Boolean) ? (fallbacks as ProtectionFallback[]).find((f) => !blocks({ app: "", enabled: true, killSwitch: false, ...f })) ?? fallbacks[0] : undefined;
	const settingOf = (app: string): ProtectionSetting | undefined => settings.get(app) ?? (fallback ? { app, enabled: true, killSwitch: false, ...fallback } : undefined);
	const apps = new Set<string>([...Array.from(runtime.keys()), ...Array.from(guard.keys()), ...Array.from(settings.keys())]);
	return Array.from(apps)
		.sort()
		.map((app) => ({
			projectId: project.projectId,
			projectName: project.projectName,
			app,
			runtime: runtimeStatus(runtime.has(app), settingOf(app)),
			runtimeLastSeen: runtime.get(app) ?? null,
			guard: guardStatus(guard.get(app)),
			guardLastSeen: guard.get(app)?.last ?? null,
		}));
}

const RANK: Record<CommandRuntimeProtection, number> = { off: 0, not_reporting: 1, monitoring: 2, blocking: 3 };
/** Lower protects less. */
export const rank = (status: CommandRuntimeProtection) => RANK[status];
