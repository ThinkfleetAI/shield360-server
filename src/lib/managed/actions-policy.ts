import getMessage from "@/constants/messages";
import { isAddressOrCidr } from "@/lib/platform/edge/waf-settings";
import { blockRefusal } from "@/lib/platform/edge/block-address";
import { isDeviceKid } from "@/lib/platform/edge/device-registry";
import { appNameOf } from "@/lib/security/app-identity";

// SHIELD: managed tiers — the actions a provider may ask for, and the
// playbooks an organisation may pre-approve, checked without a database.
//
// Each action runs, once approved, through the code path the console already
// uses for it (executors.ts):
//
//   block_address    one public address or network on the environment's Edge
//                    deny list (the rules engine's deny list rule)
//   virtual_patch    one advisory's virtual patch for one app, in block mode
//                    (the Known CVEs "Protect" flow, Edge or SDK layer)
//   route_waf_block  one Edge route's WAF mode set to block
//   revoke_device    one trusted device key revoked
//
// A provider proposes; nothing here runs anything.

export const ACTION_KINDS = ["block_address", "virtual_patch", "route_waf_block", "revoke_device"] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

export const ACTION_STATUSES = ["pending", "declined", "expired", "executed", "failed", "undone", "reverted"] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

/** A request lapses if nobody approves or declines it within this. */
export const ACTION_REQUEST_TTL_HOURS = 72;
export const ACTION_REASON_MAX = 2000;
export const ACTION_NOTE_MAX = 1000;
/** The longest a timed action may run before it is undone on its own (7 days). */
export const ACTION_MAX_DURATION_MINUTES = 7 * 24 * 60;

export const PROTECT_LAYERS_FOR_ACTIONS = ["edge", "sdk"] as const;
export type ActionLayer = (typeof PROTECT_LAYERS_FOR_ACTIONS)[number];

export type ActionParams =
	| { kind: "block_address"; address: string }
	| { kind: "virtual_patch"; advisory: string; asset: string; layer: ActionLayer }
	| { kind: "route_waf_block"; route: string }
	| { kind: "revoke_device"; kid: string };

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const ADVISORY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,63}$/;
// The route-mode quick action's own rule: a named route, never "*".
const ROUTE_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const isOneOf = <T extends string>(values: readonly T[], value: unknown): value is T => typeof value === "string" && (values as readonly string[]).includes(value);

/** Text without control characters other than newlines and tabs, trimmed. */
export function cleanText(value: unknown): string {
	return typeof value === "string" ? value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim() : "";
}

/** An action's parameters, checked; or the reason not. */
export function parseActionParams(kind: unknown, raw: unknown): [string | null, ActionParams | null] {
	const m = getMessage();
	if (!isOneOf(ACTION_KINDS, kind)) return [m.MANAGED_ACTION_INVALID_KIND, null];
	const p = isObject(raw) ? raw : {};
	if (kind === "block_address") {
		const address = typeof p.address === "string" ? p.address.trim() : "";
		if (!address || address.length > 64 || !isAddressOrCidr(address)) return [m.MANAGED_ACTION_INVALID_PARAMS, null];
		const refused = blockRefusal(address);
		if (refused) return [m.MANAGED_ACTION_ADDRESS_REFUSED[refused], null];
		return [null, { kind, address }];
	}
	if (kind === "virtual_patch") {
		if (typeof p.advisory !== "string" || !ADVISORY_ID.test(p.advisory)) return [m.MANAGED_ACTION_INVALID_PARAMS, null];
		const asset = appNameOf(p.asset);
		if (!asset || asset !== p.asset) return [m.MANAGED_ACTION_INVALID_PARAMS, null];
		const layer = p.layer === undefined ? "edge" : p.layer;
		if (!isOneOf(PROTECT_LAYERS_FOR_ACTIONS, layer)) return [m.MANAGED_ACTION_INVALID_PARAMS, null];
		return [null, { kind, advisory: p.advisory, asset, layer }];
	}
	if (kind === "route_waf_block") {
		if (typeof p.route !== "string" || !ROUTE_NAME.test(p.route)) return [m.MANAGED_ACTION_INVALID_PARAMS, null];
		return [null, { kind, route: p.route }];
	}
	if (typeof p.kid !== "string" || !isDeviceKid(p.kid)) return [m.MANAGED_ACTION_INVALID_PARAMS, null];
	return [null, { kind: "revoke_device", kid: p.kid }];
}

/** Optional duration in whole minutes, within bounds; undefined when malformed. */
function parseDuration(value: unknown): number | null | undefined {
	if (value === undefined || value === null) return null;
	if (typeof value !== "number" || !Number.isInteger(value) || value < 5 || value > ACTION_MAX_DURATION_MINUTES) return undefined;
	return value;
}

export type ActionRequestInput = {
	findingId: string;
	databaseConfigId: string | null;
	params: ActionParams;
	reason: string;
	impact: string | null;
	durationMinutes: number | null;
};

/**
 * Reads a provider's request: `{ findingId, kind, params, reason, impact?,
 * databaseConfigId?, durationMinutes? }`. A request is always about one of
 * the provider's findings, and says why.
 */
export function parseActionRequest(body: unknown): [string | null, ActionRequestInput | null] {
	const m = getMessage();
	if (!isObject(body)) return [m.MALFORMED_INPUTS, null];
	if (typeof body.findingId !== "string" || !ID.test(body.findingId)) return [m.MANAGED_ACTION_FINDING_REQUIRED, null];
	const [paramsErr, params] = parseActionParams(body.kind, body.params);
	if (paramsErr || !params) return [paramsErr, null];
	const reason = cleanText(body.reason);
	if (!reason || reason.length > ACTION_REASON_MAX) return [m.MANAGED_ACTION_REASON_REQUIRED(ACTION_REASON_MAX), null];
	const impact = cleanText(body.impact);
	if (impact.length > ACTION_REASON_MAX) return [m.MANAGED_ACTION_REASON_REQUIRED(ACTION_REASON_MAX), null];
	let databaseConfigId: string | null = null;
	if (body.databaseConfigId !== undefined && body.databaseConfigId !== null && body.databaseConfigId !== "") {
		if (typeof body.databaseConfigId !== "string" || !ID.test(body.databaseConfigId)) return [m.MALFORMED_INPUTS, null];
		databaseConfigId = body.databaseConfigId;
	}
	const durationMinutes = parseDuration(body.durationMinutes);
	if (durationMinutes === undefined) return [m.MANAGED_ACTION_INVALID_DURATION(ACTION_MAX_DURATION_MINUTES / 60), null];
	// Revoking a device is undone by hand, never on a timer.
	if (durationMinutes && params.kind === "revoke_device") return [m.MANAGED_ACTION_INVALID_DURATION(ACTION_MAX_DURATION_MINUTES / 60), null];
	return [null, { findingId: body.findingId, databaseConfigId, params, reason, impact: impact || null, durationMinutes }];
}

/** Reads `{ note? }` — an approval or a decline. */
export function parseDecision(body: unknown): [string | null, { note: string | null } | null] {
	const m = getMessage();
	if (body === undefined || body === null) return [null, { note: null }];
	if (!isObject(body)) return [m.MALFORMED_INPUTS, null];
	const note = cleanText(body.note);
	if (note.length > ACTION_NOTE_MAX) return [m.MANAGED_FINDING_TOO_LONG(ACTION_NOTE_MAX), null];
	return [null, { note: note || null }];
}

/** Whether a pending request has lapsed. */
export const requestExpired = (request: { status: string; expiresAt: Date }, now = new Date()) => request.status === "pending" && request.expiresAt.getTime() <= now.getTime();

/** When a request made now lapses. */
export const requestExpiry = (now = new Date()) => new Date(now.getTime() + ACTION_REQUEST_TTL_HOURS * 3_600_000);

// --------------------------------------------------------------- playbooks

/**
 * The playbooks an organisation may pre-approve for its Guard+ provider:
 *
 *   block_address      "Block an address after a confirmed attack, for up to
 *                      N hours": always timed, undone on its own
 *   virtual_patch_kev  "Apply a virtual patch for a KEV CVE in block mode":
 *                      only advisories on CISA's KEV list, only the apps named
 *                      (none: any), on one layer; timed or not
 *   route_waf_block    "Switch a route's WAF to block": only the routes named
 *                      (at least one), always timed
 */
export const PLAYBOOK_TEMPLATES = ["block_address", "virtual_patch_kev", "route_waf_block"] as const;
export type PlaybookTemplate = (typeof PLAYBOOK_TEMPLATES)[number];

export const PLAYBOOK_KIND: Record<PlaybookTemplate, ActionKind> = { block_address: "block_address", virtual_patch_kev: "virtual_patch", route_waf_block: "route_waf_block" };
/** Templates whose actions must be timed. */
const TIMED: PlaybookTemplate[] = ["block_address", "route_waf_block"];
export const PLAYBOOK_DEFAULT_DURATION_MINUTES = 24 * 60;
export const PLAYBOOK_NAME_MAX = 120;
export const PLAYBOOK_LIST_MAX = 50;

export type PlaybookInput = {
	template: PlaybookTemplate;
	databaseConfigId: string;
	name: string;
	maxDurationMinutes: number | null;
	routes: string[];
	apps: string[];
	layer: ActionLayer | null;
};

function parseList(value: unknown, valid: (v: string) => boolean): string[] | null {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value) || value.length > PLAYBOOK_LIST_MAX) return null;
	const out: string[] = [];
	for (const v of value) {
		if (typeof v !== "string" || !valid(v)) return null;
		if (!out.includes(v)) out.push(v);
	}
	return out;
}

/**
 * Reads `{ template, databaseConfigId, name?, maxDurationMinutes?, routes?,
 * apps?, layer? }`. A timed template needs a duration (24 hours by default)
 * no longer than ACTION_MAX_DURATION_MINUTES; the route template needs at
 * least one route.
 */
export function parsePlaybookInput(body: unknown): [string | null, PlaybookInput | null] {
	const m = getMessage();
	if (!isObject(body)) return [m.MALFORMED_INPUTS, null];
	if (!isOneOf(PLAYBOOK_TEMPLATES, body.template)) return [m.MANAGED_PLAYBOOK_INVALID_TEMPLATE, null];
	const template = body.template;
	if (typeof body.databaseConfigId !== "string" || !ID.test(body.databaseConfigId)) return [m.MANAGED_PLAYBOOK_ENVIRONMENT_REQUIRED, null];
	const name = cleanText(body.name) || m.MANAGED_PLAYBOOK_TEMPLATE_NAME[template];
	if (name.length > PLAYBOOK_NAME_MAX) return [m.MANAGED_PLAYBOOK_NAME_TOO_LONG(PLAYBOOK_NAME_MAX), null];
	let maxDurationMinutes = parseDuration(body.maxDurationMinutes);
	if (maxDurationMinutes === undefined) return [m.MANAGED_ACTION_INVALID_DURATION(ACTION_MAX_DURATION_MINUTES / 60), null];
	if (!maxDurationMinutes && TIMED.includes(template)) maxDurationMinutes = PLAYBOOK_DEFAULT_DURATION_MINUTES;
	const routes = parseList(body.routes, (v) => ROUTE_NAME.test(v));
	if (!routes) return [m.MANAGED_ACTION_INVALID_PARAMS, null];
	if (template === "route_waf_block" && !routes.length) return [m.MANAGED_PLAYBOOK_ROUTES_REQUIRED, null];
	const apps = parseList(body.apps, (v) => appNameOf(v) === v);
	if (!apps) return [m.MANAGED_ACTION_INVALID_PARAMS, null];
	let layer: ActionLayer | null = null;
	if (template === "virtual_patch_kev") {
		const raw = body.layer === undefined ? "edge" : body.layer;
		if (!isOneOf(PROTECT_LAYERS_FOR_ACTIONS, raw)) return [m.MANAGED_ACTION_INVALID_PARAMS, null];
		layer = raw;
	}
	return [null, { template, databaseConfigId: body.databaseConfigId, name, maxDurationMinutes, routes: template === "route_waf_block" ? routes : [], apps: template === "virtual_patch_kev" ? apps : [], layer }];
}

export type PlaybookTriggerInput = { findingId: string | null; params: ActionParams; reason: string; durationMinutes: number | null };

/** Reads a provider's trigger: `{ params, reason, findingId?, durationMinutes? }`, the kind coming from the playbook. */
export function parsePlaybookTrigger(body: unknown, template: PlaybookTemplate): [string | null, PlaybookTriggerInput | null] {
	const m = getMessage();
	if (!isObject(body)) return [m.MALFORMED_INPUTS, null];
	const [paramsErr, params] = parseActionParams(PLAYBOOK_KIND[template], body.params);
	if (paramsErr || !params) return [paramsErr, null];
	const reason = cleanText(body.reason);
	if (!reason || reason.length > ACTION_REASON_MAX) return [m.MANAGED_ACTION_REASON_REQUIRED(ACTION_REASON_MAX), null];
	let findingId: string | null = null;
	if (body.findingId !== undefined && body.findingId !== null && body.findingId !== "") {
		if (typeof body.findingId !== "string" || !ID.test(body.findingId)) return [m.MALFORMED_INPUTS, null];
		findingId = body.findingId;
	}
	const durationMinutes = parseDuration(body.durationMinutes);
	if (durationMinutes === undefined) return [m.MANAGED_ACTION_INVALID_DURATION(ACTION_MAX_DURATION_MINUTES / 60), null];
	return [null, { findingId, params, reason, durationMinutes }];
}

export type PlaybookScope = { template: string; maxDurationMinutes: number | null; routes: string[]; apps: string[]; layer: string | null };

export type ScopeRefusal = "kind" | "route" | "app" | "layer" | "not_kev" | "duration";

/**
 * Whether a trigger stays inside what the playbook allows, and for how long
 * the action runs: the trigger's own duration capped at the playbook's
 * longest (a timed playbook always times its actions). `kev` says whether the
 * advisory is on the KEV list, for the virtual patch template.
 */
export function checkPlaybookScope(
	playbook: PlaybookScope,
	trigger: { params: ActionParams; durationMinutes: number | null },
	facts: { kev?: boolean } = {}
): { ok: true; durationMinutes: number | null } | { ok: false; reason: ScopeRefusal } {
	const template = playbook.template as PlaybookTemplate;
	if (!(PLAYBOOK_TEMPLATES as readonly string[]).includes(template) || PLAYBOOK_KIND[template] !== trigger.params.kind) return { ok: false, reason: "kind" };
	const p = trigger.params;
	if (p.kind === "route_waf_block" && !playbook.routes.includes(p.route)) return { ok: false, reason: "route" };
	if (p.kind === "virtual_patch") {
		if (playbook.apps.length && !playbook.apps.includes(p.asset)) return { ok: false, reason: "app" };
		if (playbook.layer && playbook.layer !== p.layer) return { ok: false, reason: "layer" };
		if (!facts.kev) return { ok: false, reason: "not_kev" };
	}
	const max = playbook.maxDurationMinutes;
	if (max && trigger.durationMinutes && trigger.durationMinutes > max) return { ok: false, reason: "duration" };
	return { ok: true, durationMinutes: max ? trigger.durationMinutes ?? max : trigger.durationMinutes };
}
