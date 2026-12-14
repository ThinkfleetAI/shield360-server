import { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { alertKinds, isAlertSeverity } from "@/lib/alerts/kinds";
import { AlertError, type AlertScope } from "@/lib/alerts/scope";
import { RULE_TYPE_DEFINITIONS, isSpanRuleType, parseRuleInput, type RuleInput } from "@/lib/alerts/rules/types";
// SHIELD: span rule templates for the rule form.
import { alertRuleTemplates } from "@/lib/alerts/rules/templates";
// SHIELD: span rules — a cap on enabled span rules per data source.
import { SPAN_RULE_LIMITS } from "@/lib/alerts/span-rules/fields";
import {
	encryptChannelSecret,
	maskSecret,
	parseChannelInput,
	toChannelView,
	type ChannelInput,
} from "@/lib/alerts/channels/types";
import { emailSetup } from "@/lib/alerts/email/transport";
import { deliverySummary } from "@/lib/alerts/delivery-summary";
import { buildMessage } from "@/lib/alerts/delivery";
import { sendToChannel, type SendDeps } from "@/lib/alerts/channels/send";
import type { AlertStatusFilter, AlertView, AlertsMeta, AlertsOverviewSection, ChannelView, ConnectionView, RuleView } from "@/lib/alerts/shared";
import { decryptConnectionSecret, listSlackChannels, revokeSlackToken, slackApp, SlackInstallError, type SlackChannel, type SlackDeps } from "@/lib/alerts/connections/slack";
import { createConnectCode, deleteConnection, findConnection, listConnections } from "@/lib/alerts/connections/store";
import { listTeamChannels, teamsBot, type BotDeps, type TeamsBot } from "@/lib/alerts/connections/teams/bot";
import { parseQuietHours } from "@/lib/alerts/quiet-hours";
import { serviceOf } from "@/lib/incidents/policy";

// What the Alerts routes do, scoped to the caller's organisation and project.
//
// Every read and write names the organisation (and, for rules and the inbox,
// the project) in its WHERE clause, so an id from another organisation or
// project is simply not found — a 404, never a 403 that would confirm it
// exists. Channels belong to the organisation; rules and the inbox to the
// project the caller is in (organisation-wide alerts show in every project).

const ID = /^[A-Za-z0-9_-]{1,64}$/;

function requireId(id: unknown): string {
	if (typeof id !== "string" || !ID.test(id)) throw new AlertError(getMessage().ALERT_NOT_FOUND, 404);
	return id;
}

const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);

// ------------------------------------------------------------------ meta

export function alertsMeta(scope: Pick<AlertScope, "canManage">, env: Record<string, string | undefined> = process.env): AlertsMeta {
	const email = emailSetup(env);
	return {
		canManage: scope.canManage,
		email: email.available
			? { available: true, transport: email.transport, reason: null }
			: { available: false, transport: null, reason: email.reason },
		slackApp: !!slackApp(env),
		teamsBot: !!teamsBot(env),
		ruleTypes: Object.values(RULE_TYPE_DEFINITIONS).map((d) => ({
			type: d.type,
			kind: d.kind,
			defaultSeverity: d.defaultSeverity,
			defaults: d.defaults,
		})),
		kinds: alertKinds().map(({ kind, source, defaultSeverity, description }) => ({ kind, source, defaultSeverity, description })),
		templates: alertRuleTemplates(),
	};
}

// ----------------------------------------------------------------- inbox

/** The alerts a caller in this project sees: the project's own, and the organisation-wide ones. */
const inProject = (scope: Pick<AlertScope, "organisationId" | "projectId">) => ({
	organisationId: scope.organisationId,
	OR: [{ projectId: scope.projectId }, { projectId: null }],
});

export type InboxQuery = { status: AlertStatusFilter; severity?: string; kind?: string; cursor?: string; limit: number };

export function parseInboxQuery(params: URLSearchParams): [string | null, InboxQuery | null] {
	const m = getMessage();
	const status = (params.get("status") || "open") as AlertStatusFilter;
	if (!["open", "acknowledged", "resolved", "all"].includes(status)) return [m.ALERT_INVALID_FILTER, null];
	const severity = params.get("severity") || undefined;
	if (severity && !isAlertSeverity(severity)) return [m.ALERT_INVALID_SEVERITY, null];
	const kind = params.get("kind") || undefined;
	if (kind && !/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(kind)) return [m.ALERT_INVALID_FILTER, null];
	const cursor = params.get("cursor") || undefined;
	if (cursor && !ID.test(cursor)) return [m.ALERT_INVALID_FILTER, null];
	const limit = Math.min(Math.max(Number(params.get("limit")) || 50, 1), 100);
	return [null, { status, severity, kind, cursor, limit }];
}

const STATUS_WHERE: Record<AlertStatusFilter, object> = {
	open: { status: "firing", acknowledgedAt: null },
	acknowledged: { status: "firing", acknowledgedAt: { not: null } },
	resolved: { status: "resolved" },
	all: {},
};

type AlertRowWithDeliveries = NonNullable<Awaited<ReturnType<typeof prisma.alertEvent.findFirst>>> & {
	deliveries?: { status: string }[];
};

export function toAlertView(row: AlertRowWithDeliveries): AlertView {
	const deliveries = row.deliveries || [];
	return {
		id: row.id,
		kind: row.kind,
		severity: isAlertSeverity(row.severity) ? row.severity : "warning",
		status: row.status === "resolved" ? "resolved" : "firing",
		title: row.title,
		body: row.body,
		link: row.link,
		ruleId: row.ruleId,
		projectId: row.projectId,
		occurrences: row.occurrences,
		value: row.value,
		attributes: (row.attributes || {}) as AlertView["attributes"],
		firedAt: row.firedAt.toISOString(),
		lastSeenAt: row.lastSeenAt.toISOString(),
		resolvedAt: iso(row.resolvedAt),
		acknowledgedAt: iso(row.acknowledgedAt),
		acknowledgedByEmail: row.acknowledgedByEmail,
		// SHIELD: alert silences.
		acknowledgedUntil: iso(row.acknowledgedUntil),
		acknowledgedSticky: !!row.acknowledgedSticky,
		snoozedUntil: iso(row.snoozedUntil),
		snoozedByEmail: row.snoozedByEmail ?? null,
		inMaintenance: !!row.maintenanceWindowId,
		flapping: !!row.flapping,
		escalatedAt: iso(row.escalatedAt),
		deliveries: deliverySummary(row.organisationId, deliveries),
	};
}

export async function listAlerts(scope: AlertScope, query: InboxQuery) {
	const where = {
		...inProject(scope),
		...STATUS_WHERE[query.status],
		...(query.severity ? { severity: query.severity } : {}),
		...(query.kind ? { kind: query.kind } : {}),
	};
	const [rows, open, acknowledged] = await Promise.all([
		prisma.alertEvent.findMany({
			where,
			orderBy: [{ firedAt: "desc" }, { id: "desc" }],
			take: query.limit + 1,
			...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
			include: { deliveries: { select: { status: true } } },
		}),
		prisma.alertEvent.count({ where: { ...inProject(scope), ...STATUS_WHERE.open } }),
		prisma.alertEvent.count({ where: { ...inProject(scope), ...STATUS_WHERE.acknowledged } }),
	]);
	const page = rows.slice(0, query.limit);
	return {
		items: page.map(toAlertView),
		nextCursor: rows.length > query.limit ? page[page.length - 1]?.id ?? null : null,
		counts: { open, acknowledged },
	};
}

// SHIELD: acknowledging, snoozing and bulk actions live in lib/alerts/actions.ts.

/** The Home overview's alerts card: how many are open, and the latest three. */
export async function alertsOverview(organisationId: string, projectId: string | null): Promise<AlertsOverviewSection> {
	const where = { organisationId, OR: [{ projectId }, { projectId: null }] };
	const [open, critical, latest] = await Promise.all([
		prisma.alertEvent.count({ where: { ...where, ...STATUS_WHERE.open } }),
		prisma.alertEvent.count({ where: { ...where, ...STATUS_WHERE.open, severity: "critical" } }),
		prisma.alertEvent.findMany({
			where,
			orderBy: [{ firedAt: "desc" }, { id: "desc" }],
			take: 3,
			select: { id: true, title: true, severity: true, status: true, firedAt: true, link: true },
		}),
	]);
	return {
		open,
		critical,
		latest: latest.map((a) => ({
			id: a.id,
			title: a.title,
			severity: isAlertSeverity(a.severity) ? a.severity : "warning",
			status: a.status === "resolved" ? "resolved" : "firing",
			firedAt: a.firedAt.toISOString(),
			link: a.link,
		})),
	};
}

/** SHIELD: Command — firing alerts attributed per app, read for at most this many alerts per project. */
export const FIRING_BY_SERVICE_LIMIT = 1000;

/**
 * SHIELD: Command — the firing alerts of one project (or, with a null
 * project, the organisation-wide ones), in total and per app ("" for none).
 * Per-app counts cover the latest FIRING_BY_SERVICE_LIMIT; `truncated` says
 * when there were more.
 */
export async function firingAlertsByService(
	organisationId: string,
	projectId: string | null
): Promise<{ total: number; byService: Map<string, number>; truncated: boolean }> {
	const where = { organisationId, projectId, status: "firing" };
	const [total, rows] = await Promise.all([
		prisma.alertEvent.count({ where }),
		prisma.alertEvent.findMany({ where, orderBy: [{ firedAt: "desc" }, { id: "desc" }], take: FIRING_BY_SERVICE_LIMIT, select: { attributes: true } }),
	]);
	const byService = new Map<string, number>();
	for (const row of rows) {
		const service = serviceOf(row);
		byService.set(service, (byService.get(service) || 0) + 1);
	}
	return { total, byService, truncated: total > rows.length };
}

// ----------------------------------------------------------------- rules

type RuleRow = NonNullable<Awaited<ReturnType<typeof prisma.alertRule.findFirst>>>;

function toRuleView(row: RuleRow, firing: boolean): RuleView {
	return {
		id: row.id,
		name: row.name,
		type: row.type,
		params: (row.params || {}) as Record<string, unknown>,
		severity: isAlertSeverity(row.severity) ? row.severity : "warning",
		enabled: row.enabled,
		channelIds: row.channelIds,
		cooldownMinutes: row.cooldownMinutes,
		quietHours: parseQuietHours(row.quietHours),
		lastEvaluatedAt: iso(row.lastEvaluatedAt),
		lastValue: row.lastValue,
		lastError: row.lastError,
		lastNotifiedAt: iso(row.lastNotifiedAt),
		// SHIELD: hysteresis, flap detection and escalation.
		fireAfter: row.fireAfter ?? 1,
		resolveAfter: row.resolveAfter ?? 1,
		flapThreshold: row.flapThreshold ?? null,
		flapWindowMinutes: row.flapWindowMinutes ?? 60,
		flapping: !!row.flapping,
		escalateAfterMinutes: row.escalateAfterMinutes ?? null,
		escalationChannelIds: row.escalationChannelIds ?? [],
		escalationRepeatMinutes: row.escalationRepeatMinutes ?? null,
		firing,
		createdAt: row.createdAt.toISOString(),
		updatedAt: row.updatedAt.toISOString(),
	};
}

const ruleWhere = (scope: AlertScope, id: string) => ({ id, organisationId: scope.organisationId, projectId: scope.projectId });

async function firingRuleIds(ruleIds: string[]): Promise<Set<string>> {
	if (!ruleIds.length) return new Set();
	const rows = await prisma.alertEvent.findMany({
		where: { ruleId: { in: ruleIds }, status: "firing", openKey: { not: null } },
		select: { ruleId: true },
	});
	return new Set(rows.map((r) => r.ruleId!).filter(Boolean));
}

/** Channels named by a rule must be this organisation's. */
async function checkChannels(scope: AlertScope, channelIds: string[]) {
	if (!channelIds.length) return;
	const found = await prisma.alertChannel.count({ where: { id: { in: channelIds }, organisationId: scope.organisationId } });
	if (found !== channelIds.length) throw new AlertError(getMessage().ALERT_RULE_UNKNOWN_CHANNEL, 400);
}

/**
 * SHIELD: span rules are checked on every span, so a data source may have at
 * most SPAN_RULE_LIMITS.maxRulesPerConfig of them enabled.
 */
async function checkSpanRuleLimit(databaseConfigId: string | null, input: Pick<RuleInput, "type" | "enabled">, excludeId?: string) {
	if (!input.enabled || !isSpanRuleType(input.type)) return;
	const enabled = await prisma.alertRule.count({
		where: {
			databaseConfigId,
			enabled: true,
			type: { in: Object.values(RULE_TYPE_DEFINITIONS).filter((d) => isSpanRuleType(d.type)).map((d) => d.type) },
			...(excludeId ? { id: { not: excludeId } } : {}),
		},
	});
	if (enabled >= SPAN_RULE_LIMITS.maxRulesPerConfig) throw new AlertError(getMessage().ALERT_RULE_SPAN_LIMIT(SPAN_RULE_LIMITS.maxRulesPerConfig), 400);
}

/**
 * SHIELD: anomaly and composite rules. A composite names 2 to 5 rules of the
 * same project, none of them composite. Turning on agent containment needs
 * the kill switch's own permission, in this environment, and records who did
 * (the rule acts as them when it fires); auto-actions stay off otherwise.
 */
async function checkActionRule(scope: AlertScope, input: RuleInput, ruleId?: string): Promise<RuleInput> {
	// SHIELD: an SLO burn-rate rule must name an SLO of the caller's environment.
	if (input.type === "slo_burn_rate") {
		const { checkSloRuleTarget } = await import("@/lib/alerts/rules/slo-burn-rule");
		await checkSloRuleTarget(scope, input.params);
		return input;
	}
	// SHIELD: query-threshold rules — the person saving must reach every source
	// the query reads (the rule reads as them), and an environment holds at most
	// QUERY_THRESHOLD_LIMITS.maxRulesPerConfig of them.
	if (input.type === "query_threshold") {
		const [{ checkQueryRuleAccess }, { QUERY_THRESHOLD_LIMITS }] = await Promise.all([import("@/lib/alerts/rules/query-threshold"), import("@/lib/alerts/rules/query-threshold-shared")]);
		await checkQueryRuleAccess(scope, input.params);
		if (!ruleId) {
			const count = await prisma.alertRule.count({ where: { databaseConfigId: scope.databaseConfigId, type: "query_threshold" } });
			if (count >= QUERY_THRESHOLD_LIMITS.maxRulesPerConfig) throw new AlertError(getMessage().ALERT_RULE_QUERY_LIMIT(QUERY_THRESHOLD_LIMITS.maxRulesPerConfig), 400);
		}
		return input;
	}
	if (input.type !== "behavior_anomaly" && input.type !== "composite") return input;
	const m = getMessage();
	if (input.type === "composite") {
		const ids = (input.params.ruleIds as string[]) || [];
		if (ruleId && ids.includes(ruleId)) throw new AlertError(m.ALERT_RULE_COMPOSITE_SELF, 400);
		const found = await prisma.alertRule.count({
			where: { id: { in: ids }, organisationId: scope.organisationId, projectId: scope.projectId, type: { not: "composite" } },
		});
		if (found !== ids.length) throw new AlertError(m.ALERT_RULE_COMPOSITE_UNKNOWN, 400);
	}
	const actions = { ...((input.params.autoActions as Record<string, unknown>) || {}) };
	if (actions.containAgent === true) {
		const { liveContainDeps } = await import("@/lib/platform/detections/contain");
		if (!(await liveContainDeps.mayContain(scope.userId, scope.databaseConfigId))) throw new AlertError(m.ALERT_RULE_CONTAIN_FORBIDDEN, 403);
		actions.containByUserId = scope.userId;
	} else {
		delete actions.containByUserId;
	}
	return { ...input, params: { ...input.params, autoActions: actions } };
}

/** SHIELD: the hysteresis, flap-detection and escalation columns of a rule. */
function ruleSilenceData(input: RuleInput) {
	return {
		fireAfter: input.fireAfter,
		resolveAfter: input.resolveAfter,
		flapThreshold: input.flapThreshold,
		flapWindowMinutes: input.flapWindowMinutes,
		escalateAfterMinutes: input.escalateAfterMinutes,
		escalationChannelIds: input.escalationChannelIds,
		escalationRepeatMinutes: input.escalationRepeatMinutes,
		// Detection turned off forgets the rule was flapping.
		...(input.flapThreshold === null ? { flapping: false, flappingSince: null } : {}),
	};
}

/** Closes a rule's open alerts without notifying: the rule was turned off or removed. */
async function closeRuleAlerts(ruleId: string, now: Date) {
	await prisma.alertEvent.updateMany({
		where: { ruleId, status: "firing" },
		data: { status: "resolved", resolvedAt: now, openKey: null },
	});
}

export async function listRules(scope: AlertScope): Promise<RuleView[]> {
	const rows = await prisma.alertRule.findMany({
		where: { organisationId: scope.organisationId, projectId: scope.projectId },
		orderBy: [{ createdAt: "desc" }],
	});
	const firing = await firingRuleIds(rows.map((r) => r.id));
	return rows.map((r) => toRuleView(r, firing.has(r.id)));
}

/** SHIELD: configuration as code — one rule of the caller's project, or 404. */
export async function getRule(scope: AlertScope, rawId: unknown): Promise<RuleView> {
	const id = requireId(rawId);
	const row = await prisma.alertRule.findFirst({ where: ruleWhere(scope, id) });
	if (!row) throw new AlertError(getMessage().ALERT_RULE_NOT_FOUND, 404);
	const firing = await firingRuleIds([id]);
	return toRuleView(row, firing.has(id));
}

export async function createRule(scope: AlertScope, body: unknown): Promise<RuleView> {
	const [err, parsed] = parseRuleInput(body);
	if (err || !parsed) throw new AlertError(err || getMessage().ALERT_INVALID_BODY, 400);
	await checkChannels(scope, [...parsed.channelIds, ...parsed.escalationChannelIds]);
	await checkSpanRuleLimit(scope.databaseConfigId, parsed);
	const input = await checkActionRule(scope, parsed);
	const row = await prisma.alertRule.create({
		data: {
			organisationId: scope.organisationId,
			projectId: scope.projectId,
			databaseConfigId: scope.databaseConfigId,
			name: input.name,
			type: input.type,
			params: input.params as object,
			severity: input.severity,
			enabled: input.enabled,
			channelIds: input.channelIds,
			cooldownMinutes: input.cooldownMinutes,
			quietHours: (input.quietHours ?? undefined) as object | undefined,
			...ruleSilenceData(input),
			createdByUserId: scope.userId,
		},
	});
	return toRuleView(row, false);
}

export async function updateRule(scope: AlertScope, rawId: unknown, body: unknown, now = new Date()): Promise<RuleView> {
	const id = requireId(rawId);
	const existing = await prisma.alertRule.findFirst({ where: ruleWhere(scope, id) });
	if (!existing) throw new AlertError(getMessage().ALERT_RULE_NOT_FOUND, 404);
	const current: RuleInput = {
		name: existing.name,
		type: existing.type as RuleInput["type"],
		params: (existing.params || {}) as Record<string, unknown>,
		severity: isAlertSeverity(existing.severity) ? existing.severity : "warning",
		enabled: existing.enabled,
		channelIds: existing.channelIds,
		cooldownMinutes: existing.cooldownMinutes,
		quietHours: parseQuietHours(existing.quietHours),
		// SHIELD: hysteresis, flap detection and escalation.
		fireAfter: existing.fireAfter ?? 1,
		resolveAfter: existing.resolveAfter ?? 1,
		flapThreshold: existing.flapThreshold ?? null,
		flapWindowMinutes: existing.flapWindowMinutes ?? 60,
		escalateAfterMinutes: existing.escalateAfterMinutes ?? null,
		escalationChannelIds: existing.escalationChannelIds ?? [],
		escalationRepeatMinutes: existing.escalationRepeatMinutes ?? null,
	};
	const [err, parsed] = parseRuleInput(body, current);
	if (err || !parsed) throw new AlertError(err || getMessage().ALERT_INVALID_BODY, 400);
	await checkChannels(scope, [...parsed.channelIds, ...parsed.escalationChannelIds]);
	const input = await checkActionRule(scope, parsed, id);
	if (input.enabled && !existing.enabled) await checkSpanRuleLimit(existing.databaseConfigId, input, id);
	const paramsChanged = JSON.stringify(input.params) !== JSON.stringify(current.params);
	const { count } = await prisma.alertRule.updateMany({
		where: ruleWhere(scope, id),
		data: {
			name: input.name,
			params: input.params as object,
			severity: input.severity,
			enabled: input.enabled,
			channelIds: input.channelIds,
			cooldownMinutes: input.cooldownMinutes,
			quietHours: input.quietHours === null ? Prisma.DbNull : (input.quietHours as object),
			...ruleSilenceData(input),
			// A changed threshold is read again at the next run rather than after the interval.
			...(paramsChanged || (input.enabled && !existing.enabled) ? { lastEvaluatedAt: null } : {}),
		},
	});
	if (!count) throw new AlertError(getMessage().ALERT_RULE_NOT_FOUND, 404);
	if (!input.enabled && existing.enabled) await closeRuleAlerts(id, now);
	const row = await prisma.alertRule.findFirst({ where: ruleWhere(scope, id) });
	const firing = await firingRuleIds([id]);
	return toRuleView(row!, firing.has(id));
}

export async function deleteRule(scope: AlertScope, rawId: unknown, now = new Date()): Promise<void> {
	const id = requireId(rawId);
	const { count } = await prisma.alertRule.deleteMany({ where: ruleWhere(scope, id) });
	if (!count) throw new AlertError(getMessage().ALERT_RULE_NOT_FOUND, 404);
	await closeRuleAlerts(id, now);
}

// -------------------------------------------------------------- channels

const channelWhere = (scope: AlertScope, id: string) => ({ id, organisationId: scope.organisationId });

function secretData(input: ChannelInput) {
	if (input.clearSecret) return { secret: null, secretHint: null };
	if (!input.secret) return {};
	return { secret: encryptChannelSecret(input.secret), secretHint: maskSecret(input.type, input.secret) };
}

/** A channel posting through a connected workspace must name one of this organisation's. */
async function checkConnection(scope: AlertScope, input: ChannelInput) {
	if (!input.config.connectionId) return;
	const connection = await findConnection(scope.organisationId, input.config.connectionId);
	if (connection?.provider !== input.type) throw new AlertError(getMessage().ALERT_CONNECTION_NOT_FOUND, 400);
}

/** Whether a save points the channel somewhere new, so its last test no longer says anything. */
function newDestination(input: ChannelInput, existingConfig: unknown): boolean {
	if (input.secret || input.clearSecret === undefined) return !!input.secret;
	const before = (existingConfig || {}) as { connectionId?: string; channelId?: string };
	return before.connectionId !== input.config.connectionId || before.channelId !== input.config.channelId;
}

export async function listChannels(scope: AlertScope): Promise<ChannelView[]> {
	const rows = await prisma.alertChannel.findMany({ where: { organisationId: scope.organisationId }, orderBy: [{ createdAt: "asc" }] });
	return rows.map(toChannelView);
}

export async function createChannel(scope: AlertScope, body: unknown): Promise<ChannelView> {
	const [err, input] = parseChannelInput(body);
	if (err || !input) throw new AlertError(err || getMessage().ALERT_INVALID_BODY, 400);
	await checkConnection(scope, input);
	const row = await prisma.alertChannel.create({
		data: {
			organisationId: scope.organisationId,
			name: input.name,
			type: input.type,
			enabled: input.enabled,
			config: input.config as object,
			...secretData(input),
			createdByUserId: scope.userId,
		},
	});
	return toChannelView(row);
}

export async function updateChannel(scope: AlertScope, rawId: unknown, body: unknown): Promise<ChannelView> {
	const id = requireId(rawId);
	const existing = await prisma.alertChannel.findFirst({ where: channelWhere(scope, id) });
	if (!existing) throw new AlertError(getMessage().ALERT_CHANNEL_NOT_FOUND, 404);
	const [err, input] = parseChannelInput(body, existing);
	if (err || !input) throw new AlertError(err || getMessage().ALERT_INVALID_BODY, 400);
	await checkConnection(scope, input);
	const { count } = await prisma.alertChannel.updateMany({
		where: channelWhere(scope, id),
		data: {
			name: input.name,
			enabled: input.enabled,
			config: input.config as object,
			...secretData(input),
			// A new destination has not been tested yet.
			...(newDestination(input, existing.config) ? { lastTestedAt: null, lastTestOk: null, lastTestError: null } : {}),
		},
	});
	if (!count) throw new AlertError(getMessage().ALERT_CHANNEL_NOT_FOUND, 404);
	const row = await prisma.alertChannel.findFirst({ where: channelWhere(scope, id) });
	return toChannelView(row!);
}

export async function deleteChannel(scope: AlertScope, rawId: unknown): Promise<void> {
	const id = requireId(rawId);
	const { count } = await prisma.alertChannel.deleteMany({ where: channelWhere(scope, id) });
	if (!count) throw new AlertError(getMessage().ALERT_CHANNEL_NOT_FOUND, 404);
	// Rules that named it stop naming it.
	const rules = await prisma.alertRule.findMany({
		where: { organisationId: scope.organisationId, channelIds: { has: id } },
		select: { id: true, channelIds: true },
	});
	for (const rule of rules) {
		await prisma.alertRule.update({ where: { id: rule.id }, data: { channelIds: rule.channelIds.filter((c) => c !== id) } });
	}
}

/** Sends a test alert to one channel now, and records how it went. */
export async function testChannel(scope: AlertScope, rawId: unknown, deps: SendDeps = {}, now = new Date()): Promise<ChannelView & { ok: boolean }> {
	const m = getMessage();
	const id = requireId(rawId);
	const channel = await prisma.alertChannel.findFirst({ where: channelWhere(scope, id) });
	if (!channel) throw new AlertError(m.ALERT_CHANNEL_NOT_FOUND, 404);
	const project = await prisma.project.findUnique({ where: { id: scope.projectId }, select: { name: true } }).catch(() => null);
	const message = buildMessage(
		{
			id: `test-${channel.id}-${now.getTime()}`,
			kind: "test",
			severity: "info",
			status: "firing",
			title: m.ALERT_TEST_TITLE,
			body: m.ALERT_TEST_BODY(channel.name),
			link: "/alerts",
			firedAt: now,
			resolvedAt: null,
			occurrences: 1,
			value: null,
			projectId: scope.projectId,
			attributes: {},
		},
		"test",
		`test-${now.getTime()}`,
		project?.name ?? null
	);
	const result = await sendToChannel(channel, message, deps);
	await prisma.alertChannel.update({
		where: { id: channel.id },
		data: { lastTestedAt: now, lastTestOk: result.ok, lastTestError: result.ok ? null : result.error ?? m.ALERT_DELIVERY_UNREACHABLE },
	});
	const row = await prisma.alertChannel.findFirst({ where: channelWhere(scope, id) });
	return { ...toChannelView(row!), ok: result.ok };
}

// ----------------------------------------------------- connected workspaces

export async function listAlertConnections(scope: AlertScope): Promise<ConnectionView[]> {
	return listConnections(scope.organisationId);
}

/** The channels a connected workspace lets the app post to, to pick from. */
export async function listConnectionChannels(scope: AlertScope, rawId: unknown, deps: SlackDeps & BotDeps & { teamsBot?: TeamsBot | null } = {}): Promise<SlackChannel[]> {
	const m = getMessage();
	const connection = await findConnection(scope.organisationId, requireId(rawId));
	if (!connection) throw new AlertError(m.ALERT_CONNECTION_NOT_FOUND, 404);
	if (connection.provider === "teams") {
		const where = decryptConnectionSecret(connection.secret);
		const bot = deps.teamsBot !== undefined ? deps.teamsBot : teamsBot();
		if (!bot) throw new AlertError(m.ALERT_TEAMS_NOT_CONFIGURED, 409);
		if (!where.serviceUrl) throw new AlertError(m.ALERT_DELIVERY_TEAMS_DISCONNECTED, 409);
		try {
			// A bot sees every standard channel of a team it is in.
			const channels = await listTeamChannels(bot, where.serviceUrl, connection.externalId, deps);
			return channels.map((c) => ({ id: c.id, name: c.name, isPrivate: false, isMember: true }));
		} catch {
			throw new AlertError(m.ALERT_TEAMS_CHANNELS_FAILED, 502);
		}
	}
	const bot = decryptConnectionSecret(connection.secret).botToken;
	if (!bot) throw new AlertError(m.ALERT_DELIVERY_SLACK_DISCONNECTED, 409);
	try {
		return await listSlackChannels(bot, deps);
	} catch (err) {
		throw new AlertError(err instanceof SlackInstallError ? err.message : m.ALERT_DELIVERY_UNREACHABLE, 502);
	}
}

/**
 * Disconnects a Slack workspace (uninstalling the app's token at Slack) or
 * unlinks a Teams team (the bot stays in the team until someone removes it
 * there), and switches off channels that used it.
 */
export async function removeAlertConnection(scope: AlertScope, rawId: unknown, deps: SlackDeps = {}): Promise<void> {
	const removed = await deleteConnection(scope.organisationId, requireId(rawId));
	if (!removed) throw new AlertError(getMessage().ALERT_CONNECTION_NOT_FOUND, 404);
	const bot = decryptConnectionSecret(removed.secret).botToken;
	if (bot) await revokeSlackToken(bot, deps);
}

/** A single-use code to post in a Teams team ("@Shield360 link ABCD-EFGH"), linking it to this organisation. */
export async function createTeamsLinkCode(scope: AlertScope, now = new Date()): Promise<{ code: string; expiresAt: string }> {
	if (!teamsBot()) throw new AlertError(getMessage().ALERT_TEAMS_NOT_CONFIGURED, 409);
	const { code, expiresAt } = await createConnectCode(scope.organisationId, scope.userId, now);
	return { code, expiresAt: expiresAt.toISOString() };
}
