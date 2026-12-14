import { Window, ch, num, readCollector } from "@/lib/platform/collector/queries";
import { Subject, quote, subjectWhere } from "@/lib/platform/collector/subject";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { isValidTimeZone } from "@/lib/timezone";

// When the week happens: for each machine, a 7x24 grid of what it was doing,
// in its own timezone.
//
// Three facts share each hour because they only mean something together: time
// in use (foreground application spans), time locked or away (machine
// states), and AI requests. An empty hour is somebody working elsewhere, a
// locked screen, or a laptop in a bag, and only the states tell those apart.
//
// Hours are placed in the machine's own zone, not the reader's: 9am on the
// grid is 9am where the person was. ClickHouse needs a constant zone, so rows
// come back per UTC hour and are placed on the local week here.

export type WeekHour = {
	/** 0 = Sunday. */
	day: number;
	hour: number;
	activeSeconds: number;
	lockedSeconds: number;
	awaySeconds: number;
	requests: number;
	outputTokens: number;
	topApps: { app: string; seconds: number }[];
};

export type WeekMachine = {
	/** The machine's newest enrolment; `collectorIds` holds every one in the window. */
	collectorId: string;
	collectorIds: string[];
	hostName: string;
	userName: string;
	timezone: string;
	activeSeconds: number;
	/** 168 buckets, day * 24 + hour. */
	hours: WeekHour[];
};

/** Grids per request; more are fetched as the reader asks for them. */
export const WEEK_MACHINE_LIMIT = 50;
const TOP_APPS = 3;
/** A span longer than this is a stuck clock, not a working day. */
const MAX_SPAN_HOURS = 48;

const WEEKDAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** A UTC hour's weekday and hour in `zone`. Exported for tests. */
export function localSlot(epochSeconds: number, zone: string): { day: number; hour: number } {
	const parts = new Intl.DateTimeFormat("en-US", {
		timeZone: zone,
		weekday: "short",
		hour: "2-digit",
		hourCycle: "h23",
	}).formatToParts(new Date(epochSeconds * 1000));
	const weekday = parts.find((p) => p.type === "weekday")?.value || "Sun";
	const hour = Number(parts.find((p) => p.type === "hour")?.value || 0) % 24;
	return { day: WEEKDAY_INDEX[weekday] ?? 0, hour };
}

function emptyWeek(): WeekHour[] {
	return Array.from({ length: 168 }, (_, i) => ({
		day: Math.floor(i / 24),
		hour: i % 24,
		activeSeconds: 0,
		lockedSeconds: 0,
		awaySeconds: 0,
		requests: 0,
		outputTokens: 0,
		topApps: [],
	}));
}

/**
 * The seconds of each interval that fall in each UTC hour, one row per
 * (machine, hour[, key]). Intervals are clipped to the window.
 */
function perHour(table: string, key: string, where: string, window: Window) {
	const start = `toUInt32(toUnixTimestamp(toDateTime(greatest(started_at, ${ch(window.start)}))))`;
	const end = `toUInt32(toUnixTimestamp(toDateTime(least(ended_at, ${ch(window.end)}))))`;
	return `
		SELECT collector_id, h, ${key} AS k,
			sum(least(e, h + 3600) - greatest(s, h)) AS seconds
		FROM (
			SELECT collector_id, ${key}, ${start} AS s, ${end} AS e,
				arrayJoin(range(intDiv(${start}, 3600) * 3600, ${end}, 3600)) AS h
			FROM ${table} FINAL
			WHERE ${where}
				AND ended_at >= ${ch(window.start)} AND started_at <= ${ch(window.end)}
				AND ended_at > started_at
				AND dateDiff('hour', started_at, ended_at) < ${MAX_SPAN_HOURS}
		)
		GROUP BY collector_id, h, k`;
}

export async function getWeekActivity(
	window: Window,
	tenantId: string,
	subject: Subject = {},
	limit = WEEK_MACHINE_LIMIT
): Promise<{ machines: WeekMachine[]; total: number }> {
	const scope = `${tenantPredicate(tenantId)} ${subjectWhere(subject)}`;

	// Which machines, busiest first, and the zone each reports. The aliases
	// must not reuse column names: ClickHouse would resolve the person or
	// computer filter in WHERE to the aggregate and reject the query.
	const ranked = await readCollector<Record<string, unknown>>(
		`SELECT collector_id,
			argMax(host_name, timestamp) AS last_host,
			argMax(user_name, timestamp) AS last_user,
			argMax(timezone, timestamp) AS last_zone,
			toUInt32(toUnixTimestamp(max(timestamp))) AS last_at,
			sum(seconds) AS active
		 FROM ${COLLECTOR_TABLES.appActivity} FINAL
		 WHERE ${scope} AND timestamp >= ${ch(window.start)} AND timestamp <= ${ch(window.end)}
		 GROUP BY collector_id
		 ORDER BY active DESC`,
		tenantId
	);
	// SHIELD: one grid per machine, not per enrolment. Reinstalling the
	// collector enrols the machine again under a new collector id; grouping by
	// id drew the same computer once per install, each grid holding the days
	// that install happened to cover. A machine is its host and person; its
	// newest enrolment names it and gives the zone.
	const byMachine = new Map<string, { newest: Record<string, unknown>; ids: string[]; active: number }>();
	for (const row of ranked) {
		const key = `${String(row.last_host || "").toLowerCase()}|${String(row.last_user || "").toLowerCase()}`;
		const group = byMachine.get(key);
		if (!group) {
			byMachine.set(key, { newest: row, ids: [String(row.collector_id)], active: num(row.active) });
			continue;
		}
		group.ids.push(String(row.collector_id));
		group.active += num(row.active);
		if (num(row.last_at) > num(group.newest.last_at)) group.newest = row;
	}
	const grouped = Array.from(byMachine.values()).sort((a, b) => b.active - a.active);
	const total = grouped.length;
	const chosen = grouped.slice(0, Math.max(1, Math.min(limit, 500)));
	if (!chosen.length) return { machines: [], total };

	const ids = chosen.flatMap((g) => g.ids).map((id) => quote(id)).join(", ");
	const where = `${scope} AND collector_id IN (${ids})`;
	const [spans, states, usage] = await Promise.all([
		readCollector<Record<string, unknown>>(perHour(COLLECTOR_TABLES.appSpans, "app_name", where, window), tenantId),
		readCollector<Record<string, unknown>>(perHour(COLLECTOR_TABLES.machineStates, "state", where, window), tenantId),
		readCollector<Record<string, unknown>>(
			`SELECT collector_id, toUInt32(toUnixTimestamp(toStartOfHour(timestamp))) AS h,
				count() AS requests, sum(output_tokens) AS output_tokens
			 FROM ${COLLECTOR_TABLES.usage} FINAL
			 WHERE ${where} AND timestamp >= ${ch(window.start)} AND timestamp <= ${ch(window.end)}
			 GROUP BY collector_id, h`,
			tenantId
		),
	]);

	const machines = new Map<string, WeekMachine & { apps: Map<number, Map<string, number>> }>();
	// Every enrolment's rows land on its machine's grid.
	const machineOf = new Map<string, string>();
	for (const group of chosen) {
		const row = group.newest;
		const zone = String(row.last_zone || "");
		for (const id of group.ids) machineOf.set(id, String(row.collector_id));
		machines.set(String(row.collector_id), {
			collectorId: String(row.collector_id),
			collectorIds: group.ids,
			hostName: String(row.last_host || ""),
			userName: String(row.last_user || ""),
			// A collector too old to report its zone is placed in UTC, and says so.
			timezone: isValidTimeZone(zone) ? zone : "UTC",
			activeSeconds: 0,
			hours: emptyWeek(),
			apps: new Map(),
		});
	}
	const slotOf = (machine: WeekMachine, h: unknown) => {
		const { day, hour } = localSlot(num(h), machine.timezone);
		return day * 24 + hour;
	};

	for (const row of spans) {
		const machine = machines.get(machineOf.get(String(row.collector_id)) ?? "");
		if (!machine) continue;
		const slot = slotOf(machine, row.h);
		const seconds = num(row.seconds);
		machine.hours[slot].activeSeconds += seconds;
		machine.activeSeconds += seconds;
		const apps = machine.apps.get(slot) || new Map<string, number>();
		const app = String(row.k || "");
		if (app) apps.set(app, (apps.get(app) || 0) + seconds);
		machine.apps.set(slot, apps);
	}
	for (const row of states) {
		const machine = machines.get(machineOf.get(String(row.collector_id)) ?? "");
		if (!machine) continue;
		const bucket = machine.hours[slotOf(machine, row.h)];
		if (row.k === "locked") bucket.lockedSeconds += num(row.seconds);
		else if (row.k === "away") bucket.awaySeconds += num(row.seconds);
	}
	for (const row of usage) {
		const machine = machines.get(machineOf.get(String(row.collector_id)) ?? "");
		if (!machine) continue;
		const bucket = machine.hours[slotOf(machine, row.h)];
		bucket.requests += num(row.requests);
		bucket.outputTokens += num(row.output_tokens);
	}

	return {
		total,
		machines: Array.from(machines.values())
			.map(({ apps, ...machine }) => {
				apps.forEach((byApp, slot) => {
					machine.hours[slot].topApps = Array.from(byApp.entries())
						.sort((a, b) => b[1] - a[1])
						.slice(0, TOP_APPS)
						.map(([app, seconds]) => ({ app, seconds: Math.round(seconds) }));
				});
				return machine;
			})
			.sort((a, b) => b.activeSeconds - a.activeSeconds),
	};
}
