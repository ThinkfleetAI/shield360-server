import { maskText } from "@/lib/platform/retention/sensitive";
import { appNameOf } from "@/lib/security/app-identity";
import { BEHAVIOR_LIMITS, behaviorRouteOf, isBehaviorCategory, isBehaviorShape, type BehaviorCategory } from "./behavior";

// SHIELD: behavior profiles — an SDK's observation report
// (POST /api/app-security/rasp/behavior; sdk/rasp/README.md "Behavior
// profiles"), checked before anything is kept:
//
//   { app, version, app_version?, environment?, observations: [{ route, category, shape, count, first_seen }], dropped? }
//
// At most 500 observations. Every shape is a masked shape of its category
// (≤ 200 printable characters; SQL only `VERB:hash16`); one that still holds
// something secret-looking is refused like a malformed one. One bad
// observation refuses the report (400): nothing is stored in part. Server
// only (the secret check uses the platform's masking rules).

export type BehaviorReport = {
	app: string;
	/** The SDK version ("" when absent). Never starts a relearn. */
	version: string;
	/** The app's own version (`app_version`; "" when absent); a new one starts a short relearn. */
	appVersion: string;
	environment: string;
	observations: { route: string; category: BehaviorCategory; shape: string; count: number; firstSeen: Date }[];
	/** Shapes the SDK itself dropped (its own bound). */
	dropped: number;
};

export type BehaviorReportError = "malformed" | "app" | "version" | "app_version" | "environment" | "observations" | "too_many" | "route" | "category" | "shape" | "count" | "first_seen" | "dropped";

const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_~:-]{0,63}$/;
/** Printable text only: an app version is shown to admins. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const ENVIRONMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const DAY_MS = 86_400_000;
/** How far back a first-seen time is believed (older is read as this); a future one is now. */
const FIRST_SEEN_BACK_DAYS = 30;

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);

/** A first-seen time: an ISO string or epoch (seconds or milliseconds); absent is now. Null when it is not a time. */
export function firstSeenOf(raw: unknown, now: Date): Date | null {
	if (raw === undefined || raw === null) return now;
	let ms: number;
	if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) ms = raw < 1e11 ? raw * 1000 : raw;
	else if (typeof raw === "string" && raw.length <= 40) ms = Date.parse(raw);
	else return null;
	if (!Number.isFinite(ms)) return null;
	const floor = now.getTime() - FIRST_SEEN_BACK_DAYS * DAY_MS;
	return new Date(Math.min(now.getTime(), Math.max(floor, ms)));
}

/** Whether a shape still holds something the platform would mask (a key, a token, personal data). */
export const shapeHoldsSecret = (shape: string): boolean => maskText(shape) !== shape;

export function parseBehaviorReport(raw: unknown, now = new Date()): { ok: true; report: BehaviorReport } | { ok: false; error: BehaviorReportError; index?: number } {
	const b = obj(raw);
	if (!b) return { ok: false, error: "malformed" };
	const app = appNameOf(b.app);
	if (!app) return { ok: false, error: "app" };
	const version = b.version === undefined || b.version === null ? "" : b.version;
	if (typeof version !== "string" || (version !== "" && (version.length > BEHAVIOR_LIMITS.version || !VERSION.test(version)))) return { ok: false, error: "version" };
	const appVersionRaw = b.app_version === undefined || b.app_version === null ? "" : b.app_version;
	if (typeof appVersionRaw !== "string" || appVersionRaw.length > BEHAVIOR_LIMITS.version || CONTROL.test(appVersionRaw)) return { ok: false, error: "app_version" };
	const appVersion = appVersionRaw.trim();
	const environment = b.environment === undefined || b.environment === null ? "" : b.environment;
	if (typeof environment !== "string" || (environment !== "" && !ENVIRONMENT.test(environment))) return { ok: false, error: "environment" };
	if (!Array.isArray(b.observations)) return { ok: false, error: "observations" };
	if (b.observations.length > BEHAVIOR_LIMITS.observationsPerRequest) return { ok: false, error: "too_many" };
	const dropped = b.dropped === undefined || b.dropped === null ? 0 : b.dropped;
	if (typeof dropped !== "number" || !Number.isInteger(dropped) || dropped < 0) return { ok: false, error: "dropped" };

	const observations: BehaviorReport["observations"] = [];
	for (const [index, item] of b.observations.entries()) {
		const o = obj(item);
		if (!o) return { ok: false, error: "observations", index };
		if (!isBehaviorCategory(o.category)) return { ok: false, error: "category", index };
		const route = behaviorRouteOf(o.route);
		if (route === null) return { ok: false, error: "route", index };
		if (!isBehaviorShape(o.category, o.shape) || (o.category !== "sql" && shapeHoldsSecret(o.shape))) return { ok: false, error: "shape", index };
		const count = o.count === undefined ? 1 : o.count;
		if (typeof count !== "number" || !Number.isInteger(count) || count < 1) return { ok: false, error: "count", index };
		const firstSeen = firstSeenOf(o.first_seen, now);
		if (!firstSeen) return { ok: false, error: "first_seen", index };
		observations.push({ route, category: o.category, shape: o.shape, count: Math.min(count, BEHAVIOR_LIMITS.maxCount), firstSeen });
	}
	return { ok: true, report: { app, version, appVersion, environment, observations, dropped: Math.min(dropped, BEHAVIOR_LIMITS.maxCount) } };
}
