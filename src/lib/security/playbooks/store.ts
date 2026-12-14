import type { Prisma } from "@prisma/client";
import { randomUUID } from "crypto";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { writeAuditEvent } from "@/lib/audit/record";
import type { SecurityCaller } from "@/lib/security/automation/http";
import { decideApproval, initialState } from "./engine";
import { playbookTemplates } from "./library";
import { allowAutoContain, processPlaybookRuns, saveRunState, stateOf } from "./runner";
import {
	CHANNEL_STEPS,
	hasAutoContainment,
	isRunStatus,
	isTriggerType,
	PLAYBOOK_LIMITS,
	readSteps,
	readTrigger,
	TICKET_CHANNEL_TYPES,
	type PlaybookInput,
	type PlaybookList,
	type PlaybookReadiness,
	type PlaybookView,
	type RunContext,
	type RunList,
	type RunSubject,
	type RunView,
	type StepRecord,
} from "./shared";

// SHIELD: SOAR playbooks — what the routes read and change. Every read and
// write names the caller's environment, so an id from elsewhere is a 404.
// Every change and decision is audited; nothing secret is stored or returned
// (steps hold channel ids, never a URL or signing secret), and a run's client
// address is shown only to someone who may see full addresses.

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
const DAY_MS = 86_400_000;

type PlaybookRow = NonNullable<Awaited<ReturnType<typeof prisma.securityPlaybook.findFirst>>>;
type RunRow = NonNullable<Awaited<ReturnType<typeof prisma.securityPlaybookRun.findFirst>>>;

export function toPlaybookView(row: PlaybookRow): PlaybookView {
	return {
		id: row.id,
		name: row.name,
		description: row.description,
		enabled: row.enabled,
		dryRun: row.dryRun,
		trigger: readTrigger(row.trigger),
		steps: readSteps(row.steps),
		maxRunsPerHour: row.maxRunsPerHour,
		containmentsPerHour: row.containmentsPerHour,
		templateKey: row.templateKey,
		templateVersion: row.templateVersion ?? null,
		suppressedRuns: row.suppressedRuns,
		lastRunAt: iso(row.lastRunAt),
		updatedAt: row.updatedAt.toISOString(),
	};
}

/** A client address as this caller may see it: in full, or its network. */
export function maskTarget(address: string, full: boolean): string {
	if (full) return address;
	const v = address.trim().toLowerCase();
	if (v.includes("/")) return v;
	if (v.includes(":")) return `${v.split(":").slice(0, 3).join(":")}::/48`;
	const p = v.split(".");
	return p.length === 4 ? `${p.slice(0, 3).join(".")}.0/24` : "";
}

export function toRunView(row: RunRow & { playbook?: { name: string } | null }, canSeeAddresses: boolean): RunView {
	const subject = (row.subject && typeof row.subject === "object" ? row.subject : {}) as RunSubject;
	return {
		id: row.id,
		playbookId: row.playbookId,
		playbookName: row.playbook?.name ?? "",
		triggerType: isTriggerType(row.triggerType) ? row.triggerType : "detection",
		subject: { ...subject, ...(subject.target ? { target: maskTarget(subject.target, canSeeAddresses) } : {}) },
		status: isRunStatus(row.status) ? row.status : "failed",
		dryRun: row.dryRun,
		steps: Array.isArray(row.steps) ? (row.steps as unknown as StepRecord[]) : [],
		stepIndex: row.stepIndex,
		context: (row.context && typeof row.context === "object" ? row.context : {}) as RunContext,
		approvalRequestedAt: iso(row.approvalRequestedAt),
		createdAt: row.createdAt.toISOString(),
		finishedAt: iso(row.finishedAt),
	};
}

async function audit(caller: SecurityCaller, action: string, targetId: string, metadata: Record<string, unknown> = {}) {
	await writeAuditEvent(
		{ category: "change", action, outcome: "success", targetType: "security_playbook", targetId, metadata: { projectId: caller.env.projectId, tenantId: caller.env.databaseConfigId, ...metadata } },
		{ actorType: "user", actorId: caller.userId, organisationId: caller.organisationId, databaseConfigId: caller.env.databaseConfigId }
	).catch(() => undefined);
}

async function fourEyesOn(organisationId: string): Promise<boolean> {
	const { getChangeControl } = await import("@/lib/platform/change-control/settings");
	return (await getChangeControl(organisationId).catch(() => ({ requireApproval: true }))).requireApproval;
}

export type Refusal = { err: string; status: 400 | 403 | 404 | 409; field?: string; step?: number };

/**
 * What only the server can check about a playbook: its channels are the
 * organisation's (a ticket step's a webhook or PagerDuty one), its assignees
 * are members, and a step marked automatic is allowed — the organisation's
 * setting on, four-eyes off, and the caller an approver.
 */
export async function checkPlaybook(caller: SecurityCaller, input: PlaybookInput): Promise<Refusal | null> {
	const m = getMessage();
	const channelIds = Array.from(new Set(input.steps.filter((s) => CHANNEL_STEPS.includes(s.type)).map((s) => s.channelId as string)));
	if (channelIds.length) {
		const rows = await prisma.alertChannel.findMany({ where: { organisationId: caller.organisationId, id: { in: channelIds } }, select: { id: true, type: true } });
		const types = new Map(rows.map((r) => [r.id, r.type]));
		for (const [i, s] of input.steps.entries()) {
			if (!CHANNEL_STEPS.includes(s.type)) continue;
			const type = types.get(s.channelId as string);
			if (!type) return { err: m.PB_CHANNEL_NOT_FOUND(i + 1), status: 400, field: "channelId", step: i + 1 };
			if (s.type === "ticket" && !(TICKET_CHANNEL_TYPES as readonly string[]).includes(type)) return { err: m.PB_TICKET_CHANNEL(i + 1), status: 400, field: "channelId", step: i + 1 };
		}
	}
	if (input.steps.some((s) => s.assigneeUserId)) {
		const { isAssignable } = await import("@/lib/platform/cases/records");
		for (const [i, s] of input.steps.entries()) {
			if (s.assigneeUserId && !(await isAssignable(caller.organisationId, s.assigneeUserId))) return { err: m.PB_ASSIGNEE_NOT_MEMBER(i + 1), status: 400, field: "assigneeUserId", step: i + 1 };
		}
	}
	if (hasAutoContainment(input.steps)) {
		if (!caller.canApprove) return { err: m.PB_AUTO_NEEDS_APPROVER, status: 403 };
		if (!(await allowAutoContain(caller.organisationId))) return { err: m.PB_AUTO_NOT_ALLOWED, status: 400, field: "auto" };
		if (await fourEyesOn(caller.organisationId)) return { err: m.PB_AUTO_FOUR_EYES, status: 400, field: "auto" };
	}
	return null;
}

const data = (input: PlaybookInput) => ({
	name: input.name,
	description: input.description,
	enabled: input.enabled,
	dryRun: input.dryRun,
	trigger: input.trigger as unknown as Prisma.InputJsonValue,
	steps: input.steps as unknown as Prisma.InputJsonValue,
	maxRunsPerHour: input.maxRunsPerHour,
	containmentsPerHour: input.containmentsPerHour,
	templateKey: input.templateKey,
});

export async function createPlaybook(caller: SecurityCaller, input: PlaybookInput): Promise<PlaybookView | Refusal> {
	const refused = await checkPlaybook(caller, input);
	if (refused) return refused;
	const count = await prisma.securityPlaybook.count({ where: { databaseConfigId: caller.env.databaseConfigId } });
	if (count >= PLAYBOOK_LIMITS.playbooksPerEnvironment) return { err: getMessage().PB_TOO_MANY(PLAYBOOK_LIMITS.playbooksPerEnvironment), status: 409 };
	const row = await prisma.securityPlaybook.create({
		data: { ...data(input), organisationId: caller.organisationId, projectId: caller.env.projectId, databaseConfigId: caller.env.databaseConfigId, createdByUserId: caller.userId, updatedByUserId: caller.userId },
	});
	await audit(caller, "playbook.create", row.id, { trigger: input.trigger.type, steps: input.steps.map((s) => s.type).join(","), dryRun: input.dryRun, autoContain: hasAutoContainment(input.steps) });
	return toPlaybookView(row);
}

// SHIELD: best-practice playbooks — adding one from the library.
const isUniqueClash = (err: unknown) => !!err && typeof err === "object" && (err as { code?: unknown }).code === "P2002";

/** The environment's playbook added from this template (any version), if any. */
export async function playbookFromTemplate(caller: SecurityCaller, key: string): Promise<{ id: string } | null> {
	return prisma.securityPlaybook.findFirst({ where: { databaseConfigId: caller.env.databaseConfigId, templateKey: key }, select: { id: true } });
}

/**
 * A playbook from a best-practice template, as the person reviewed it. The
 * same checks as a new playbook (channels, assignees, automatic containment,
 * the environment's limit), and one per template and environment: a second
 * add — a double click, two tabs — is a 409 naming the first, whether the
 * read below sees it or the unique slot refuses it.
 */
export async function createFromTemplate(caller: SecurityCaller, template: { key: string; version: number }, input: PlaybookInput): Promise<PlaybookView | (Refusal & { playbookId?: string })> {
	const m = getMessage();
	const existing = await playbookFromTemplate(caller, template.key);
	if (existing) return { err: m.PB_LIBRARY_ALREADY_ADDED, status: 409, playbookId: existing.id };
	const refused = await checkPlaybook(caller, input);
	if (refused) return refused;
	const count = await prisma.securityPlaybook.count({ where: { databaseConfigId: caller.env.databaseConfigId } });
	if (count >= PLAYBOOK_LIMITS.playbooksPerEnvironment) return { err: m.PB_TOO_MANY(PLAYBOOK_LIMITS.playbooksPerEnvironment), status: 409 };
	let row: PlaybookRow;
	try {
		row = await prisma.securityPlaybook.create({
			data: {
				...data({ ...input, templateKey: template.key }),
				templateVersion: template.version,
				templateSlot: template.key,
				organisationId: caller.organisationId,
				projectId: caller.env.projectId,
				databaseConfigId: caller.env.databaseConfigId,
				createdByUserId: caller.userId,
				updatedByUserId: caller.userId,
			},
		});
	} catch (err) {
		if (!isUniqueClash(err)) throw err;
		const first = await playbookFromTemplate(caller, template.key);
		return { err: m.PB_LIBRARY_ALREADY_ADDED, status: 409, ...(first ? { playbookId: first.id } : {}) };
	}
	await audit(caller, "playbook.create_from_template", row.id, {
		templateKey: template.key,
		templateVersion: template.version,
		trigger: input.trigger.type,
		steps: input.steps.map((s) => s.type).join(","),
		dryRun: input.dryRun,
		enabled: input.enabled,
		autoContain: hasAutoContainment(input.steps),
	});
	return toPlaybookView(row);
}

/** What the environment has that the library's playbooks rely on. Each read is bounded; one that fails reads as "not found". */
export async function readinessOf(scope: { organisationId: string; projectId: string; databaseConfigId: string }, now = new Date()): Promise<PlaybookReadiness> {
	const { organisationId, projectId, databaseConfigId } = scope;
	const since = new Date(now.getTime() - 30 * DAY_MS);
	// A thunk each, so a read that throws before it returns a promise reads as "not found" too.
	const read = <T>(f: () => Promise<T>, fallback: T): Promise<T> => Promise.resolve().then(f).catch(() => fallback);
	const has = (f: () => Promise<unknown>) => read(async () => !!(await f()), false);
	const [edge, raspSetting, raspAlert, threatIntel, agents, protection, collector, rules] = await Promise.all([
		has(() => prisma.edgeInstance.findFirst({ where: { databaseConfigId }, select: { id: true } })),
		has(() => prisma.raspSetting.findFirst({ where: { databaseConfigId }, select: { id: true } })),
		has(() => prisma.alertEvent.findFirst({ where: { organisationId, projectId, firedAt: { gte: since }, databaseConfigId, kind: { startsWith: "rasp." } }, select: { id: true } })),
		has(() => prisma.threatIntelFeed.findFirst({ where: { databaseConfigId, enabled: true }, select: { id: true } })),
		has(() => prisma.agentIdentity.findFirst({ where: { databaseConfigId, revokedAt: null }, select: { id: true } })),
		read(() => prisma.collectorProtection.findUnique({ where: { databaseConfigId }, select: { canaryEnabled: true } }), null),
		has(() => prisma.collectorDevice.findFirst({ where: { databaseConfigId, revokedAt: null }, select: { id: true } })),
		read(() => prisma.responseRule.findMany({ where: { databaseConfigId, enabled: true }, select: { trigger: true }, take: 200 }), [] as { trigger: string }[]),
	]);
	return {
		edge,
		sdk: raspSetting || raspAlert,
		threatIntel,
		agents,
		decoys: !!protection?.canaryEnabled,
		collector,
		responseTriggers: Array.from(new Set(rules.map((r) => r.trigger))),
	};
}

export async function updatePlaybook(caller: SecurityCaller, id: string, input: PlaybookInput): Promise<PlaybookView | Refusal> {
	const existing = await prisma.securityPlaybook.findFirst({ where: { id, databaseConfigId: caller.env.databaseConfigId }, select: { id: true } });
	if (!existing) return { err: getMessage().PB_NOT_FOUND, status: 404 };
	const refused = await checkPlaybook(caller, input);
	if (refused) return refused;
	const row = await prisma.securityPlaybook.update({ where: { id: existing.id }, data: { ...data(input), updatedByUserId: caller.userId } });
	await audit(caller, "playbook.update", row.id, { trigger: input.trigger.type, steps: input.steps.map((s) => s.type).join(","), enabled: input.enabled, dryRun: input.dryRun, autoContain: hasAutoContainment(input.steps) });
	return toPlaybookView(row);
}

export async function deletePlaybook(caller: SecurityCaller, id: string): Promise<boolean> {
	const r = await prisma.securityPlaybook.deleteMany({ where: { id, databaseConfigId: caller.env.databaseConfigId } });
	if (r.count) await audit(caller, "playbook.delete", id);
	return r.count > 0;
}

export async function listPlaybooks(caller: SecurityCaller, now = new Date()): Promise<PlaybookList> {
	const m = getMessage();
	const dbId = caller.env.databaseConfigId;
	const since = new Date(now.getTime() - DAY_MS);
	const [rows, channels, waiting, runs24h, failed24h, settings, fourEyes, readiness] = await Promise.all([
		prisma.securityPlaybook.findMany({ where: { databaseConfigId: dbId }, orderBy: { createdAt: "asc" }, take: PLAYBOOK_LIMITS.playbooksPerEnvironment }),
		prisma.alertChannel.findMany({ where: { organisationId: caller.organisationId }, select: { id: true, name: true, type: true, enabled: true }, orderBy: { name: "asc" }, take: 200 }),
		prisma.securityPlaybookRun.count({ where: { databaseConfigId: dbId, status: "waiting_approval" } }),
		prisma.securityPlaybookRun.count({ where: { databaseConfigId: dbId, createdAt: { gte: since } } }),
		prisma.securityPlaybookRun.count({ where: { databaseConfigId: dbId, createdAt: { gte: since }, status: "failed" } }),
		allowAutoContain(caller.organisationId).catch(() => false),
		fourEyesOn(caller.organisationId),
		readinessOf({ organisationId: caller.organisationId, projectId: caller.env.projectId, databaseConfigId: caller.env.databaseConfigId }, now),
	]);
	const items = rows.map(toPlaybookView);
	return {
		items,
		templates: playbookTemplates((key) => ({ name: m.PB_TEMPLATES[key]?.name ?? key, description: m.PB_TEMPLATES[key]?.description ?? "" })),
		channels,
		counts: { playbooks: items.length, enabled: items.filter((i) => i.enabled).length, awaitingApproval: waiting, runs24h, failed24h },
		settings: { allowAutoContain: settings, fourEyes },
		readiness,
		canManage: caller.canManage,
		canApprove: caller.canApprove,
	};
}

export async function listRuns(caller: SecurityCaller, filters: { playbookId?: string; status?: string }): Promise<RunList> {
	const rows = await prisma.securityPlaybookRun.findMany({
		where: { databaseConfigId: caller.env.databaseConfigId, ...(filters.playbookId ? { playbookId: filters.playbookId } : {}), ...(filters.status && isRunStatus(filters.status) ? { status: filters.status } : {}) },
		include: { playbook: { select: { name: true } } },
		orderBy: { createdAt: "desc" },
		take: PLAYBOOK_LIMITS.listedRuns,
	});
	return { items: rows.map((r) => toRunView(r, caller.canSeeAddresses)), canApprove: caller.canApprove };
}

export async function getRun(caller: SecurityCaller, id: string): Promise<RunView | null> {
	const row = await prisma.securityPlaybookRun.findFirst({ where: { id, databaseConfigId: caller.env.databaseConfigId }, include: { playbook: { select: { name: true } } } });
	return row ? toRunView(row, caller.canSeeAddresses) : null;
}

/**
 * Approves or denies the step a run waits on. The approver holds
 * policies.approve (the route); with four-eyes on, the playbook's last editor
 * may not approve its own playbook's step. Approving moves the run on at once;
 * the destructive step after it then checks the approver may take it by hand.
 */
export async function decideRun(caller: SecurityCaller, id: string, decision: "approve" | "deny", comment: string, now = new Date()): Promise<RunView | Refusal> {
	const m = getMessage();
	const row = await prisma.securityPlaybookRun.findFirst({ where: { id, databaseConfigId: caller.env.databaseConfigId }, include: { playbook: { select: { name: true, updatedByUserId: true } } } });
	if (!row) return { err: m.PB_NOT_FOUND, status: 404 };
	if (decision === "approve" && row.playbook?.updatedByUserId === caller.userId && (await fourEyesOn(caller.organisationId))) return { err: m.PB_OWN_APPROVAL, status: 403 };
	const next = decideApproval(stateOf(row), decision, { userId: caller.userId, email: caller.email }, comment, now);
	if (!next) return { err: m.PB_NOT_WAITING, status: 409 };
	if (!(await saveRunState(row.id, "waiting_approval", next))) return { err: m.PB_NOT_WAITING, status: 409 };
	await audit(caller, decision === "approve" ? "playbook.run.approve" : "playbook.run.deny", row.playbookId, { runId: row.id, step: row.stepIndex + 1 });
	if (decision === "approve") await processPlaybookRuns({ runIds: [row.id] });
	const after = await getRun(caller, row.id);
	return after ?? { err: m.PB_NOT_FOUND, status: 404 };
}

/**
 * A dry run of a playbook now, by hand: against one of the environment's
 * alerts (its id), or a sample subject. Nothing acts: every step records what
 * it would do (enrichment reads for real). Not counted against the hourly cap.
 */
export async function testPlaybook(caller: SecurityCaller, id: string, alertId: string | null, now = new Date()): Promise<RunView | Refusal> {
	const m = getMessage();
	const pb = await prisma.securityPlaybook.findFirst({ where: { id, databaseConfigId: caller.env.databaseConfigId } });
	if (!pb) return { err: m.PB_NOT_FOUND, status: 404 };
	let subject: RunSubject = { type: "manual", id: "test", kind: "playbook.test", title: m.PB_TEST_SUBJECT, severity: "critical", link: "/security/playbooks" };
	if (alertId) {
		const alert = await prisma.alertEvent.findFirst({
			where: { id: alertId, organisationId: caller.organisationId, OR: [{ databaseConfigId: caller.env.databaseConfigId }, { databaseConfigId: null, projectId: caller.env.projectId }] },
			select: { id: true, kind: true, title: true, severity: true, attributes: true },
		});
		if (!alert) return { err: m.PB_ALERT_NOT_FOUND, status: 404 };
		const attrs = alert.attributes && typeof alert.attributes === "object" ? (alert.attributes as Record<string, unknown>) : {};
		subject = {
			type: "alert",
			id: alert.id,
			kind: alert.kind,
			title: alert.title.slice(0, 200),
			severity: alert.severity === "critical" || alert.severity === "warning" ? alert.severity : "info",
			link: `/alerts?status=all#${alert.id}`,
			...(typeof attrs.clientIp === "string" ? { target: attrs.clientIp.slice(0, 64) } : {}),
		};
	}
	const state = initialState(readSteps(pb.steps));
	const run = await prisma.securityPlaybookRun.create({
		data: {
			playbookId: pb.id,
			organisationId: pb.organisationId,
			projectId: pb.projectId,
			databaseConfigId: pb.databaseConfigId,
			triggerKey: `test:${randomUUID()}`,
			triggerType: readTrigger(pb.trigger).type,
			subject: subject as unknown as Prisma.InputJsonValue,
			dryRun: true,
			steps: state.steps as unknown as Prisma.InputJsonValue,
			status: "queued",
			startedByUserId: caller.userId,
		},
	});
	await audit(caller, "playbook.test", pb.id, { runId: run.id });
	await processPlaybookRuns({ runIds: [run.id] });
	const after = await getRun(caller, run.id);
	return after ?? { err: m.PB_NOT_FOUND, status: 404 };
}

export async function saveSettings(caller: SecurityCaller, allowAutoContain: boolean): Promise<{ allowAutoContain: boolean }> {
	await prisma.securityPlaybookSettings.upsert({
		where: { organisationId: caller.organisationId },
		create: { organisationId: caller.organisationId, allowAutoContain, updatedByUserId: caller.userId },
		update: { allowAutoContain, updatedByUserId: caller.userId },
	});
	await audit(caller, "playbook.settings.update", caller.organisationId, { allowAutoContain });
	return { allowAutoContain };
}
