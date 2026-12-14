import { ch, type Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { maskText } from "@/lib/platform/retention/sensitive";
import { appNameOf } from "@/lib/security/app-identity";
import { isRaspRouteTemplate, ruleBelongsTo } from "./events";
import { MAX_ROUTE_PATCHES, buildRoutePatch, patchMarkers, patchMethods } from "./route-patches";
import { normaliseCommand, normaliseFileRoot, normaliseHost } from "./settings";
import { NEVER_BLOCKS, RASP_LIMITS, isRaspAttackType, type RaspAllowLists, type RaspAttackType, type RaspDeception, type RaspMode, type RaspSettings } from "./types";
import type { EdgeClientAction } from "@/lib/platform/edge/waf-settings";
// SHIELD: behavior profiles — behavior decisions are queue decisions too.
import { storedBehaviorChange } from "./behavior-change";
import type { BehaviorEntrySnapshot, BehaviorKey, BehaviorSettingsDigest } from "./behavior";

// SHIELD: RASP decision queue — monitor mode reports attacks without
// stopping them, so someone has to make the call. The queue groups what was
// reported (not blocked) by app, attack type, rule and route, and a reviewer
// decides each group:
//
//   block    — the attack type's mode becomes `block` in that app;
//   patch    — a virtual patch scoped to the route (route-patches.ts);
//   allow    — a false positive the contract can allow-list (a command, an
//              outbound host, a file root), added to the app's allow-list;
//   dismiss  — a false positive with no allow entry: hidden from the queue;
//   snooze   — hidden until a date.
//
// Decisions change the app's RASP settings (settings.ts), the same row the
// signed config (config.ts) is built from, so the SDKs pick them up with
// their next poll. Each records what it changed (QueueChange), so undo puts
// back exactly that and nothing a later edit made.
//
// Pure: the store (queue-store.ts) does the reading and writing.

export const QUEUE_ACTIONS = ["block", "patch", "false_positive", "snooze"] as const;
export type QueueAction = (typeof QUEUE_ACTIONS)[number];
/** What a decision is recorded as: a false positive becomes `allow` or `dismiss`. */
/** SHIELD: behavior profiles — `behavior`: a change to an app's behavior profile (behavior-store.ts). */
export type StoredQueueAction = "block" | "patch" | "allow" | "dismiss" | "snooze" | "rule" | "behavior";

export const MAX_SNOOZE_DAYS = 90;
export const MAX_NOTE_LENGTH = 500;
/** Groups the queue reads per request. */
export const QUEUE_LIMIT = 200;

export type QueueKey = { app: string; attack: RaspAttackType; rule: string; route: string };

/**
 * SHIELD: decisions in one place — who reported a group, so a decision
 * changes the control that acts on it: `edge` for Shield360 Edge (an
 * `edge.*` sink), `app` for the app's own SDK.
 */
export const QUEUE_SOURCES = ["app", "edge"] as const;
export type QueueSource = (typeof QUEUE_SOURCES)[number];
export const sourceOfSink = (sink: string): QueueSource => (sink.startsWith("edge.") ? "edge" : "app");
/** What Block can change for a group: Edge blocks only its decoys from here; its WAF is managed in its firewall settings. */
// SHIELD: behavior profiles — a novel behavior is blocked by the app's behavior profile (its mode and categories), never by the attack mode.
export const canBlockFrom = (attack: RaspAttackType, source: QueueSource): boolean => !NEVER_BLOCKS.has(attack) && attack !== "novel_behavior" && (source === "app" || attack === "deception");

/** Which allow-list, if any, can suppress a false positive of this rule (sdk/rasp/README.md). */
export type AllowListName = keyof RaspAllowLists;
export function allowListFor(attack: string, rule: string): AllowListName | null {
	if (attack === "shell_spawn" && rule === "shell_spawn.shell") return "commands";
	if (attack === "outbound" && rule === "outbound.not_allowed") return "outboundHosts";
	if (attack === "path_traversal" && rule === "path.outside_root") return "fileRoots";
	return null;
}

const NORMALISE: Record<AllowListName, (value: string) => string | null> = {
	commands: normaliseCommand,
	outboundHosts: normaliseHost,
	fileRoots: normaliseFileRoot,
};
const MAX_ALLOW_VALUE: Record<AllowListName, number> = { commands: RASP_LIMITS.command, outboundHosts: RASP_LIMITS.host, fileRoots: RASP_LIMITS.fileRoot };

/** What the decision changed in the settings, so undo can put back exactly that. */
export type QueueChange =
	| { kind: "none" }
	/**
	 * SHIELD: for the app's decoys, the SDK blocks only when the decoy
	 * block's own action is block too; `deceptionActionBefore` is present when
	 * this decision is the one that raised it.
	 */
	| { kind: "attack_mode"; attack: RaspAttackType; before: RaspMode | null; after: "block"; deceptionActionBefore?: RaspDeception["action"] }
	/**
	 * SHIELD: decisions in one place — the environment's Edge decoy action
	 * (edge_settings.waf.deception.action) was set to block; `before` is what
	 * undo puts back (null: each instance's own setting).
	 */
	| { kind: "edge_deception"; before: EdgeClientAction | null }
	/**
	 * `enforced`: the reviewer asked for the patch to block, so it relies on the
	 * virtual_patch mode being block; `virtualPatchModeBefore` is present only
	 * when this decision is the one that raised it.
	 */
	| { kind: "patch"; patchId: string; added: boolean; enforced?: boolean; virtualPatchModeBefore?: RaspMode | null }
	| { kind: "allow"; list: AllowListName; value: string; added: boolean }
	/**
	 * SHIELD: RASP learning mode — an accepted rule suggestion added this
	 * custom rule (custom-rules.ts). Undo removes it only while it is still
	 * exactly the rule added (expression, name, action, enabled, apps).
	 */
	| {
			kind: "custom_rule";
			ruleId: string;
			expression: string;
			/** The rest of the rule as added, so undo can tell it was not edited since. */
			name?: string;
			action?: string;
			enabled?: boolean;
			apps?: string[];
			added: boolean;
	  }
	/** SHIELD: behavior profiles — a change to an app's behavior profile (behavior-store.ts, which also undoes it). */
	| BehaviorQueueChange;

/**
 * SHIELD: behavior profiles — what a behavior decision changed. One entry
 * (approve, deny, remove, manual) records the entry and its state before and
 * after; learn and relearn the entries they added (by decision id); start,
 * settings and reset the settings before and after (reset also the entries it
 * removed, by decision id). Undo puts back exactly that where nothing changed since.
 */
export type BehaviorQueueChange = {
	kind: "behavior";
	op: "start" | "settings" | "reset" | "approve" | "deny" | "remove" | "manual" | "learn" | "relearn";
	entryId?: string;
	key?: BehaviorKey;
	before?: BehaviorEntrySnapshot | null;
	after?: BehaviorEntrySnapshot;
	settingsBefore?: BehaviorSettingsDigest;
	settingsAfter?: BehaviorSettingsDigest;
	/** learn / relearn: entries added (profile and review); reset: entries removed. */
	count?: number;
	review?: number;
	truncated?: number;
	/** relearn: the app version. */
	version?: string;
};

export type QueueDecisionInput = QueueKey & {
	action: QueueAction;
	/** SHIELD: who reported the group (QueueSource); app when not given. */
	source?: QueueSource;
	/** false_positive: the allow entry (a command, host or directory). */
	value?: string;
	/** snooze: how many days. */
	days?: number;
	/** patch: the methods and markers; enforce also sets the virtual_patch mode to block. */
	methods: string[];
	markers: string[];
	enforce: boolean;
	note: string;
};

export type ParseError =
	| "malformed"
	| "app"
	| "attack"
	| "rule"
	| "route"
	| "action"
	| "days"
	| "methods"
	| "markers"
	| "marker_secret"
	| "note"
	| "value"
	| "source";

const obj = (value: unknown): Record<string, unknown> | null => (value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

/** The key of a queue group as a request names it, checked. */
export function parseQueueKey(body: Record<string, unknown>): { ok: true; key: QueueKey } | { ok: false; error: ParseError } {
	const app = appNameOf(body.app);
	if (!app) return { ok: false, error: "app" };
	if (!isRaspAttackType(body.attack)) return { ok: false, error: "attack" };
	const attack = body.attack;
	const rule = typeof body.rule === "string" ? body.rule.trim() : "";
	if (!ruleBelongsTo(rule, attack)) return { ok: false, error: "rule" };
	if (body.route !== undefined && body.route !== null && typeof body.route !== "string") return { ok: false, error: "route" };
	const route = typeof body.route === "string" ? body.route.trim() : "";
	if (route && !isRaspRouteTemplate(route)) return { ok: false, error: "route" };
	return { ok: true, key: { app, attack, rule, route } };
}

/** A decision request, checked; nothing is written for one that fails. */
export function parseQueueDecision(raw: unknown): { ok: true; input: QueueDecisionInput } | { ok: false; error: ParseError } {
	const body = obj(raw);
	if (!body) return { ok: false, error: "malformed" };
	const key = parseQueueKey(body);
	if (!key.ok) return key;
	const action = body.action;
	if (typeof action !== "string" || !(QUEUE_ACTIONS as readonly string[]).includes(action)) return { ok: false, error: "action" };
	if (body.note !== undefined && body.note !== null && typeof body.note !== "string") return { ok: false, error: "note" };
	const note = typeof body.note === "string" ? body.note.trim() : "";
	if (note.length > MAX_NOTE_LENGTH) return { ok: false, error: "note" };

	if (body.source !== undefined && body.source !== null && !(QUEUE_SOURCES as readonly unknown[]).includes(body.source)) return { ok: false, error: "source" };
	const source: QueueSource = body.source === "edge" ? "edge" : "app";
	const input: QueueDecisionInput = { ...key.key, action: action as QueueAction, source, methods: [], markers: [], enforce: false, note };
	if (action === "snooze") {
		const days = body.days;
		if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > MAX_SNOOZE_DAYS) return { ok: false, error: "days" };
		input.days = days;
	}
	if (action === "patch") {
		const methods = patchMethods(body.methods);
		if (!methods) return { ok: false, error: "methods" };
		const markers = patchMarkers(body.markers);
		if (!markers) return { ok: false, error: "markers" };
		// Markers are signed into every SDK's config: a credential must never be one.
		if (markers.some((marker) => maskText(marker) !== marker)) return { ok: false, error: "marker_secret" };
		if (body.enforce !== undefined && typeof body.enforce !== "boolean") return { ok: false, error: "malformed" };
		input.methods = methods;
		input.markers = markers;
		// Off unless asked: raising the virtual_patch mode also makes every built-in patch block.
		input.enforce = body.enforce === true;
	}
	if (action === "false_positive" && body.value !== undefined && body.value !== null && body.value !== "") {
		if (typeof body.value !== "string") return { ok: false, error: "value" };
		input.value = body.value.trim();
	}
	return { ok: true, input };
}

export type DecisionRefusal = "never_blocks" | "edge_not_blockable" | "no_route" | "too_many_patches" | "allow_not_applicable" | "allow_invalid" | "allow_full";

export type AppliedDecision =
	| { ok: true; action: StoredQueueAction; settings: RaspSettings; change: QueueChange; snoozeUntil: Date | null }
	| { ok: false; refusal: DecisionRefusal };

const cloneSettings = (s: RaspSettings): RaspSettings => ({
	...s,
	attacks: { ...s.attacks },
	allow: { commands: [...s.allow.commands], outboundHosts: [...s.allow.outboundHosts], fileRoots: [...s.allow.fileRoots] },
	sinks: [...s.sinks],
	...(s.patches ? { patches: [...s.patches] } : {}),
});

/** The mode an attack type runs in under these settings. */
export const effectiveMode = (settings: RaspSettings, attack: RaspAttackType): RaspMode => settings.attacks[attack] ?? settings.mode;

/**
 * What a decision does to the app's settings. Returns the new settings (a
 * copy; the input is untouched) and the change to record, or why the
 * decision cannot be made.
 */
export function applyQueueDecision(current: RaspSettings, input: QueueDecisionInput, patchTitle: string, now = new Date()): AppliedDecision {
	const settings = cloneSettings(current);
	if (input.action === "block") {
		if (NEVER_BLOCKS.has(input.attack)) return { ok: false, refusal: "never_blocks" };
		// SHIELD: an Edge group is blocked at Edge (store: decideQueueItem), never in the app's settings.
		if (input.source === "edge") return { ok: false, refusal: "edge_not_blockable" };
		const before = current.attacks[input.attack] ?? null;
		settings.attacks[input.attack] = "block";
		const change: Extract<QueueChange, { kind: "attack_mode" }> = { kind: "attack_mode", attack: input.attack, before, after: "block" };
		// SHIELD: the app's decoys block only when their own action is block as well.
		if (input.attack === "deception" && current.deception && current.deception.action !== "block") {
			change.deceptionActionBefore = current.deception.action;
			settings.deception = { ...current.deception, action: "block" };
		}
		return { ok: true, action: "block", settings, change, snoozeUntil: null };
	}
	if (input.action === "patch") {
		if (!input.route) return { ok: false, refusal: "no_route" };
		const patch = buildRoutePatch({ app: input.app, route: input.route, methods: input.methods, markers: input.markers, title: patchTitle });
		const patches = settings.patches || [];
		const exists = patches.some((p) => p.id === patch.id);
		if (!exists && patches.length >= MAX_ROUTE_PATCHES) return { ok: false, refusal: "too_many_patches" };
		settings.patches = exists ? patches : [...patches, patch];
		const change: QueueChange = { kind: "patch", patchId: patch.id, added: !exists, ...(input.enforce ? { enforced: true } : {}) };
		if (input.enforce && effectiveMode(current, "virtual_patch") !== "block") {
			change.virtualPatchModeBefore = current.attacks.virtual_patch ?? null;
			settings.attacks.virtual_patch = "block";
		}
		return { ok: true, action: "patch", settings, change, snoozeUntil: null };
	}
	if (input.action === "false_positive") {
		const list = allowListFor(input.attack, input.rule);
		if (!input.value) return { ok: true, action: "dismiss", settings: current, change: { kind: "none" }, snoozeUntil: null };
		if (!list) return { ok: false, refusal: "allow_not_applicable" };
		const value = input.value.length <= MAX_ALLOW_VALUE[list] ? NORMALISE[list](input.value) : null;
		if (!value) return { ok: false, refusal: "allow_invalid" };
		const entries = settings.allow[list];
		const exists = entries.includes(value);
		if (!exists && entries.length >= RASP_LIMITS.allowEntries) return { ok: false, refusal: "allow_full" };
		if (!exists) settings.allow[list] = [...entries, value];
		return { ok: true, action: "allow", settings, change: { kind: "allow", list, value, added: !exists }, snoozeUntil: null };
	}
	const days = input.days ?? 1;
	return { ok: true, action: "snooze", settings: current, change: { kind: "none" }, snoozeUntil: new Date(now.getTime() + days * 86_400_000) };
}

/** Whether a decision touches the settings at all (block, patch, allow). A custom rule is its own row, and an Edge decoy block Edge's settings, not the app's. */
export const changesSettings = (change: QueueChange): boolean => change.kind !== "none" && change.kind !== "custom_rule" && change.kind !== "edge_deception" && change.kind !== "behavior";

/** SHIELD: whether a change set the app's decoy action (undo writes the decoys back). */
export const changesDeception = (change: QueueChange): boolean => change.kind === "attack_mode" && change.deceptionActionBefore !== undefined;

/**
 * SHIELD: decisions in one place — the Edge decoy action after an Edge decoy
 * block, and the change to record.
 */
export function applyEdgeDeceptionBlock(current: EdgeClientAction | null): { action: EdgeClientAction; change: QueueChange } {
	return { action: "block", change: { kind: "edge_deception", before: current } };
}

/**
 * SHIELD: undoes an Edge decoy block. The environment's decoy action is one
 * value for every app, so while another Edge decoy block is in force
 * (`others`, oldest first) it stays block and the oldest takes over what to
 * put back. `conflict`: someone changed it since, so nothing is put back.
 */
export function undoEdgeDeception(
	current: EdgeClientAction | null,
	change: Extract<QueueChange, { kind: "edge_deception" }>,
	others: ActiveChange[] = []
): { action: EdgeClientAction | null; conflict: boolean; handOver: ActiveChange[] } {
	if (current !== "block") return { action: current, conflict: true, handOver: [] };
	const heir = others.find((o) => o.change.kind === "edge_deception");
	if (heir) return { action: "block", conflict: false, handOver: [{ id: heir.id, change: { kind: "edge_deception", before: change.before } }] };
	return { action: change.before, conflict: false, handOver: [] };
}

/** Another decision in force on the same app, oldest first, that an undo may have to respect. */
export type ActiveChange = { id: string; change: QueueChange };

/** Whether a change relies on `attack` being in block mode. */
function needsBlock(change: QueueChange, attack: RaspAttackType): boolean {
	if (change.kind === "attack_mode") return change.attack === attack;
	return attack === "virtual_patch" && change.kind === "patch" && (change.enforced === true || change.virtualPatchModeBefore !== undefined);
}

/** The change with `before` (the mode to put back) handed to it, and the decoy action to put back when there is one. */
function inheritMode(change: QueueChange, before: RaspMode | null, deceptionActionBefore?: RaspDeception["action"]): QueueChange {
	if (change.kind === "attack_mode") return { ...change, before, ...(deceptionActionBefore !== undefined ? { deceptionActionBefore } : {}) };
	if (change.kind === "patch") return { ...change, virtualPatchModeBefore: before };
	return change;
}

/**
 * Undoes a recorded change: puts back what the decision changed, only where
 * the settings still hold what it set. `conflict` says a later edit changed
 * the same value, in which case nothing is put back.
 *
 * Decisions share settings: two block decisions on one attack type, two
 * enforced patches, two groups patched with the same rule or allow-listed
 * with the same entry. While another decision in force (`others`) still
 * relies on a value, the value stays, and the oldest such decision takes over
 * what to put back when it is undone in turn (`handOver`, to be saved on it).
 */
export function undoQueueChange(
	current: RaspSettings,
	change: QueueChange,
	others: ActiveChange[] = []
): { settings: RaspSettings; conflict: boolean; handOver: ActiveChange[] } {
	const settings = cloneSettings(current);
	const handed = new Map<string, QueueChange>();
	const hand = (id: string, update: (c: QueueChange) => QueueChange) => {
		const base = handed.get(id) ?? others.find((o) => o.id === id)!.change;
		handed.set(id, update(base));
	};
	const done = () => ({ settings, conflict: false, handOver: Array.from(handed.entries()).map(([id, c]) => ({ id, change: c })) });
	const releaseMode = (attack: RaspAttackType, before: RaspMode | null, deceptionActionBefore?: RaspDeception["action"]) => {
		const heir = others.find((o) => needsBlock(o.change, attack));
		if (heir) {
			hand(heir.id, (c) => inheritMode(c, before, deceptionActionBefore));
			return;
		}
		if (before) settings.attacks[attack] = before;
		else delete settings.attacks[attack];
		// SHIELD: and the app's decoy action this decision raised.
		if (deceptionActionBefore !== undefined && settings.deception) settings.deception = { ...settings.deception, action: deceptionActionBefore };
	};

	if (change.kind === "attack_mode") {
		if (current.attacks[change.attack] !== change.after) return { settings: current, conflict: true, handOver: [] };
		if (change.deceptionActionBefore !== undefined && current.deception && current.deception.action !== "block") return { settings: current, conflict: true, handOver: [] };
		releaseMode(change.attack, change.before, change.deceptionActionBefore);
		return done();
	}
	if (change.kind === "patch") {
		if (change.virtualPatchModeBefore !== undefined && current.attacks.virtual_patch !== "block") return { settings: current, conflict: true, handOver: [] };
		if (change.added) {
			const heir = others.find((o) => o.change.kind === "patch" && o.change.patchId === change.patchId);
			if (heir) hand(heir.id, (c) => (c.kind === "patch" ? { ...c, added: true } : c));
			else {
				const remaining = (settings.patches || []).filter((p) => p.id !== change.patchId);
				if (remaining.length) settings.patches = remaining;
				else delete settings.patches;
			}
		}
		if (change.virtualPatchModeBefore !== undefined) releaseMode("virtual_patch", change.virtualPatchModeBefore);
		return done();
	}
	if (change.kind === "allow") {
		if (change.added) {
			const heir = others.find((o) => o.change.kind === "allow" && o.change.list === change.list && o.change.value === change.value);
			if (heir) hand(heir.id, (c) => (c.kind === "allow" ? { ...c, added: true } : c));
			else settings.allow[change.list] = settings.allow[change.list].filter((v) => v !== change.value);
		}
		return done();
	}
	return { settings: current, conflict: false, handOver: [] };
}

/** A stored change, re-checked; anything unexpected reads as "changed nothing". */
export function storedQueueChange(raw: unknown): QueueChange {
	const c = obj(raw);
	if (!c) return { kind: "none" };
	const mode = (v: unknown): RaspMode | null => (v === "off" || v === "monitor" || v === "block" ? v : null);
	if (c.kind === "attack_mode" && isRaspAttackType(c.attack) && c.after === "block") {
		const out: QueueChange = { kind: "attack_mode", attack: c.attack, before: mode(c.before), after: "block" };
		if (c.deceptionActionBefore === "monitor" || c.deceptionActionBefore === "block") out.deceptionActionBefore = c.deceptionActionBefore;
		return out;
	}
	if (c.kind === "edge_deception") return { kind: "edge_deception", before: c.before === "monitor" || c.before === "challenge" || c.before === "block" ? c.before : null };
	if (c.kind === "patch" && typeof c.patchId === "string") {
		const out: QueueChange = { kind: "patch", patchId: c.patchId, added: c.added === true, ...(c.enforced === true ? { enforced: true } : {}) };
		if ("virtualPatchModeBefore" in c) out.virtualPatchModeBefore = mode(c.virtualPatchModeBefore);
		return out;
	}
	if (c.kind === "allow" && (c.list === "commands" || c.list === "outboundHosts" || c.list === "fileRoots") && typeof c.value === "string") {
		return { kind: "allow", list: c.list, value: c.value, added: c.added === true };
	}
	// SHIELD: behavior profiles.
	if (c.kind === "behavior") return storedBehaviorChange(c) ?? { kind: "none" };
	if (c.kind === "custom_rule" && typeof c.ruleId === "string" && typeof c.expression === "string") {
		return {
			kind: "custom_rule",
			ruleId: c.ruleId,
			expression: c.expression,
			...(typeof c.name === "string" ? { name: c.name } : {}),
			...(typeof c.action === "string" ? { action: c.action } : {}),
			...(typeof c.enabled === "boolean" ? { enabled: c.enabled } : {}),
			...(Array.isArray(c.apps) ? { apps: c.apps.filter((a): a is string => typeof a === "string") } : {}),
			added: c.added === true,
		};
	}
	return { kind: "none" };
}

/** A decision still in force: not undone, and a snooze not yet over. */
export function isActiveDecision(d: { action: string; undoneAt: Date | null; snoozeUntil: Date | null }, now = new Date()): boolean {
	if (d.undoneAt) return false;
	if (d.action === "snooze") return !!d.snoozeUntil && d.snoozeUntil.getTime() > now.getTime();
	return true;
}

export const queueKeyString = (k: { app: string; attack: string; rule: string; route: string }): string => JSON.stringify([k.app, k.attack, k.rule, k.route]);

/**
 * The grouping query: monitored (never blocked) events by app, attack type,
 * rule and route over the window, with counts, first and last seen and the
 * latest event's labels as the example. The snippet is read only when the
 * organisation stores content, and only one not past its own expiry; the
 * store masks it again before anyone sees it. Every query carries the
 * tenant's predicate; the app filter is a bound parameter.
 */
export function raspQueueQuery(tenantId: string, window: Window, options: { app?: string; apps?: string[]; withSnippet: boolean }): string {
	const t = tenantPredicate(tenantId);
	const snippet = options.withSnippet ? `, argMaxIf(snippet, occurred_at, snippet != '' AND snippet_expires_at > now()) AS example_snippet` : "";
	return `SELECT app, attack, rule, route, sum(count) AS events, toString(min(occurred_at)) AS first_seen, toString(max(occurred_at)) AS last_seen,
		groupUniqArray(4)(method) AS methods, argMax(event_id, occurred_at) AS example_event_id, argMax(sink, occurred_at) AS example_sink,
		argMax(input_key, occurred_at) AS example_input_key, argMax(source, occurred_at) AS example_source, argMax(language, occurred_at) AS example_language,
		argMax(framework, occurred_at) AS example_framework, argMax(cve, occurred_at) AS example_cve${snippet}
		FROM ${COLLECTOR_TABLES.raspEvents} FINAL
		WHERE ${t} AND decision = 'monitored' AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)}${options.apps?.length ? " AND has({apps:Array(String)}, app)" : options.app ? " AND app = {app:String}" : ""}
		GROUP BY app, attack, rule, route ORDER BY max(occurred_at) DESC, app, attack, rule, route LIMIT ${QUEUE_LIMIT}`;
}

/** A decision as the queue shows it. */
export type RaspQueueDecisionView = {
	id: string;
	app: string;
	attack: string;
	rule: string;
	route: string;
	action: StoredQueueAction;
	change: QueueChange;
	note: string | null;
	snoozeUntil: string | null;
	decidedAt: string;
	decidedBy: string | null;
};

/** One group of reported events. Never an input value; the snippet is masked (and only where content is stored). */
export type RaspQueueItem = QueueKey & {
	key: string;
	events: number;
	firstSeen: string;
	lastSeen: string;
	methods: string[];
	example: { eventId: string; sink: string; inputKey: string; source: string; language: string; framework: string; cve: string; snippet: string | null };
	/** The allow-list a false positive can go on, or null (then it is dismissed). */
	allowList: AllowListName | null;
	/** SHIELD: who reported it (the latest event's sink), so Block changes the right control. */
	source: QueueSource;
	canBlock: boolean;
	canPatch: boolean;
	/** The decision in force, if any. */
	decision: RaspQueueDecisionView | null;
	/** Reported again after a block, patch or allow entry: the SDK may not have the new config yet. */
	stillReported: boolean;
};

export type RaspQueueResponse = {
	items: RaspQueueItem[];
	/** Every decision in force, also those whose events are outside the window. */
	decisions: RaspQueueDecisionView[];
	canManage: boolean;
	storesContent: boolean;
	/** The events table is not there yet. */
	unavailable: boolean;
};
