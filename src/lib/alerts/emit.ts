/**
 * emitAlertEvent — how a Shield360 feature raises an alert.
 *
 * ```ts
 * import { emitAlertEvent } from "@/lib/alerts/emit";
 *
 * await emitAlertEvent({
 *   organisationId,                 // required: whose alert it is
 *   projectId, databaseConfigId,    // optional: narrow it to a project / config
 *   kind: "budget.exceeded",        // see lib/alerts/kinds.ts
 *   severity: "critical",           // "info" | "warning" | "critical"
 *   title: "Engineering is over its monthly AI budget",
 *   body: "Spent $5,210 of $5,000.",
 *   link: "/costs?tab=budgets",     // a path in Shield360, or an https URL
 *   dedupeKey: `budget:${budgetId}:${month}`,
 *   occurredAt: new Date(),         // defaults to now
 *   attributes: { budget: "Engineering", spent: 5210 },
 * });
 * ```
 *
 * The contract:
 *
 * - **Never throws.** Bad input and failures (no database, a missing table,
 *   an organisation that does not exist) are logged and swallowed, so it is
 *   safe to call from routes, scheduled jobs and ingest without a try/catch.
 *   Awaiting it is optional; `void emitAlertEvent(...)` is fine.
 * - **Idempotent by dedupeKey.** Within the kind's dedupe window
 *   (lib/alerts/kinds.ts, an hour unless the kind says otherwise) an emit with
 *   the same organisation and dedupeKey is counted on the open alert rather
 *   than raising — or notifying — again. After the window a repeat is a new
 *   alert. Choose the key to say what "the same thing" means: include the
 *   budget and the month, the tool name, the trace id.
 * - **Cheap.** Repeats from one process within a minute are dropped in memory
 *   without touching the database; otherwise it is one indexed lookup and one
 *   write. Routing to channels happens only when a new alert is raised.
 * - **Recorded, then routed.** Every alert appears in the Alerts inbox of its
 *   organisation (and project, when given). It is sent to channels only when an
 *   enabled "event" rule in that project matches its kind and severity; the
 *   rule's quiet hours apply to anything below critical.
 * - **Nothing secret.** Titles, bodies and attributes are shown to everyone who
 *   may read alerts and are sent to Slack, Teams, email, webhooks and
 *   PagerDuty. Never put credentials, prompts or personal data in them.
 *   Attributes whose names look like secrets (token, password, key…) are
 *   dropped; strings are cut to 256 characters, titles to 200, bodies to 4000.
 * - **Kinds.** Any kind matching /^[a-z0-9][a-z0-9_.-]{0,63}$/ is accepted.
 *   Register a new kind in lib/alerts/kinds.ts to give it a description and
 *   dedupe window.
 */

import { consoleLog } from "@/utils/log";
import { dedupeWindowMinutesOf, isAlertSeverity, isValidKind, type AlertSeverity } from "@/lib/alerts/kinds";

export type AlertEventInput = {
	organisationId: string;
	projectId?: string;
	databaseConfigId?: string;
	kind: string;
	severity: "info" | "warning" | "critical";
	title: string;
	body?: string;
	link?: string;
	dedupeKey: string;
	occurredAt?: Date;
	attributes?: Record<string, string | number | boolean>;
	/**
	 * SHIELD: span rules — the rule that raised it. The alert is also sent to
	 * that rule's own channels. The caller must have checked the rule belongs
	 * to this organisation and config; routing checks the organisation again.
	 */
	ruleId?: string;
	/** SHIELD: span rules — the rule's cooldown, in place of the kind's dedupe window (1 to 10080 minutes). */
	dedupeWindowMinutes?: number;
};

export type CleanAlertEvent = Omit<AlertEventInput, "occurredAt" | "severity"> & {
	severity: AlertSeverity;
	occurredAt: Date;
	attributes: Record<string, string | number | boolean>;
};

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const SECRET_NAME = /pass(word|wd)?|secret|token|api[-_]?key|authori[sz]ation|cookie|credential|private[-_]?key|session|signature/i;
const MAX_TITLE = 200;
const MAX_BODY = 4000;
const MAX_STRING = 256;
const MAX_ATTRIBUTES = 20;
const MAX_DEDUPE_KEY = 256;

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

/** A path inside Shield360 ("/costs?tab=budgets") or an https URL; anything else is dropped. */
export function safeLink(link: unknown): string | undefined {
	if (typeof link !== "string" || !link || link.length > 2048) return undefined;
	if (link.startsWith("/") && !link.startsWith("//") && !link.includes("\\")) return link;
	try {
		const url = new URL(link);
		return url.protocol === "https:" && !url.username && !url.password ? url.toString() : undefined;
	} catch {
		return undefined;
	}
}

export function cleanAttributes(input: unknown): Record<string, string | number | boolean> {
	const out: Record<string, string | number | boolean> = {};
	if (!input || typeof input !== "object" || Array.isArray(input)) return out;
	for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
		if (Object.keys(out).length >= MAX_ATTRIBUTES) break;
		if (!/^[A-Za-z0-9_.-]{1,64}$/.test(key) || SECRET_NAME.test(key)) continue;
		if (typeof value === "string") out[key] = clip(value, MAX_STRING);
		else if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
		else if (typeof value === "boolean") out[key] = value;
	}
	return out;
}

/** The input made safe to store, or the reason it cannot be. */
export function cleanAlertEvent(input: unknown, now = new Date()): [string | null, CleanAlertEvent | null] {
	if (!input || typeof input !== "object") return ["input is not an object", null];
	const raw = input as Record<string, unknown>;
	if (typeof raw.organisationId !== "string" || !ID.test(raw.organisationId)) return ["organisationId is missing or malformed", null];
	for (const key of ["projectId", "databaseConfigId", "ruleId"] as const) {
		if (raw[key] !== undefined && raw[key] !== null && (typeof raw[key] !== "string" || !ID.test(raw[key] as string))) {
			return [`${key} is malformed`, null];
		}
	}
	if (!isValidKind(raw.kind)) return ["kind is missing or malformed", null];
	if (!isAlertSeverity(raw.severity)) return ["severity must be info, warning or critical", null];
	if (typeof raw.title !== "string" || !raw.title.trim()) return ["title is missing", null];
	if (typeof raw.dedupeKey !== "string" || !raw.dedupeKey.trim() || raw.dedupeKey.length > MAX_DEDUPE_KEY) {
		return ["dedupeKey is missing or longer than 256 characters", null];
	}
	const window = raw.dedupeWindowMinutes;
	if (window !== undefined && (typeof window !== "number" || !Number.isInteger(window) || window < 1 || window > 7 * 24 * 60)) {
		return ["dedupeWindowMinutes must be a whole number of minutes from 1 to 10080", null];
	}
	let occurredAt = now;
	if (raw.occurredAt !== undefined) {
		if (!(raw.occurredAt instanceof Date) || Number.isNaN(raw.occurredAt.getTime())) return ["occurredAt is not a date", null];
		// A clock ahead of ours is not allowed to push the alert into the future.
		occurredAt = raw.occurredAt > now ? now : raw.occurredAt;
	}
	return [
		null,
		{
			organisationId: raw.organisationId,
			projectId: (raw.projectId as string | undefined) || undefined,
			databaseConfigId: (raw.databaseConfigId as string | undefined) || undefined,
			ruleId: (raw.ruleId as string | undefined) || undefined,
			dedupeWindowMinutes: window as number | undefined,
			kind: raw.kind,
			severity: raw.severity,
			title: clip(raw.title.trim(), MAX_TITLE),
			body: typeof raw.body === "string" && raw.body.trim() ? clip(raw.body.trim(), MAX_BODY) : undefined,
			link: safeLink(raw.link),
			dedupeKey: raw.dedupeKey.trim(),
			occurredAt,
			attributes: cleanAttributes(raw.attributes),
		},
	];
}

// ------------------------------------------------------- in-process dedupe

/** Repeats from this process within this long never reach the database. */
export const MEMO_MS = 60_000;
const MEMO_LIMIT = 5_000;
const memo = new Map<string, number>();

function remembered(key: string, now: number): boolean {
	const until = memo.get(key);
	if (until && until > now) return true;
	if (memo.size >= MEMO_LIMIT) {
		memo.forEach((expiry, k) => {
			if (expiry <= now) memo.delete(k);
		});
		if (memo.size >= MEMO_LIMIT) memo.clear();
	}
	memo.set(key, now + MEMO_MS);
	return false;
}

/** For tests. */
export function resetAlertEmitMemo() {
	memo.clear();
}

// ---------------------------------------------------------------- emitting

export async function emitAlertEvent(input: AlertEventInput): Promise<void> {
	let memoKey: string | undefined;
	try {
		const [err, event] = cleanAlertEvent(input);
		if (err || !event) {
			consoleLog(`Alert not emitted: ${err}`);
			return;
		}
		memoKey = `${event.organisationId}\u0000${event.dedupeKey}`;
		if (remembered(memoKey, Date.now())) return;

		const { raiseAlert } = await import("@/lib/alerts/store");
		const { dedupeWindowMinutes, ...raise } = event;
		const { alert, created, escalated } = await raiseAlert({
			...raise,
			windowMinutes: dedupeWindowMinutes ?? dedupeWindowMinutesOf(event.kind),
		});
		// SHIELD: a repeat that raised the alert's severity is routed again.
		if (!created && !escalated) return;
		const { routeEventAlert } = await import("@/lib/alerts/routing");
		await routeEventAlert(alert, event.occurredAt);
	} catch (err) {
		// Let the next emit try again rather than dropping it for a minute.
		if (memoKey) memo.delete(memoKey);
		consoleLog(`Alert not emitted: ${err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300)}`);
	}
}
