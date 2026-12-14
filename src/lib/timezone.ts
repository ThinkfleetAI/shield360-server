// The timezone times are shown in.
//
// A person may choose one in their profile; until they do, their browser's is
// used. Either way the browser sends it with dashboard requests, so that "a
// day" in a chart is their day rather than UTC's — a bar for Tuesday should not
// hold the last five hours of a New Yorker's Monday.
//
// Shared by server and browser. On the server the zone ends up inside a
// ClickHouse string literal, so it is checked against a strict shape and then
// against the runtime's own zone database, never escaped and hoped for.

const ZONE_SHAPE = /^[A-Za-z][A-Za-z0-9_+\-]*(\/[A-Za-z0-9_+\-]+){0,2}$/;

/** Whether this is an IANA zone the runtime knows, e.g. "Europe/London". */
export function isValidTimeZone(zone: unknown): zone is string {
	if (typeof zone !== "string" || zone.length > 64 || !ZONE_SHAPE.test(zone)) return false;
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: zone });
		return true;
	} catch {
		return false;
	}
}

/** The zone this browser (or server process) runs in. */
export function localTimeZone(): string {
	try {
		const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
		return isValidTimeZone(zone) ? zone : "UTC";
	} catch {
		return "UTC";
	}
}

/** The zone a person reads times in: their choice, else their browser's. */
export function effectiveTimeZone(chosen?: string | null): string {
	return isValidTimeZone(chosen) ? chosen : localTimeZone();
}

/** The zone a dashboard request asks for; UTC when absent or unrecognised. */
export function timeZoneOf(body: unknown): string {
	const zone = (body as { timezone?: unknown })?.timezone;
	return isValidTimeZone(zone) ? zone : "UTC";
}

/** Every zone the runtime knows, for a picker. */
export function allTimeZones(): string[] {
	try {
		const zones = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] })
			.supportedValuesOf?.("timeZone");
		if (zones?.length) return zones.includes("UTC") ? zones : ["UTC", ...zones];
	} catch {
		// Older runtimes: fall through to a short list.
	}
	return [
		"UTC",
		"America/New_York",
		"America/Chicago",
		"America/Denver",
		"America/Los_Angeles",
		"Europe/London",
		"Europe/Berlin",
		"Asia/Kolkata",
		"Asia/Tokyo",
		"Australia/Sydney",
	];
}

/** "UTC−04:00"-style offset for a zone right now, for labelling. */
export function zoneOffsetLabel(zone: string, at: Date = new Date()): string {
	try {
		const part = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" })
			.formatToParts(at)
			.find((p) => p.type === "timeZoneName")?.value;
		// Runtimes disagree on zero: "GMT" in browsers, "GMT+00:00" in Node.
		if (!part || part === "GMT" || part === "GMT+00:00") return "UTC";
		return part.replace("GMT", "UTC");
	} catch {
		return "";
	}
}

/** SHIELD: the validated zone a chart's buckets are made in (MetricParams.timezone), else UTC. Safe to put in SQL. */
export function metricZone(params: { timezone?: unknown }): string {
	return isValidTimeZone(params.timezone) ? params.timezone : "UTC";
}
