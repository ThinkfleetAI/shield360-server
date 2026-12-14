// SHIELD: security per app — one name for the app a security record is about.
//
// Guard decisions, prompt-injection detections and sensitive-data findings
// from SDKs and the guard check API carry the app's `service.name`, the same
// name its telemetry, evaluations and Applications & agents use, in a column
// of their own (`app`, or `service_name` on findings). `client` stays as it
// was for older readers. Records from people's own tools (coding agents, the
// browser extension, the AI proxy) carry no app.
//
// Pure and client-safe: the ingest routes, the report filters and the pickers
// all check names with the same rule, so a name that could not have been
// recorded is never a filter.

/** At most this many characters of an app name are kept. */
export const APP_NAME_MAX_LENGTH = 128;

/**
 * What an app name may be: an OpenTelemetry service name as apps set it —
 * letters, digits, and `. _ - : / @` and spaces inside — never a quote, a
 * backslash or a control character.
 */
const APP_NAME_SHAPE = /^[A-Za-z0-9][A-Za-z0-9 ._:/@-]{0,127}$/;

/** Whether `value` is a well-formed app name (already trimmed). */
export function isValidAppName(value: unknown): value is string {
	return typeof value === "string" && APP_NAME_SHAPE.test(value) && !/\s$/.test(value);
}

/** The app name `value` stands for, trimmed, or "" when it is not one. */
export function appNameOf(value: unknown): string {
	if (typeof value !== "string") return "";
	const trimmed = value.trim();
	return isValidAppName(trimmed) ? trimmed : "";
}

/** The first of `candidates` that is a well-formed app name, or "". */
export function firstAppName(...candidates: unknown[]): string {
	for (const candidate of candidates) {
		const name = appNameOf(candidate);
		if (name) return name;
	}
	return "";
}

/**
 * The app of a guard decision, in SQL: its own column, else — for SDK reports
 * written before the column existed — the client label, which SDKs set to the
 * application name. Used by the report filters and detections alike.
 */
export const GUARD_APP_SQL = "if(app != '', app, if(source = 'sdk', client, ''))";

/** The app of an injection detection: its own column, else a guard check API caller's label. */
export const INJECTION_APP_SQL = "if(app != '', app, if(origin = 'api', client, ''))";
