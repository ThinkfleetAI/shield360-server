import getMessage from "@/constants/messages";
import { isAlertSeverity, type AlertSeverity } from "@/lib/alerts/kinds";
import { isValidExpectedStatus, urlProblem } from "@/lib/uptime/probe";
import { UPTIME_INTERVALS, UPTIME_LIMITS, UPTIME_METHODS, type UptimeMethod } from "@/lib/uptime/shared";
// SHIELD: multi-step synthetics — a monitor may be ordered HTTP steps.
import { parseSteps, StepInputError, type SyntheticStep } from "@/lib/uptime/steps";

// SHIELD: uptime monitoring — a monitor from a request body. Pure.

export type MonitorInput = {
	name: string;
	service: string;
	url: string;
	method: UptimeMethod;
	expectedStatus: string;
	keyword: string | null;
	intervalMinutes: number;
	timeoutSeconds: number;
	failAfter: number;
	severity: AlertSeverity;
	checkTls: boolean;
	tlsWarnDays: number;
	enabled: boolean;
	/** SHIELD: multi-step synthetics — http (one request) or multistep (`steps`). */
	kind: "http" | "multistep";
	steps: SyntheticStep[] | null;
};

type Result<T> = [string | null, T | null];

const DEFAULTS: Omit<MonitorInput, "name" | "url"> = {
	service: "",
	method: "GET",
	expectedStatus: "200-299",
	keyword: null,
	intervalMinutes: 5,
	timeoutSeconds: 10,
	failAfter: 2,
	severity: "critical",
	checkTls: true,
	tlsWarnDays: 14,
	enabled: true,
	kind: "http",
	steps: null,
};

/** SHIELD: multi-step synthetics — a step problem in words: "Step 2: …". */
export function stepProblem(err: unknown): string | null {
	if (!(err instanceof StepInputError)) return null;
	const m = getMessage();
	const reason = m.UPTIME_STEP_ERRORS[err.code] || m.UPTIME_STEP_ERRORS.step_invalid;
	return err.step === undefined ? reason : m.UPTIME_STEP_PROBLEM(err.step + 1, reason);
}

const intIn = (v: unknown, min: number, max: number) => (typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null);

/**
 * On update (`existing` given) anything left out keeps its value.
 * `secretNames` are the secrets the monitor will hold after this change
 * (multi-step checks refer to them by name).
 */
export function parseMonitorInput(body: unknown, existing?: MonitorInput, secretNames: ReadonlySet<string> = new Set()): Result<MonitorInput> {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.ALERT_INVALID_BODY, null];
	const raw = body as Record<string, unknown>;
	const base = { ...DEFAULTS, ...(existing || {}) } as Partial<MonitorInput>;
	const take = <K extends keyof MonitorInput>(key: K): unknown => (raw[key] === undefined ? base[key] : raw[key]);

	const name = typeof take("name") === "string" ? (take("name") as string).trim() : "";
	if (!name || name.length > 120) return [m.UPTIME_NAME_REQUIRED, null];
	const service = typeof take("service") === "string" ? (take("service") as string).trim() : "";
	if (service.length > 200 || /[\u0000-\u001f]/.test(service)) return [m.UPTIME_INVALID_SERVICE, null];
	// SHIELD: multi-step synthetics — the steps decide the URL (the first step's) and the budget.
	const kind = take("kind") ?? "http";
	if (kind !== "http" && kind !== "multistep") return [m.ALERT_INVALID_BODY, null];
	let steps: SyntheticStep[] | null = null;
	if (kind === "multistep") {
		try {
			steps = parseSteps(take("steps"), secretNames);
		} catch (err) {
			return [stepProblem(err) || m.ALERT_INVALID_BODY, null];
		}
	}
	const url = steps ? steps[0].url : typeof take("url") === "string" ? (take("url") as string).trim() : "";
	const problem = urlProblem(url);
	if (problem) return [problem === "blocked" ? m.UPTIME_URL_BLOCKED : m.UPTIME_URL_INVALID, null];
	const method = steps ? "GET" : take("method");
	if (!(UPTIME_METHODS as readonly unknown[]).includes(method)) return [m.UPTIME_INVALID_METHOD, null];
	const expectedStatus = steps ? "200-299" : take("expectedStatus");
	if (!isValidExpectedStatus(expectedStatus)) return [m.UPTIME_INVALID_STATUS, null];
	const rawKeyword = steps ? null : take("keyword");
	const keyword = rawKeyword === null || rawKeyword === undefined || rawKeyword === "" ? null : typeof rawKeyword === "string" ? rawKeyword.trim() : undefined;
	if (keyword === undefined || (keyword && keyword.length > UPTIME_LIMITS.maxKeywordLength)) return [m.UPTIME_INVALID_KEYWORD(UPTIME_LIMITS.maxKeywordLength), null];
	if (keyword && method === "HEAD") return [m.UPTIME_KEYWORD_NEEDS_GET, null];
	const intervalMinutes = take("intervalMinutes");
	if (!(UPTIME_INTERVALS as readonly unknown[]).includes(intervalMinutes)) return [m.UPTIME_INVALID_INTERVAL, null];
	const timeoutSeconds = steps ? steps.reduce((a, st) => a + st.timeoutSeconds, 0) : intIn(take("timeoutSeconds"), UPTIME_LIMITS.minTimeoutSeconds, UPTIME_LIMITS.maxTimeoutSeconds);
	if (timeoutSeconds === null) return [m.UPTIME_INVALID_TIMEOUT(UPTIME_LIMITS.minTimeoutSeconds, UPTIME_LIMITS.maxTimeoutSeconds), null];
	const failAfter = intIn(take("failAfter"), 1, UPTIME_LIMITS.maxFailAfter);
	if (failAfter === null) return [m.UPTIME_INVALID_FAIL_AFTER(UPTIME_LIMITS.maxFailAfter), null];
	const severity = take("severity");
	if (!isAlertSeverity(severity)) return [m.ALERT_INVALID_SEVERITY, null];
	const checkTls = take("checkTls");
	const enabled = take("enabled");
	if (typeof checkTls !== "boolean" || typeof enabled !== "boolean") return [m.ALERT_INVALID_BODY, null];
	const tlsWarnDays = intIn(take("tlsWarnDays"), 1, UPTIME_LIMITS.maxTlsWarnDays);
	if (tlsWarnDays === null) return [m.UPTIME_INVALID_TLS_DAYS(UPTIME_LIMITS.maxTlsWarnDays), null];
	return [
		null,
		{
			name,
			service,
			url,
			method: method as UptimeMethod,
			expectedStatus: (expectedStatus as string).replace(/\s+/g, ""),
			keyword,
			intervalMinutes: intervalMinutes as number,
			timeoutSeconds,
			failAfter,
			severity,
			checkTls,
			tlsWarnDays,
			enabled,
			kind,
			steps,
		},
	];
}
