import { Prisma } from "@prisma/client";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { num, type Window } from "@/lib/platform/collector/queries";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { cleanFreeText, cleanMachineText } from "@/lib/platform/retention/events";
import prisma from "@/lib/prisma";
import {
	MAX_NOTE_LENGTH,
	allowListFor,
	applyEdgeDeceptionBlock,
	applyQueueDecision,
	canBlockFrom,
	changesDeception,
	changesSettings,
	isActiveDecision,
	queueKeyString,
	raspQueueQuery,
	sourceOfSink,
	storedQueueChange,
	undoEdgeDeception,
	undoQueueChange,
	type DecisionRefusal,
	type QueueChange,
	type QueueDecisionInput,
	type QueueKey,
	type RaspQueueDecisionView,
	type RaspQueueItem,
	type RaspQueueResponse,
	type StoredQueueAction,
} from "./queue";
import type { RaspCustomRule } from "./custom-rules";
import { settingsOfRow } from "./settings";
import { defaultRaspSettings, isRaspAttackType, type RaspSettings } from "./types";
import { readStoredEdgeWaf, type EdgeClientAction } from "@/lib/platform/edge/waf-settings";

// SHIELD: RASP decision queue — reads the groups from the collector's RASP
// events and keeps the decisions. Every read and write is the caller's
// current environment (a database config of the current project, resolved by
// the route, never taken from the request). A decision and the settings
// change it makes are written in one serializable transaction, so two
// reviewers cannot both change the same app's settings from stale copies.

const STORED_ACTIONS: readonly StoredQueueAction[] = ["block", "patch", "allow", "dismiss", "snooze", "rule", "behavior"];
/** Decisions in force read per request. */
const MAX_DECISIONS = 500;
const SNIPPET_MAX = 64;

type Row = Record<string, unknown>;
export type DecisionRow = {
	id: string;
	app: string;
	attack: string;
	rule: string;
	route: string;
	action: string;
	change: unknown;
	note: string | null;
	snoozeUntil: Date | null;
	decidedByUserId: string | null;
	undoneAt: Date | null;
	createdAt: Date;
};

const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

/** The reviewer's note as it may be kept: secrets tokenised, bounded. */
export const cleanNote = (note: string): string | null => (note ? cleanFreeText(note, { maskPii: false }, MAX_NOTE_LENGTH) || null : null);

export function view(row: DecisionRow, names: Map<string, string>): RaspQueueDecisionView {
	return {
		id: row.id,
		app: row.app,
		attack: row.attack,
		rule: row.rule,
		route: row.route,
		action: (STORED_ACTIONS as readonly string[]).includes(row.action) ? (row.action as StoredQueueAction) : "dismiss",
		change: storedQueueChange(row.change),
		note: row.note,
		snoozeUntil: row.snoozeUntil ? row.snoozeUntil.toISOString() : null,
		decidedAt: row.createdAt.toISOString(),
		decidedBy: row.decidedByUserId ? names.get(row.decidedByUserId) || null : null,
	};
}

export async function readerNames(ids: string[]): Promise<Map<string, string>> {
	const unique = Array.from(new Set(ids.filter(Boolean)));
	if (!unique.length) return new Map();
	const users = await prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true, email: true } });
	return new Map(users.map((u) => [u.id, u.name || u.email || u.id]));
}

/** Parses ClickHouse's time text ("2026-10-29 12:00:00", UTC) to a Date. */
const chTime = (text: string): Date | null => {
	if (!text) return null;
	const d = new Date(`${text.replace(" ", "T")}${/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? "" : "Z"}`);
	return Number.isNaN(d.getTime()) ? null : d;
};

/** The queue for one environment over a window: groups of reported events, with the decision in force on each. */
export async function getRaspQueue(
	databaseConfigId: string,
	window: Window,
	// SHIELD: app identity — `apps`: every name the app goes by (lib/security/app-aliases.ts), in place of `app`.
	options: { app?: string; apps?: string[]; storesContent: boolean; canManage: boolean },
	now = new Date()
): Promise<RaspQueueResponse> {
	const apps = options.apps?.length ? options.apps : undefined;
	const query = raspQueueQuery(databaseConfigId, window, { app: options.app, apps, withSnippet: options.storesContent });
	if (!query.includes(tenantPredicate(databaseConfigId))) throw new Error("A collector query was about to run without its tenant filter.");

	let rows: Row[] = [];
	let unavailable = false;
	const { data, err } = await intelligenceDataCollector({ query, query_params: apps ? { apps } : options.app ? { app: options.app } : {} }, "query", databaseConfigId);
	if (err) {
		if (!isMissingTable(err)) throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
		unavailable = true;
	} else {
		rows = (data || []) as Row[];
	}

	const decisionRows = (await prisma.raspQueueDecision.findMany({
		where: { databaseConfigId, undoneAt: null, ...(apps ? { app: { in: apps } } : options.app ? { app: options.app } : {}) },
		orderBy: { createdAt: "desc" },
		take: MAX_DECISIONS,
	})) as DecisionRow[];
	const active = decisionRows.filter((d) => isActiveDecision(d, now));
	const names = await readerNames(active.map((d) => d.decidedByUserId || ""));
	const decisions = active.map((d) => view(d, names));
	const byKey = new Map<string, { view: RaspQueueDecisionView; row: DecisionRow }>();
	active.forEach((row, i) => {
		// SHIELD: behavior profiles — a behavior decision is about one shape, never the whole group.
		if (row.action === "behavior") return;
		const key = queueKeyString(row);
		if (!byKey.has(key)) byKey.set(key, { view: decisions[i], row });
	});

	const items: RaspQueueItem[] = [];
	for (const r of rows) {
		const attack = str(r.attack);
		if (!isRaspAttackType(attack)) continue;
		const key = { app: str(r.app), attack, rule: str(r.rule), route: str(r.route) };
		const decided = byKey.get(queueKeyString(key)) || null;
		const lastSeen = str(r.last_seen);
		const last = chTime(lastSeen);
		const source = sourceOfSink(str(r.example_sink));
		const snippet = options.storesContent && str(r.example_snippet) ? cleanMachineText(str(r.example_snippet), { maskPii: true }, SNIPPET_MAX) : null;
		items.push({
			...key,
			key: queueKeyString(key),
			events: num(r.events),
			firstSeen: chTime(str(r.first_seen))?.toISOString() || str(r.first_seen),
			lastSeen: last?.toISOString() || lastSeen,
			methods: (Array.isArray(r.methods) ? r.methods : []).map(str).filter(Boolean).sort(),
			example: {
				eventId: str(r.example_event_id),
				sink: str(r.example_sink),
				inputKey: str(r.example_input_key),
				source: str(r.example_source),
				language: str(r.example_language),
				framework: str(r.example_framework),
				cve: str(r.example_cve),
				snippet: snippet || null,
			},
			allowList: allowListFor(attack, key.rule),
			source,
			canBlock: canBlockFrom(attack, source),
			canPatch: !!key.route,
			decision: decided?.view || null,
			stillReported: !!decided && ["block", "patch", "allow"].includes(decided.row.action) && !!last && last.getTime() > decided.row.createdAt.getTime(),
		});
	}
	return { items, decisions, canManage: options.canManage, storesContent: options.storesContent, unavailable };
}

type Tx = Prisma.TransactionClient;

async function readSettings(tx: Tx, databaseConfigId: string, app: string): Promise<RaspSettings> {
	const row = await tx.raspSetting.findUnique({ where: { databaseConfigId_app: { databaseConfigId, app } } });
	return row ? settingsOfRow(row) : defaultRaspSettings(app);
}

/** Writes the whole settings row, route patches included (saveRaspSettings leaves those alone); the decoys only when asked. */
async function writeSettings(tx: Tx, databaseConfigId: string, settings: RaspSettings, userId: string | null, options: { deception?: boolean } = {}): Promise<RaspSettings> {
	const data = {
		enabled: settings.enabled,
		killSwitch: settings.killSwitch,
		snippets: settings.snippets,
		mode: settings.mode,
		attacks: settings.attacks,
		allowCommands: settings.allow.commands,
		allowHosts: settings.allow.outboundHosts,
		allowFileRoots: settings.allow.fileRoots,
		sinks: settings.sinks,
		patches: settings.patches || [],
		// SHIELD: a decoy block raises the decoys' own action too (queue.ts).
		...(options.deception ? { deception: (settings.deception ?? {}) as unknown as Prisma.InputJsonValue } : {}),
		updatedByUserId: userId,
	};
	const row = await tx.raspSetting.upsert({
		where: { databaseConfigId_app: { databaseConfigId, app: settings.app } },
		create: { databaseConfigId, app: settings.app, ...data },
		update: data,
	});
	return settingsOfRow(row);
}

/** The parts of settings a decision may change, for the audit record (no sink rule bodies or decoy paths). */
export function settingsDigest(s: RaspSettings) {
	return { mode: s.mode, attacks: s.attacks, allow: s.allow, patches: (s.patches || []).map((p) => p.id), ...(s.deception ? { deceptionAction: s.deception.action } : {}) };
}

/**
 * SHIELD: decisions in one place — the environment's Edge decoy action,
 * read and written under a row lock in the decision's transaction (as
 * "Block this IP" edits the same row, lib/platform/edge/block-address.ts).
 * Enrolled Edge instances pick it up with their next policy read.
 */
async function lockEdgeWaf(tx: Tx, databaseConfigId: string) {
	await tx.edgeSettings.upsert({ where: { databaseConfigId }, create: { databaseConfigId }, update: {} });
	await tx.$queryRaw(Prisma.sql`SELECT 1 FROM edge_settings WHERE database_config_id = ${databaseConfigId} FOR UPDATE`);
	const row = await tx.edgeSettings.findUnique({ where: { databaseConfigId }, select: { waf: true } });
	return readStoredEdgeWaf(row?.waf ?? null);
}

async function writeEdgeDeceptionAction(tx: Tx, databaseConfigId: string, waf: ReturnType<typeof readStoredEdgeWaf>, action: EdgeClientAction | null, userId: string | null) {
	const updated = { ...waf, deception: { ...waf.deception, action } };
	await tx.edgeSettings.update({ where: { databaseConfigId }, data: { waf: updated as unknown as Prisma.InputJsonValue, ...(userId ? { updatedByUserId: userId } : {}) } });
}

export type DecideResult =
	| { ok: true; decision: RaspQueueDecisionView; change: QueueChange; before: RaspSettings; after: RaspSettings }
	| { ok: false; reason: "conflict" | DecisionRefusal };

/** Records a decision and makes its settings change, in one transaction. */
export async function decideQueueItem(databaseConfigId: string, input: QueueDecisionInput, userId: string | null, patchTitle: string, now = new Date()): Promise<DecideResult> {
	const result = await decideInTransaction(databaseConfigId, input, userId, patchTitle, now);
	// SHIELD: virtual patching — an allow or dismiss on an app's virtual patches steps a promoted block back to monitor (patch-feed/promote-run.ts). Never throws.
	if (result.ok && (result.decision.action === "allow" || result.decision.action === "dismiss")) {
		try {
			const { demoteOnDecision } = await import("@/lib/security/patch-feed/promote-run");
			await demoteOnDecision(databaseConfigId, { app: input.app, attack: input.attack, action: result.decision.action }, now);
		} catch {
			// The decision stands; the next run's checks still see it.
		}
	}
	return result;
}

async function decideInTransaction(databaseConfigId: string, input: QueueDecisionInput, userId: string | null, patchTitle: string, now: Date): Promise<DecideResult> {
	return prisma.$transaction(
		async (tx) => {
			const existing = (await tx.raspQueueDecision.findMany({
				where: { databaseConfigId, app: input.app, attack: input.attack, rule: input.rule, route: input.route, undoneAt: null },
			})) as DecisionRow[];
			if (existing.some((d) => isActiveDecision(d, now))) return { ok: false as const, reason: "conflict" as const };

			const before = await readSettings(tx, databaseConfigId, input.app);
			let applied = applyQueueDecision(before, input, patchTitle, now);
			// SHIELD: decisions in one place — an Edge decoy group is blocked at Edge.
			if (!applied.ok && applied.refusal === "edge_not_blockable" && input.attack === "deception") {
				const waf = await lockEdgeWaf(tx, databaseConfigId);
				const edge = applyEdgeDeceptionBlock(waf.deception.action);
				if (waf.deception.action !== edge.action) await writeEdgeDeceptionAction(tx, databaseConfigId, waf, edge.action, userId);
				applied = { ok: true, action: "block", settings: before, change: edge.change, snoozeUntil: null };
			}
			if (!applied.ok) return { ok: false as const, reason: applied.refusal };
			const after = changesSettings(applied.change)
				? await writeSettings(tx, databaseConfigId, applied.settings, userId, { deception: changesDeception(applied.change) })
				: before;
			const row = (await tx.raspQueueDecision.create({
				data: {
					databaseConfigId,
					app: input.app,
					attack: input.attack,
					rule: input.rule,
					route: input.route,
					action: applied.action,
					change: applied.change as unknown as Prisma.InputJsonValue,
					note: cleanNote(input.note),
					snoozeUntil: applied.snoozeUntil,
					decidedByUserId: userId,
				},
			})) as DecisionRow;
			const names = await readerNames(userId ? [userId] : []);
			return { ok: true as const, decision: view(row, names), change: applied.change, before, after };
		},
		{ isolationLevel: "Serializable" }
	);
}

export type UndoResult =
	| { ok: true; decision: RaspQueueDecisionView; change: QueueChange; before: RaspSettings | null; after: RaspSettings | null }
	| { ok: false; reason: "not_found" | "conflict" | "edge_forbidden" };

/**
 * Undoes a decision of this environment: puts back what it changed and marks
 * it undone. SHIELD: an Edge decoy block changed Edge's settings, so undoing
 * one also needs the Edge permission (`canEditEdge`).
 */
export async function undoQueueDecision(databaseConfigId: string, id: string, userId: string | null, now = new Date(), options: { canEditEdge?: boolean } = {}): Promise<UndoResult> {
	return prisma.$transaction(
		async (tx) => {
			// Scoped by the environment as well as the id: another project's decision reads as not found.
			const row = (await tx.raspQueueDecision.findFirst({ where: { id, databaseConfigId, undoneAt: null } })) as DecisionRow | null;
			if (!row) return { ok: false as const, reason: "not_found" as const };
			const change = storedQueueChange(row.change);
			if (change.kind === "edge_deception" && !options.canEditEdge) return { ok: false as const, reason: "edge_forbidden" as const };
			let before: RaspSettings | null = null;
			let after: RaspSettings | null = null;
			// SHIELD: behavior profiles — put the profile back as it was (behavior-store.ts).
			if (change.kind === "behavior") {
				const { undoBehaviorChange } = await import("./behavior-store");
				if (!(await undoBehaviorChange(tx, databaseConfigId, row.app, row.id, change, userId, now))) return { ok: false as const, reason: "conflict" as const };
			}
			if (change.kind === "custom_rule" && change.added) {
				// SHIELD: RASP learning mode — remove the rule it added, unless someone has changed any part of it since.
				// SHIELD: security rules engine — the rule is the rule set's (rules/learned.ts); a row of the old table only until the import.
				const { learnedRule, removeLearnedRule } = await import("@/lib/security/rules/learned");
				const held = await learnedRule(tx, databaseConfigId, change.ruleId);
				if (held && learnedRuleEdited(held.custom, change)) return { ok: false as const, reason: "conflict" as const };
				if (held) await removeLearnedRule(tx, databaseConfigId, held.rule.id, userId);
				const rule = await tx.raspCustomRule.findFirst({ where: { databaseConfigId, ruleId: change.ruleId } });
				if (rule && learnedRuleEdited(rule, change)) return { ok: false as const, reason: "conflict" as const };
				if (rule) await tx.raspCustomRule.delete({ where: { id: rule.id } });
			}
			if (change.kind === "edge_deception") {
				// SHIELD: one decoy action for the whole environment, so every app's Edge decoy blocks count.
				const others = ((await tx.raspQueueDecision.findMany({
					where: { databaseConfigId, undoneAt: null, id: { not: row.id } },
					orderBy: { createdAt: "asc" },
				})) as DecisionRow[])
					.filter((d) => isActiveDecision(d, now))
					.map((d) => ({ id: d.id, change: storedQueueChange(d.change) }));
				const waf = await lockEdgeWaf(tx, databaseConfigId);
				const undone = undoEdgeDeception(waf.deception.action, change, others);
				if (undone.conflict) return { ok: false as const, reason: "conflict" as const };
				if (undone.action !== waf.deception.action) await writeEdgeDeceptionAction(tx, databaseConfigId, waf, undone.action, userId);
				for (const heir of undone.handOver) {
					await tx.raspQueueDecision.update({ where: { id: heir.id }, data: { change: heir.change as unknown as Prisma.InputJsonValue } });
				}
			}
			if (changesSettings(change)) {
				// The app's other decisions in force, oldest first: a value one of them still relies on stays.
				const others = ((await tx.raspQueueDecision.findMany({
					where: { databaseConfigId, app: row.app, undoneAt: null, id: { not: row.id } },
					orderBy: { createdAt: "asc" },
				})) as DecisionRow[])
					.filter((d) => isActiveDecision(d, now))
					.map((d) => ({ id: d.id, change: storedQueueChange(d.change) }));
				before = await readSettings(tx, databaseConfigId, row.app);
				const undone = undoQueueChange(before, change, others);
				if (undone.conflict) return { ok: false as const, reason: "conflict" as const };
				after = await writeSettings(tx, databaseConfigId, undone.settings, userId, { deception: changesDeception(change) });
				for (const heir of undone.handOver) {
					await tx.raspQueueDecision.update({ where: { id: heir.id }, data: { change: heir.change as unknown as Prisma.InputJsonValue } });
				}
			}
			const updated = (await tx.raspQueueDecision.update({ where: { id: row.id }, data: { undoneAt: now, undoneByUserId: userId } })) as DecisionRow;
			const names = await readerNames(updated.decidedByUserId ? [updated.decidedByUserId] : []);
			return { ok: true as const, decision: view(updated, names), change, before, after };
		},
		{ isolationLevel: "Serializable" }
	);
}

/** Whether a learned rule's row differs from what the decision added (a field the decision did not record is not compared). */
export function learnedRuleEdited(
	row: { expression: string; name: string; action: string; enabled: boolean; apps: string[] | null },
	change: Extract<QueueChange, { kind: "custom_rule" }>
): boolean {
	if (row.expression !== change.expression) return true;
	if (change.name !== undefined && row.name !== change.name) return true;
	if (change.action !== undefined && row.action !== change.action) return true;
	if (change.enabled !== undefined && row.enabled !== change.enabled) return true;
	if (change.apps !== undefined && JSON.stringify([...(row.apps || [])].sort()) !== JSON.stringify([...change.apps].sort())) return true;
	return false;
}

export type DecideRuleResult =
	| { ok: true; decision: RaspQueueDecisionView; change: QueueChange; rule: RaspCustomRule }
	| { ok: false; reason: "conflict" | "rule_exists" | "rules_full" };

/**
 * SHIELD: RASP learning mode — records a decision that adds a custom rule (an
 * accepted rule suggestion) and adds it at the end of the environment's
 * rules, in one transaction. The signed config picks the rule up like any
 * saved rule; undo removes it (undoQueueDecision).
 */
export async function decideCustomRule(databaseConfigId: string, key: QueueKey, rule: RaspCustomRule, note: string, userId: string | null, now = new Date()): Promise<DecideRuleResult> {
	// SHIELD: security rules engine — the old custom rules move into the rule set first.
	await (await import("@/lib/security/rules/import")).importQuietly(databaseConfigId, userId);
	return prisma.$transaction(
		async (tx) => {
			const existing = (await tx.raspQueueDecision.findMany({
				where: { databaseConfigId, app: key.app, attack: key.attack, rule: key.rule, route: key.route, undoneAt: null },
			})) as DecisionRow[];
			if (existing.some((d) => isActiveDecision(d, now))) return { ok: false as const, reason: "conflict" as const };
			// SHIELD: security rules engine — an accepted suggestion is a rule of the rule set (rules/learned.ts).
			if (await tx.raspCustomRule.findFirst({ where: { databaseConfigId, ruleId: rule.id }, select: { id: true } })) return { ok: false as const, reason: "rule_exists" as const };
			const { addLearnedRule } = await import("@/lib/security/rules/learned");
			const refused = await addLearnedRule(tx, databaseConfigId, rule, userId);
			if (refused) return { ok: false as const, reason: refused };
			const change: QueueChange = { kind: "custom_rule", ruleId: rule.id, expression: rule.expression, name: rule.name, action: rule.action, enabled: rule.enabled, apps: [...rule.apps], added: true };
			const row = (await tx.raspQueueDecision.create({
				data: {
					databaseConfigId,
					app: key.app,
					attack: key.attack,
					rule: key.rule,
					route: key.route,
					action: "rule",
					change: change as unknown as Prisma.InputJsonValue,
					note: cleanNote(note),
					snoozeUntil: null,
					decidedByUserId: userId,
				},
			})) as DecisionRow;
			const names = await readerNames(userId ? [userId] : []);
			return { ok: true as const, decision: view(row, names), change, rule };
		},
		{ isolationLevel: "Serializable" }
	);
}
