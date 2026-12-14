import { ISSUE_FOCUSES, ISSUE_LIMITS, type IssueFocus, type IssuePlan, type IssueScope } from "./types";

// SHIELD: Investigate an issue — the plan: what a question is about, guessed
// from its words with no model call, for the person to adjust before it runs.
//
//   window   a phrase in the question ("last night", "after lunch",
//            "yesterday", "last 3 hours", "around 2pm", "an hour ago"), read
//            in the person's own time zone (the browser's offset); none means
//            the last two hours. Never longer than ISSUE_LIMITS.maxWindowMs,
//            never past now.
//   apps     the environment's apps the question names, by whole name or by
//            its first part ("payments" for payments-api) when only one app
//            starts so
//   focus    performance, errors, security, cost, infrastructure, from words
//            ("slow", "500", "attack", "bill", "restart"); none means all
//
// Pure: the route gives it the apps and the clock.

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export type PlanInput = { question: string; now: Date; knownApps: string[]; /** Minutes west of UTC, as Date#getTimezoneOffset. */ tzOffsetMinutes?: number };

type Window = { from: number; to: number; phrase: string };

const UNIT_MS: Record<string, number> = { m: MIN, min: MIN, mins: MIN, minute: MIN, minutes: MIN, h: HOUR, hr: HOUR, hrs: HOUR, hour: HOUR, hours: HOUR, d: DAY, day: DAY, days: DAY, week: 7 * DAY, weeks: 7 * DAY };
const NUMBER_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, few: 3, couple: 2 };

const numberOf = (word: string) => (/^\d+$/.test(word) ? Number(word) : (NUMBER_WORDS[word] ?? NaN));

/** The local midnight (in the person's zone) of the day `at` falls on, as UTC ms. */
function localMidnight(at: number, offsetMs: number): number {
	const local = at - offsetMs;
	return local - (((local % DAY) + DAY) % DAY) + offsetMs;
}

/** 3pm, 15:00, 3:30 pm → hours and minutes. */
function clockOf(text: string): { h: number; m: number } | null {
	const match = /^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/.exec(text.trim());
	if (!match) return null;
	let h = Number(match[1]);
	const m = Number(match[2] ?? 0);
	if (match[3] === "pm" && h < 12) h += 12;
	if (match[3] === "am" && h === 12) h = 0;
	if (!match[3] && !match[2]) return null;
	return h < 24 && m < 60 ? { h, m } : null;
}

export function windowOf(question: string, now: Date, tzOffsetMinutes = 0): Window {
	const text = question.toLowerCase();
	const t = now.getTime();
	const offset = (Number.isFinite(tzOffsetMinutes) ? Math.max(-14 * 60, Math.min(14 * 60, tzOffsetMinutes)) : 0) * MIN;
	const today = localMidnight(t, offset);
	const at = (dayStart: number, hour: number) => dayStart + hour * HOUR;
	const clip = (w: Window): Window => {
		const to = Math.min(w.to, t);
		const from = Math.max(Math.min(w.from, to - 5 * MIN), to - ISSUE_LIMITS.maxWindowMs);
		return { from, to, phrase: w.phrase };
	};

	let match = /\b(?:last|past|previous)\s+(\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|few|couple(?: of)?)?\s*(minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?)\b/.exec(text);
	if (match) {
		const n = match[1] ? numberOf(match[1].replace(" of", "")) : 1;
		const unit = UNIT_MS[match[2]];
		if (Number.isFinite(n) && n > 0 && unit) return clip({ from: t - n * unit, to: t, phrase: match[0] });
	}
	match = /\b(\d+|an?|one|two|three|four|five|six|few|couple(?: of)?)\s+(minutes?|mins?|hours?|hrs?|days?)\s+ago\b/.exec(text);
	if (match) {
		const n = numberOf(match[1].replace(" of", ""));
		const unit = UNIT_MS[match[2]];
		if (Number.isFinite(n) && unit) {
			const center = t - n * unit;
			const half = Math.max(30 * MIN, Math.min(unit, 6 * HOUR));
			return clip({ from: center - half, to: center + half, phrase: match[0] });
		}
	}
	if (/\b(last night|overnight|during the night)\b/.test(text)) {
		return clip({ from: at(today - DAY, 18), to: at(today, 6), phrase: "last night" });
	}
	if (/\byesterday\b/.test(text)) {
		if (/\byesterday (?:morning)\b/.test(text)) return clip({ from: at(today - DAY, 6), to: at(today - DAY, 12), phrase: "yesterday morning" });
		if (/\byesterday (?:afternoon)\b/.test(text)) return clip({ from: at(today - DAY, 12), to: at(today - DAY, 18), phrase: "yesterday afternoon" });
		if (/\byesterday (?:evening)\b/.test(text)) return clip({ from: at(today - DAY, 18), to: today, phrase: "yesterday evening" });
		return clip({ from: today - DAY, to: today, phrase: "yesterday" });
	}
	if (/\b(after lunch|lunchtime|at lunch)\b/.test(text)) return clip({ from: at(today, 12), to: at(today, 17), phrase: "after lunch" });
	if (/\bthis morning\b/.test(text)) return clip({ from: at(today, 6), to: at(today, 12), phrase: "this morning" });
	if (/\bthis afternoon\b/.test(text)) return clip({ from: at(today, 12), to: at(today, 18), phrase: "this afternoon" });
	if (/\b(this evening|tonight)\b/.test(text)) return clip({ from: at(today, 17), to: at(today, 24), phrase: "this evening" });
	match = /\b(?:around|at|about|since|from)\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\b/.exec(text);
	if (match) {
		const clock = clockOf(match[1]);
		if (clock) {
			let moment = today + clock.h * HOUR + clock.m * MIN;
			if (moment > t) moment -= DAY;
			const since = match[0].startsWith("since") || match[0].startsWith("from");
			return clip({ from: since ? moment : moment - HOUR, to: since ? t : moment + HOUR, phrase: match[0] });
		}
	}
	if (/\btoday\b/.test(text)) return clip({ from: today, to: t, phrase: "today" });
	if (/\b(this week|last week|past week)\b/.test(text)) return clip({ from: t - 7 * DAY, to: t, phrase: "this week" });
	return clip({ from: t - ISSUE_LIMITS.defaultWindowMs, to: t, phrase: "default" });
}

const FOCUS_WORDS: Record<IssueFocus, RegExp> = {
	performance: /\b(slow|slower|latency|lag|laggy|timeouts?|timing out|hang(?:s|ing)?|p9\d|response time|sluggish|degrad\w*)\b/,
	errors: /\b(5\d\ds?|4\d\ds?|errors?|fail\w*|exceptions?|crash\w*|broken|down|outage|bugs?|stack ?trace)\b/,
	security: /\b(attack\w*|brute|stuffing|credential|login|sign[- ]?in|hack\w*|intrus\w*|bots?|scann\w*|injection|ddos|suspicious|breach|malicious|waf|exploit\w*)\b/,
	cost: /\b(cost\w*|spend\w*|bill\w*|expensive|budget|tokens?|price|charges?|invoice)\b/,
	infrastructure: /\b(restart\w*|oom\w*|memory|cpu|pods?|nodes?|kubernetes|k8s|disk|container\w*|hosts?|servers?|crashloop\w*|evict\w*)\b/,
};

export function focusOf(question: string): IssueFocus[] {
	const text = question.toLowerCase();
	return ISSUE_FOCUSES.filter((f) => FOCUS_WORDS[f].test(text));
}

const tokenize = (text: string) => text.toLowerCase().match(/[a-z0-9][a-z0-9._-]*[a-z0-9]|[a-z0-9]/g) ?? [];

export function appsOf(question: string, knownApps: string[]): { apps: string[]; unmatched: string[] } {
	const text = ` ${question.toLowerCase()} `;
	const tokens = new Set(tokenize(question));
	const found: string[] = [];
	for (const app of knownApps) {
		const name = app.toLowerCase();
		if (!name) continue;
		const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const spaced = name.replace(/[-_.]+/g, " ").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		if (new RegExp(`[^a-z0-9](${escaped}|${spaced})[^a-z0-9]`).test(text)) found.push(app);
	}
	if (!found.length) {
		// "payments" for payments-api, when no other app starts so.
		for (const token of tokens) {
			if (token.length < 4) continue;
			const starts = knownApps.filter((a) => a.toLowerCase().split(/[-_.]/)[0] === token);
			if (starts.length === 1) found.push(starts[0]);
		}
	}
	const known = new Set(knownApps.map((a) => a.toLowerCase()));
	const unmatched = [...tokens].filter((t) => /[a-z][-_][a-z]/.test(t) && !known.has(t) && !found.some((f) => f.toLowerCase() === t)).slice(0, 5);
	return { apps: [...new Set(found)].slice(0, ISSUE_LIMITS.apps), unmatched };
}

export function planIssue(input: PlanInput): IssuePlan {
	const window = windowOf(input.question, input.now, input.tzOffsetMinutes);
	const { apps, unmatched } = appsOf(input.question, input.knownApps);
	return {
		apps,
		from: new Date(window.from).toISOString(),
		to: new Date(window.to).toISOString(),
		focus: focusOf(input.question),
		windowFrom: window.phrase,
		knownApps: input.knownApps.slice(0, 200),
		unmatched,
	};
}

/**
 * A scope from a request, checked: apps by name (at most ISSUE_LIMITS.apps,
 * each a plain service name), a window inside the last 30 days, no longer than
 * the limit and not in the future, focus from the list. Null when malformed.
 */
export function parseScope(raw: unknown, now: Date): IssueScope | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	const apps = Array.isArray(r.apps) ? r.apps : [];
	if (apps.length > ISSUE_LIMITS.apps || apps.some((a) => typeof a !== "string" || !a.trim() || a.length > 256 || /[\u0000-\u001f]/.test(a))) return null;
	const from = typeof r.from === "string" ? Date.parse(r.from) : NaN;
	const to = typeof r.to === "string" ? Date.parse(r.to) : NaN;
	if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return null;
	const t = now.getTime();
	if (to > t + 5 * MIN || from < t - 30 * DAY || to - from > ISSUE_LIMITS.maxWindowMs) return null;
	const focus = Array.isArray(r.focus) ? r.focus : [];
	if (focus.some((f) => !(ISSUE_FOCUSES as readonly string[]).includes(String(f)))) return null;
	return {
		apps: [...new Set((apps as string[]).map((a) => a.trim()))],
		from: new Date(from).toISOString(),
		to: new Date(Math.min(to, t)).toISOString(),
		focus: [...new Set(focus as IssueFocus[])],
	};
}
