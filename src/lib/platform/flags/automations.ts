import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { checkChange } from "@/lib/platform/change-control/settings";
import { CHANGE_COMMENT_FIELD } from "@/lib/platform/change-control/types";
import { consoleLog } from "@/utils/log";
import { applyAutomaticFlagChange, describeAction, parseFlagAction, type AutomaticDeps } from "./automatic";
import { FlagError } from "./errors";
import { audit, fieldsOf, findRow } from "./store";
import { AUTOMATION_TRIGGERS, type AutomaticOutcome, type AutomationTrigger, type AutomationView, type FlagAction } from "./types";

// SHIELD: feature flags — automatic flips. "When the Support budget reaches
// 90%, serve the cheaper model"; "when the jailbreak detection fires, switch
// the agent's tools off". An automation names a flag, an action and a
// trigger:
//
//   budget     fires once per budget period, the first time the budget's
//              measured spend reaches `threshold` percent of its amount
//              (the budgets job calls onBudgetMeasured after each measurement)
//   detection  fires when the detection rule raises an alert, at most once
//              per cooldownMinutes (the detection scan calls onDetectionFired)
//
// Firing goes through change control as the automation's author
// (automatic.ts): frozen, pending approval or applied, and alerted each way.
// The budget or rule must be in the same project and environment as the flag.

type Row = {
	id: string;
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	flagId: string;
	name: string;
	triggerType: string;
	budgetId: string | null;
	threshold: number | null;
	detectionRuleId: string | null;
	action: unknown;
	enabled: boolean;
	cooldownMinutes: number;
	lastFiredAt: Date | null;
	lastFiredKey: string | null;
	lastOutcome: string | null;
	createdByUserId: string;
	createdAt: Date;
	flag?: { key: string } | null;
};

export type AutomationScope = { organisationId: string; projectId: string; databaseConfigId: string; userId: string };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_PER_ENVIRONMENT = 100;

function bad(message: string, path: string): never {
	throw new FlagError(message, 400, { code: "automation_invalid", path });
}

async function viewsOf(rows: Row[]): Promise<AutomationView[]> {
	const budgetIds = rows.map((r) => r.budgetId).filter((x): x is string => !!x);
	const ruleIds = rows.map((r) => r.detectionRuleId).filter((x): x is string => !!x);
	const userIds = Array.from(new Set(rows.map((r) => r.createdByUserId)));
	const [budgets, rules, users] = await Promise.all([
		budgetIds.length ? prisma.budget.findMany({ where: { id: { in: budgetIds } }, select: { id: true, name: true, scopeType: true } }) : [],
		ruleIds.length ? prisma.detectionRule.findMany({ where: { id: { in: ruleIds } }, select: { id: true, name: true } }) : [],
		userIds.length ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, email: true } }) : [],
	]);
	const m = getMessage();
	// A person's budget is never named: the screens show that it is one.
	const budgetName = new Map(budgets.map((b) => [b.id, b.scopeType === "person" ? m.BUDGET_ALERT_PERSON_BUDGET : b.name]));
	const ruleName = new Map(rules.map((r) => [r.id, r.name]));
	const email = new Map(users.map((u) => [u.id, u.email]));
	return rows.map((r) => ({
		id: r.id,
		flagId: r.flagId,
		flagKey: r.flag?.key ?? "",
		name: r.name,
		triggerType: (AUTOMATION_TRIGGERS as readonly string[]).includes(r.triggerType) ? (r.triggerType as AutomationTrigger) : "budget",
		budgetId: r.budgetId,
		budgetName: r.budgetId ? (budgetName.get(r.budgetId) ?? null) : null,
		threshold: r.threshold,
		detectionRuleId: r.detectionRuleId,
		detectionRuleName: r.detectionRuleId ? (ruleName.get(r.detectionRuleId) ?? null) : null,
		action: r.action as FlagAction,
		enabled: r.enabled,
		cooldownMinutes: r.cooldownMinutes,
		lastFiredAt: r.lastFiredAt ? r.lastFiredAt.toISOString() : null,
		lastOutcome: (r.lastOutcome as AutomaticOutcome | null) ?? null,
		createdBy: email.get(r.createdByUserId) ?? null,
		createdAt: r.createdAt.toISOString(),
	}));
}

export async function listAutomations(databaseConfigId: string): Promise<AutomationView[]> {
	const rows = (await prisma.featureFlagAutomation.findMany({
		where: { databaseConfigId },
		orderBy: { createdAt: "desc" },
		take: MAX_PER_ENVIRONMENT,
		include: { flag: { select: { key: true } } },
	})) as Row[];
	return viewsOf(rows);
}

/** Choices for the form: this environment's budgets and detection rules. A person's budget is not named. */
export async function automationOptions(scope: AutomationScope) {
	const m = getMessage();
	const [budgets, rules] = await Promise.all([
		prisma.budget.findMany({ where: { organisationId: scope.organisationId, projectId: scope.projectId, databaseConfigId: scope.databaseConfigId }, select: { id: true, name: true, scopeType: true }, take: 500 }),
		prisma.detectionRule.findMany({ where: { organisationId: scope.organisationId, projectId: scope.projectId, databaseConfigId: scope.databaseConfigId }, select: { id: true, name: true }, take: 500 }),
	]);
	return {
		budgets: budgets.map((b) => ({ id: b.id, name: b.scopeType === "person" ? m.BUDGET_ALERT_PERSON_BUDGET : b.name })),
		detectionRules: rules.map((r) => ({ id: r.id, name: r.name })),
	};
}

type Parsed = {
	name: string;
	triggerType: AutomationTrigger;
	budgetId: string | null;
	threshold: number | null;
	detectionRuleId: string | null;
	action: FlagAction;
	enabled: boolean;
	cooldownMinutes: number;
};

async function parseAutomation(scope: AutomationScope, body: Record<string, unknown>, variations: string[]): Promise<Parsed> {
	const m = getMessage();
	const name = typeof body.name === "string" ? body.name.trim() : "";
	if (!name || name.length > 120) bad(m.FLAG_ERRORS.name_required, "name");
	if (!(AUTOMATION_TRIGGERS as readonly string[]).includes(String(body.triggerType))) bad(m.FLAG_AUTOMATION_TRIGGER_INVALID, "triggerType");
	const triggerType = body.triggerType as AutomationTrigger;
	const action = parseFlagAction(body.action, variations);
	if (!action) bad(m.FLAG_AUTOMATIC_ACTION_INVALID, "action");
	const enabled = body.enabled === undefined ? true : body.enabled;
	if (typeof enabled !== "boolean") bad(m.MALFORMED_INPUTS, "enabled");
	const cooldown = body.cooldownMinutes === undefined ? 60 : body.cooldownMinutes;
	if (typeof cooldown !== "number" || !Number.isInteger(cooldown) || cooldown < 1 || cooldown > 10080) bad(m.FLAG_AUTOMATION_COOLDOWN_INVALID, "cooldownMinutes");
	const sameScope = { organisationId: scope.organisationId, projectId: scope.projectId, databaseConfigId: scope.databaseConfigId };
	if (triggerType === "budget") {
		const budgetId = String(body.budgetId ?? "");
		const threshold = body.threshold;
		if (typeof threshold !== "number" || !Number.isInteger(threshold) || threshold < 1 || threshold > 1000) bad(m.FLAG_AUTOMATION_THRESHOLD_INVALID, "threshold");
		// The budget must be this environment's: another's is not found, never referenced.
		const budget = ID.test(budgetId) ? await prisma.budget.findFirst({ where: { id: budgetId, ...sameScope }, select: { id: true } }) : null;
		if (!budget) bad(m.FLAG_AUTOMATION_BUDGET_UNKNOWN, "budgetId");
		return { name, triggerType, budgetId, threshold: threshold as number, detectionRuleId: null, action, enabled, cooldownMinutes: cooldown };
	}
	const ruleId = String(body.detectionRuleId ?? "");
	const rule = ID.test(ruleId) ? await prisma.detectionRule.findFirst({ where: { id: ruleId, ...sameScope }, select: { id: true } }) : null;
	if (!rule) bad(m.FLAG_AUTOMATION_RULE_UNKNOWN, "detectionRuleId");
	return { name, triggerType, budgetId: null, threshold: null, detectionRuleId: ruleId, action, enabled, cooldownMinutes: cooldown };
}

const FIELDS = new Set(["flagId", "name", "triggerType", "budgetId", "threshold", "detectionRuleId", "action", "enabled", "cooldownMinutes", CHANGE_COMMENT_FIELD]);

function checkFields(body: unknown): Record<string, unknown> {
	const m = getMessage();
	if (!isRecord(body)) throw new FlagError(m.MALFORMED_INPUTS, 400);
	const unknown = Object.keys(body).find((k) => !FIELDS.has(k));
	if (unknown) throw new FlagError(m.FLAG_ERRORS.unknown_field, 400, { code: "unknown_field", path: unknown });
	return body;
}

/** Makes an automation: a change in itself, so a freeze and the comment rule apply. */
export async function createAutomation(scope: AutomationScope, raw: unknown): Promise<AutomationView | Response> {
	const m = getMessage();
	const body = checkFields(raw);
	const flag = await findRow(scope.databaseConfigId, String(body.flagId ?? ""));
	if (flag.archived) throw new FlagError(m.FLAG_ARCHIVED_READ_ONLY, 409);
	const parsed = await parseAutomation(scope, body, fieldsOf(flag).variations.map((v) => v.key));
	if ((await prisma.featureFlagAutomation.count({ where: { databaseConfigId: scope.databaseConfigId } })) >= MAX_PER_ENVIRONMENT) throw new FlagError(m.FLAG_AUTOMATION_TOO_MANY, 400);
	const [stopped] = await checkChange(scope.organisationId, scope.userId, body[CHANGE_COMMENT_FIELD]);
	if (stopped) return stopped;
	const row = (await prisma.featureFlagAutomation.create({
		data: {
			organisationId: scope.organisationId,
			projectId: scope.projectId,
			databaseConfigId: scope.databaseConfigId,
			flagId: flag.id,
			...parsed,
			action: parsed.action as unknown as Prisma.InputJsonValue,
			createdByUserId: scope.userId,
		},
		include: { flag: { select: { key: true } } },
	})) as Row;
	await audit("feature-flag.automation.create", scope, flag.id, { key: flag.key, automation: row.id, trigger: parsed.triggerType, action: parsed.action.kind });
	return (await viewsOf([row]))[0];
}

async function findAutomation(databaseConfigId: string, id: string): Promise<Row> {
	if (!ID.test(id)) throw new FlagError(getMessage().FLAG_AUTOMATION_NOT_FOUND, 404);
	const row = (await prisma.featureFlagAutomation.findFirst({ where: { id, databaseConfigId }, include: { flag: { select: { key: true } } } })) as Row | null;
	if (!row) throw new FlagError(getMessage().FLAG_AUTOMATION_NOT_FOUND, 404);
	return row;
}

/** Switches an automation on or off. Its author stays the person who made it. */
export async function setAutomationEnabled(scope: AutomationScope, id: string, raw: unknown): Promise<AutomationView | Response> {
	const m = getMessage();
	if (!isRecord(raw) || typeof raw.enabled !== "boolean") throw new FlagError(m.MALFORMED_INPUTS, 400);
	const row = await findAutomation(scope.databaseConfigId, id);
	const [stopped] = await checkChange(scope.organisationId, scope.userId, raw[CHANGE_COMMENT_FIELD]);
	if (stopped) return stopped;
	await prisma.featureFlagAutomation.updateMany({ where: { id: row.id, databaseConfigId: scope.databaseConfigId }, data: { enabled: raw.enabled } });
	await audit(`feature-flag.automation.${raw.enabled ? "enable" : "disable"}`, scope, row.flagId, { key: row.flag?.key ?? "", automation: row.id });
	return (await viewsOf([{ ...row, enabled: raw.enabled }]))[0];
}

export async function deleteAutomation(scope: AutomationScope, id: string, raw: unknown): Promise<{ deleted: true } | Response> {
	const row = await findAutomation(scope.databaseConfigId, id);
	const [stopped] = await checkChange(scope.organisationId, scope.userId, isRecord(raw) ? raw[CHANGE_COMMENT_FIELD] : undefined);
	if (stopped) return stopped;
	await prisma.featureFlagAutomation.deleteMany({ where: { id: row.id, databaseConfigId: scope.databaseConfigId } });
	await audit("feature-flag.automation.delete", scope, row.flagId, { key: row.flag?.key ?? "", automation: row.id });
	return { deleted: true };
}

// ------------------------------------------------------------------ firing

async function fire(row: Row, firedKey: string, reason: string, now: Date, deps: AutomaticDeps) {
	// Claimed first: of two workers, one fires it.
	const { count } = await prisma.featureFlagAutomation.updateMany({
		where: { id: row.id, enabled: true, OR: [{ lastFiredKey: null }, { lastFiredKey: { not: firedKey } }] },
		data: { lastFiredKey: firedKey, lastFiredAt: now },
	});
	if (count !== 1) return;
	const result = await applyAutomaticFlagChange(
		{
			organisationId: row.organisationId,
			projectId: row.projectId,
			databaseConfigId: row.databaseConfigId,
			flagId: row.flagId,
			authorUserId: row.createdByUserId,
			action: row.action as FlagAction,
			source: row.triggerType === "detection" ? "detection" : "budget",
			sourceId: row.id,
			reason,
			dedupeKey: `flag-automation:${row.id}:${firedKey}`,
		},
		{ ...deps, now }
	);
	// A freeze held it: it may fire again for the same trigger once the freeze lifts.
	await prisma.featureFlagAutomation.update({ where: { id: row.id }, data: { lastOutcome: result.outcome, ...(result.outcome === "frozen" ? { lastFiredKey: null } : {}) } });
}

/** Called by the budgets job after it measures a budget: fires the automations whose threshold the spend has reached this period. */
export async function onBudgetMeasured(
	budget: { id: string; organisationId: string; projectId: string; databaseConfigId: string; name: string; scopeType: string },
	snapshot: { periodKey: string; spent: number; amount: number },
	deps: AutomaticDeps = {}
): Promise<void> {
	try {
		if (!(snapshot.amount > 0)) return;
		const percent = (snapshot.spent / snapshot.amount) * 100;
		const rows = (await prisma.featureFlagAutomation.findMany({
			where: { triggerType: "budget", budgetId: budget.id, enabled: true, organisationId: budget.organisationId, projectId: budget.projectId, databaseConfigId: budget.databaseConfigId },
			take: 50,
		})) as Row[];
		const m = getMessage();
		const name = budget.scopeType === "person" ? m.BUDGET_ALERT_PERSON_BUDGET : budget.name;
		for (const row of rows) {
			if (row.threshold === null || percent < row.threshold) continue;
			const key = `${snapshot.periodKey}:${row.threshold}`;
			if (row.lastFiredKey === key) continue;
			await fire(row, key, m.FLAG_AUTOMATION_BUDGET_REASON(row.name, name, row.threshold, describeAction(row.action as FlagAction)), deps.now ?? new Date(), deps);
		}
	} catch (err) {
		consoleLog(`Flag automations for budget ${budget.id} did not run: ${err instanceof Error ? err.name : "error"}`);
	}
}

/** Called by the detection scan when a rule raised alerts this run. */
export async function onDetectionFired(
	rule: { id: string; organisationId: string; projectId: string; databaseConfigId: string; name: string },
	now = new Date(),
	deps: AutomaticDeps = {}
): Promise<void> {
	try {
		const rows = (await prisma.featureFlagAutomation.findMany({
			where: { triggerType: "detection", detectionRuleId: rule.id, enabled: true, organisationId: rule.organisationId, projectId: rule.projectId, databaseConfigId: rule.databaseConfigId },
			take: 50,
		})) as Row[];
		const m = getMessage();
		for (const row of rows) {
			if (row.lastFiredAt && now.getTime() - row.lastFiredAt.getTime() < row.cooldownMinutes * 60_000) continue;
			// One key per cooldown window, so the claim in fire() lets one worker through.
			const key = `w${Math.floor(now.getTime() / (row.cooldownMinutes * 60_000))}`;
			await fire(row, key, m.FLAG_AUTOMATION_DETECTION_REASON(row.name, rule.name, describeAction(row.action as FlagAction)), now, { ...deps, now });
		}
	} catch (err) {
		consoleLog(`Flag automations for detection rule ${rule.id} did not run: ${err instanceof Error ? err.name : "error"}`);
	}
}
