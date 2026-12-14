// SHIELD: application logs — one reading of a log record's severity, shared
// by the log explorer, the trace's logs and the log alert rules. Pure and
// client-safe.
//
// OpenTelemetry carries severity twice: SeverityNumber (1–24, six ranges of
// four) and SeverityText (whatever the logging library wrote: "WARNING",
// "warn", "Error", "CRITICAL"). The number decides when it is set; the text
// is read only when the number is missing (0), which is how older bridges
// and some collectors send it.

export const LOG_SEVERITY_LEVELS = ["trace", "debug", "info", "warn", "error", "fatal"] as const;
export type LogSeverityLevel = (typeof LOG_SEVERITY_LEVELS)[number];

/** Levels that count as errors for error-log rates and colour. */
export const ERROR_LOG_LEVELS: readonly LogSeverityLevel[] = Object.freeze(["error", "fatal"]);

const TEXT_LEVELS: Record<string, LogSeverityLevel> = {
	trace: "trace",
	debug: "debug",
	info: "info",
	information: "info",
	notice: "info",
	warn: "warn",
	warning: "warn",
	error: "error",
	err: "error",
	fatal: "fatal",
	critical: "fatal",
	crit: "fatal",
	alert: "fatal",
	emergency: "fatal",
	emerg: "fatal",
	panic: "fatal",
};

export const isLogSeverityLevel = (value: unknown): value is LogSeverityLevel =>
	typeof value === "string" && (LOG_SEVERITY_LEVELS as readonly string[]).includes(value);

/** The level of a record from its SeverityNumber and SeverityText; "info" when neither says. */
export function logSeverityLevel(text: unknown, number?: unknown): LogSeverityLevel {
	const n = Number(number);
	if (Number.isFinite(n) && n >= 1 && n <= 24) return LOG_SEVERITY_LEVELS[Math.floor((n - 1) / 4)];
	const key = typeof text === "string" ? text.trim().toLowerCase() : "";
	if (TEXT_LEVELS[key]) return TEXT_LEVELS[key];
	// "ERROR2", "WARN3" and the like: the OTel short names with a step.
	const stem = key.replace(/[0-9]+$/, "");
	return TEXT_LEVELS[stem] || "info";
}

/**
 * The same reading as ClickHouse SQL over an otel_logs row: a fixed string,
 * no input. Kept in step with logSeverityLevel: the same samples read the same
 * level in both (checked on ClickHouse 24.4).
 */
const SEVERITY_TEXT_SQL = "replaceRegexpOne(lower(trim(SeverityText)), '[0-9]+$', '')";

export const LOG_LEVEL_SQL = `multiIf(
	SeverityNumber BETWEEN 1 AND 24, ['trace', 'debug', 'info', 'warn', 'error', 'fatal'][intDiv(toUInt32(SeverityNumber) - 1, 4) + 1],
	${SEVERITY_TEXT_SQL} IN ('trace'), 'trace',
	${SEVERITY_TEXT_SQL} IN ('debug'), 'debug',
	${SEVERITY_TEXT_SQL} IN ('warn', 'warning'), 'warn',
	${SEVERITY_TEXT_SQL} IN ('error', 'err'), 'error',
	${SEVERITY_TEXT_SQL} IN ('fatal', 'critical', 'crit', 'alert', 'emergency', 'emerg', 'panic'), 'fatal',
	'info'
)`;

/** Tailwind classes for a severity badge, light and dark. */
export function logSeverityBadgeClass(level: LogSeverityLevel): string {
	switch (level) {
		case "fatal":
			return "bg-rose-200 text-rose-800 dark:bg-rose-900 dark:text-rose-100";
		case "error":
			return "bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300";
		case "warn":
			return "bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300";
		case "info":
			return "bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300";
		default:
			return "bg-stone-100 text-stone-600 dark:bg-stone-800 dark:text-stone-300";
	}
}

/** The left border that marks a row's severity in a list. */
export function logSeverityRowAccent(level: LogSeverityLevel): string {
	switch (level) {
		case "fatal":
		case "error":
			return "border-l-4 border-l-rose-500";
		case "warn":
			return "border-l-4 border-l-amber-500";
		case "info":
			return "border-l-4 border-l-sky-400 dark:border-l-sky-700";
		default:
			return "border-l-4 border-l-stone-300 dark:border-l-stone-700";
	}
}
