// SHIELD: RASP attacks — Security → RASP → Attacks: every app's attacks over a
// window, one row per app, route and attack type, open work first. Pure and
// client-safe: the shapes, the filters a request may ask for, and what a row
// offers ("Block this" starts a block rule; some attacks are never blocked).

import { NEVER_BLOCKS, RASP_DECISIONS, isRaspAttackType, type RaspAttackType, type RaspDecision } from "./types";

export const RASP_ATTACKS_LIMIT = 200;

export type RaspAttackGroup = {
	app: string;
	/** The route template, or "" when the SDK reported none. */
	route: string;
	method: string;
	attack: string;
	events: number;
	blocked: number;
	/** Seen in monitor mode: let through, and would have been blocked in block mode. */
	monitored: number;
	lastSeen: string;
	/** The newest event of the row, for its detail page. */
	latestEventId: string;
	rules: string[];
	cve: string;
};

export type RaspAttacks = {
	totals: { events: number; blocked: number; monitored: number; apps: number };
	groups: RaspAttackGroup[];
	/** More rows matched than RASP_ATTACKS_LIMIT; narrow the filters to see the rest. */
	truncated: boolean;
	/** The events table is not there yet, or could not be read. */
	unavailable: boolean;
};

/**
 * SHIELD: security drill-down — `rule` is the rule an event reports (custom.<id> for a compiled or own rule).
 * `route` (with app and attack) names one group; `events` asks for that group's events themselves.
 */
export type RaspAttackFilters = {
	app?: string;
	/**
	 * SHIELD: app identity — every name the app goes by (lib/security/app-aliases.ts),
	 * in place of `app`. Set by the route from `app`, never from the request.
	 */
	apps?: string[];
	attack?: RaspAttackType;
	decision?: RaspDecision;
	rule?: string;
	route?: string;
	events?: boolean;
	/** SHIELD: behavior profiles — one novel behavior's shape (behavior.ts drill-down). */
	shape?: string;
};

/** SHIELD: security drill-down — at most this many of a group's events, newest first. */
export const RASP_GROUP_EVENTS_LIMIT = 100;

/** One event of a group, as the list shows it: never an input or a snippet. */
export type RaspGroupEvent = { eventId: string; at: string; decision: string; method: string; rule: string; sink: string; count: number; traceId: string };

/** The group's events: the rows, and whether more matched than the list shows. */
export type RaspGroupEvents = { events: RaspGroupEvent[]; truncated: boolean };

/** A rule id as RASP events report it. */
export const RASP_RULE_FILTER = /^[A-Za-z0-9._:-]{1,128}$/;

const isDecision = (v: unknown): v is RaspDecision => typeof v === "string" && (RASP_DECISIONS as readonly string[]).includes(v);

/** The filters a request may carry, dropping any that are not valid. `isApp` checks an app name. */
export function raspAttackFilters(input: Record<string, unknown>, isApp: (v: string) => boolean): RaspAttackFilters {
	const out: RaspAttackFilters = {};
	if (typeof input.app === "string" && input.app && isApp(input.app)) out.app = input.app;
	if (isRaspAttackType(input.attack)) out.attack = input.attack;
	if (isDecision(input.decision)) out.decision = input.decision;
	if (typeof input.rule === "string" && RASP_RULE_FILTER.test(input.rule)) out.rule = input.rule;
	if (typeof input.route === "string" && input.route.length <= 512 && !/[\u0000-\u001f]/.test(input.route)) out.route = input.route;
	// SHIELD: behavior profiles — a shape is at most 200 printable characters.
	if (typeof input.shape === "string" && input.shape && input.shape.length <= 200 && !/[\u0000-\u001f\u007f]/.test(input.shape)) out.shape = input.shape;
	// A group's events need the whole group: its app and attack (the route may be "", no route reported).
	if (input.events === true && out.app && out.attack && out.route !== undefined) out.events = true;
	return out;
}

/** SHIELD: security drill-down — the page address that lists one group's events. */
export function raspGroupEventsHref(group: Pick<RaspAttackGroup, "app" | "route" | "attack">, window?: string): string {
	const q = new URLSearchParams({ app: group.app, attack: group.attack, route: group.route, events: "1" });
	if (window) q.set("window", window);
	return `/security/rasp?${q.toString()}`;
}

/** Whether a row still lets attacks through: something was only monitored. */
export const isOpenAttack = (group: Pick<RaspAttackGroup, "monitored">) => group.monitored > 0;

/** Whether runtime protection can block this kind of attack at all (XSS and baseline are only ever reported). */
export const canBlockAttack = (attack: string) => isRaspAttackType(attack) && !NEVER_BLOCKS.has(attack);
