import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { BudgetError, type BudgetCaller } from "@/lib/budgets/scope";
import { storedEnforcement } from "@/lib/budgets/enforcement/input";
import { DEFAULT_DECISION_TTL_SECONDS, decideSpend, type SpendLimit } from "@/lib/budgets/enforcement/decide";
import { forgetLimits, loadLimits, scopeLabel } from "@/lib/budgets/enforcement/limits";
import {
	MAX_OVERRIDE_MINUTES,
	type BudgetOverrideView,
	type OverrideContext,
	type OverrideList,
	type OverrideStatus,
	type SpendDecision,
	type SpendSubject,
} from "@/lib/budgets/enforcement/shared";
import { consoleLog } from "@/utils/log";

// SHIELD: budget enforcement — the decision for an enforcement point, and the
// override workflow: a person asks (one click from the message they were
// shown), an approver with budgets.manage decides, and an approved override
// lifts the budget for a fixed time. Nobody approves their own request. Every
// read and write names the caller's organisation, project and config.

const ID = /^[A-Za-z0-9_-]{1,64}$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const MAX_SUBJECT = 256;
const MAX_REASON = 500;
const MAX_NOTE = 500;
const MAX_REQUEST_COST = 10_000;
const LIST_DAYS = 30;

function text(value: unknown, max: number): string | null {
	if (typeof value !== "string") return null;
	const t = value.trim();
	if (!t || t.length > max || CONTROL.test(t)) return null;
	return t;
}

// ------------------------------------------------------------------ decision

/** The subject and cost an enforcement point asked about, from the query string. Invalid values are ignored. */
export function parseDecisionQuery(params: URLSearchParams): { subject: SpendSubject; estimatedCost: number } {
	const pick = (name: string) => text(params.get(name), MAX_SUBJECT);
	const cost = Number(params.get("cost"));
	return {
		subject: {
			person: pick("person"),
			agent: pick("agent"),
			keyId: pick("key"),
			tool: pick("tool"),
			model: pick("model"),
			// SHIELD: cost per app.
			app: pick("app"),
		},
		estimatedCost: Number.isFinite(cost) && cost > 0 ? Math.min(cost, MAX_REQUEST_COST) : 0,
	};
}

/** Where a person asks for an override of this budget, as an absolute link when the deployment's address is known. */
export function overrideLink(base: string | null, limit: Pick<SpendLimit, "id" | "source">, subject: SpendSubject): string | null {
	if (limit.source !== "budget") return null;
	const q = new URLSearchParams({ budget: limit.id });
	if (subject.person) q.set("person", subject.person);
	const path = `/costs/budgets/override?${q.toString()}`;
	return base ? `${base}${path}` : path;
}

const teamCache = new Map<string, { at: number; map: Promise<Map<string, string>> }>();
const TEAM_TTL_MS = 5 * 60_000;

async function teamOf(tenantId: string, person: string, now: Date): Promise<string | null> {
	let hit = teamCache.get(tenantId);
	if (!hit || now.getTime() - hit.at > TEAM_TTL_MS) {
		const map = import("@/lib/platform/identity/read")
			.then(({ departmentsByUser }) => departmentsByUser(tenantId))
			.then((m) => new Map(Array.from(m.entries()).map(([k, v]) => [k.trim().toLowerCase(), v])))
			.catch(() => new Map<string, string>());
		hit = { at: now.getTime(), map };
		teamCache.set(tenantId, hit);
	}
	const department = (await hit.map).get(person.trim().toLowerCase());
	return department && department.trim() ? department : null;
}

/** The decision for one request in one environment. Reads cached limits; never throws for a source that fails. */
export async function spendDecisionFor(tenantId: string, subject: SpendSubject, estimatedCost: number, now = new Date()): Promise<SpendDecision> {
	const set = await loadLimits(tenantId, now, (source, err) =>
		consoleLog(`Spend limits from ${source} not read: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`)
	);
	const enriched: SpendSubject = { ...subject };
	if (subject.person && set.limits.some((l) => l.scope.kind === "team" && l.enforcement.rules.length)) {
		enriched.team = await teamOf(tenantId, subject.person, now);
	}
	const { appBaseUrl } = await import("@/lib/alerts/channels/format");
	const base = appBaseUrl();
	return decideSpend({
		subject: enriched,
		estimatedCost,
		limits: set.limits,
		overrides: set.overrides,
		now,
		overrideUrl: (limit, s) => overrideLink(base, limit, s),
		ttlSeconds: DEFAULT_DECISION_TTL_SECONDS,
	});
}

// ------------------------------------------------------------------ overrides

const inCaller = (caller: BudgetCaller) => ({
	organisationId: caller.organisationId,
	projectId: caller.projectId,
	databaseConfigId: caller.databaseConfigId,
});

type OverrideRecord = {
	id: string;
	budgetId: string;
	subjectPerson: string | null;
	requestedByUserId: string;
	reason: string;
	requestedMinutes: number;
	status: string;
	decidedByUserId: string | null;
	decidedAt: Date | null;
	decisionNote: string | null;
	startsAt: Date | null;
	expiresAt: Date | null;
	createdAt: Date;
	budget?: { name: string } | null;
};

async function emails(ids: (string | null)[]): Promise<Map<string, string>> {
	const wanted = Array.from(new Set(ids.filter((id): id is string => !!id)));
	if (!wanted.length) return new Map();
	const users = await prisma.user.findMany({ where: { id: { in: wanted } }, select: { id: true, email: true } });
	return new Map(users.map((u) => [u.id, u.email]));
}

function toView(row: OverrideRecord, caller: BudgetCaller, people: Map<string, string>, now: Date): BudgetOverrideView {
	const active = row.status === "approved" && !!row.expiresAt && row.expiresAt.getTime() > now.getTime();
	return {
		id: row.id,
		budgetId: row.budgetId,
		budgetName: row.budget?.name ?? "",
		subjectPerson: row.subjectPerson,
		requestedByEmail: people.get(row.requestedByUserId) ?? null,
		requestedByMe: row.requestedByUserId === caller.userId,
		reason: row.reason,
		requestedMinutes: row.requestedMinutes,
		status: row.status as OverrideStatus,
		active,
		decidedByEmail: row.decidedByUserId ? (people.get(row.decidedByUserId) ?? null) : null,
		decidedAt: row.decidedAt?.toISOString() ?? null,
		decisionNote: row.decisionNote,
		startsAt: row.startsAt?.toISOString() ?? null,
		expiresAt: row.expiresAt?.toISOString() ?? null,
		createdAt: row.createdAt.toISOString(),
	};
}

async function views(rows: OverrideRecord[], caller: BudgetCaller, now: Date): Promise<BudgetOverrideView[]> {
	const people = await emails(rows.flatMap((r) => [r.requestedByUserId, r.decidedByUserId]));
	return rows.map((r) => toView(r, caller, people, now));
}

function requireId(id: unknown, notFound: string): string {
	if (typeof id !== "string" || !ID.test(id)) throw new BudgetError(notFound, 404);
	return id;
}

async function budgetIn(caller: BudgetCaller, rawId: unknown) {
	const m = getMessage();
	const id = requireId(rawId, m.BUDGET_NOT_FOUND);
	const budget = await prisma.budget.findFirst({
		where: { id, ...inCaller(caller) },
		select: { id: true, name: true, scopeType: true, scopeValue: true, scopeLabel: true, enabled: true, enforcement: true, ownerUserId: true, snapshot: true },
	});
	if (!budget) throw new BudgetError(m.BUDGET_NOT_FOUND, 404);
	return budget;
}

/** Overrides of the last 30 days, pending first. Everyone sees their own; approvers see all. */
export async function listOverrides(caller: BudgetCaller, now = new Date()): Promise<OverrideList> {
	const since = new Date(now.getTime() - LIST_DAYS * 86_400_000);
	const rows = (await prisma.budgetOverride.findMany({
		where: {
			...inCaller(caller),
			...(caller.canManage ? {} : { requestedByUserId: caller.userId }),
			OR: [{ status: "pending" }, { createdAt: { gte: since } }, { expiresAt: { gt: now } }],
		},
		include: { budget: { select: { name: true } } },
		orderBy: [{ createdAt: "desc" }],
		take: 200,
	})) as OverrideRecord[];
	const sorted = [...rows].sort((a, b) => Number(b.status === "pending") - Number(a.status === "pending"));
	return { canApprove: caller.canManage, overrides: await views(sorted, caller, now) };
}

/** What the request page shows: the budget, who decides, and any request already open. */
export async function overrideContext(caller: BudgetCaller, budgetId: unknown, now = new Date()): Promise<OverrideContext> {
	const budget = await budgetIn(caller, budgetId);
	const enforcement = storedEnforcement(budget.enforcement);
	const owner = budget.ownerUserId ? await prisma.user.findUnique({ where: { id: budget.ownerUserId }, select: { email: true } }) : null;
	const mine = (await prisma.budgetOverride.findMany({
		where: { ...inCaller(caller), budgetId: budget.id, requestedByUserId: caller.userId, OR: [{ status: "pending" }, { status: "approved", expiresAt: { gt: now } }] },
		include: { budget: { select: { name: true } } },
		orderBy: [{ createdAt: "desc" }],
		take: 5,
	})) as OverrideRecord[];
	const list = await views(mine, caller, now);
	const snap = budget.snapshot as { percent?: number; periodKey?: string } | null;
	return {
		budget: {
			id: budget.id,
			name: budget.name,
			scope: scopeLabel(budget.scopeType, budget.scopeValue, budget.scopeLabel),
			overridable: enforcement.overridable && enforcement.rules.length > 0,
			ownerEmail: owner?.email ?? null,
			percent: typeof snap?.percent === "number" ? snap.percent : null,
			periodKey: typeof snap?.periodKey === "string" ? snap.periodKey : null,
		},
		pending: list.find((o) => o.status === "pending") ?? null,
		active: list.find((o) => o.active) ?? null,
	};
}

/** Ask for an override. A second request while one is pending returns the pending one. */
export async function requestOverride(caller: BudgetCaller, body: unknown, now = new Date()): Promise<BudgetOverrideView> {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new BudgetError(m.BUDGET_INVALID_BODY, 400);
	const raw = body as Record<string, unknown>;
	const budget = await budgetIn(caller, raw.budgetId);
	const enforcement = storedEnforcement(budget.enforcement);
	if (!budget.enabled || !enforcement.rules.length || !enforcement.overridable) throw new BudgetError(m.BUDGET_OVERRIDE_NOT_ALLOWED, 400);
	const reason = text(raw.reason, MAX_REASON);
	if (!reason || reason.length < 3) throw new BudgetError(m.BUDGET_OVERRIDE_INVALID_REASON, 400);
	const minutes = raw.minutes;
	if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 15 || minutes > MAX_OVERRIDE_MINUTES) {
		throw new BudgetError(m.BUDGET_OVERRIDE_INVALID_DURATION, 400);
	}
	let person: string | null = null;
	if (raw.person !== undefined && raw.person !== null && raw.person !== "") {
		person = text(raw.person, MAX_SUBJECT);
		if (!person) throw new BudgetError(m.BUDGET_INVALID_BODY, 400);
	}
	if (!person) {
		const me = await prisma.user.findUnique({ where: { id: caller.userId }, select: { email: true } });
		person = me?.email ?? null;
	}

	const open = (await prisma.budgetOverride.findFirst({
		where: { ...inCaller(caller), budgetId: budget.id, requestedByUserId: caller.userId, status: "pending" },
		include: { budget: { select: { name: true } } },
	})) as OverrideRecord | null;
	if (open) return (await views([open], caller, now))[0];

	const row = (await prisma.budgetOverride.create({
		data: { ...inCaller(caller), budgetId: budget.id, subjectPerson: person, requestedByUserId: caller.userId, reason, requestedMinutes: minutes },
		include: { budget: { select: { name: true } } },
	})) as OverrideRecord;

	// The approvers hear of it in the alerts inbox and its channels. A person
	// budget is not named, as budget alerts never name a person.
	try {
		const { emitAlertEvent } = await import("@/lib/alerts/emit");
		const name = budget.scopeType === "person" ? m.BUDGET_ALERT_PERSON_BUDGET : budget.name;
		await emitAlertEvent({
			...inCaller(caller),
			kind: "budget.override_requested",
			severity: "warning",
			title: m.BUDGET_OVERRIDE_ALERT_TITLE(name),
			body: m.BUDGET_OVERRIDE_ALERT_BODY(Math.round(minutes / 60) || 1),
			link: `/costs?tab=budgets#overrides`,
			dedupeKey: `budget-override:${row.id}`,
			attributes: { budget_id: budget.id, override_id: row.id, minutes },
		});
	} catch (err) {
		consoleLog(`Override alert not raised: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
	}
	return (await views([row], caller, now))[0];
}

export type OverrideDecisionInput = { decision: "approve" | "deny" | "revoke" | "cancel"; minutes?: number; note?: string | null; everyone?: boolean };

/**
 * Approve or deny a pending request, or revoke an approved one (approvers,
 * never on their own request); cancel one's own pending request.
 */
export async function decideOverride(caller: BudgetCaller, rawId: unknown, body: unknown, now = new Date()): Promise<BudgetOverrideView> {
	const m = getMessage();
	const id = requireId(rawId, m.BUDGET_OVERRIDE_NOT_FOUND);
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new BudgetError(m.BUDGET_INVALID_BODY, 400);
	const raw = body as Record<string, unknown>;
	const decision = raw.decision;
	if (decision !== "approve" && decision !== "deny" && decision !== "revoke" && decision !== "cancel") throw new BudgetError(m.BUDGET_INVALID_BODY, 400);
	let note: string | null = null;
	if (raw.note !== undefined && raw.note !== null && raw.note !== "") {
		note = text(raw.note, MAX_NOTE);
		if (!note) throw new BudgetError(m.BUDGET_INVALID_BODY, 400);
	}

	const existing = (await prisma.budgetOverride.findFirst({ where: { id, ...inCaller(caller) } })) as OverrideRecord | null;
	if (!existing) throw new BudgetError(m.BUDGET_OVERRIDE_NOT_FOUND, 404);

	let where: Record<string, unknown> = { id, ...inCaller(caller) };
	let data: Record<string, unknown>;
	if (decision === "cancel") {
		if (existing.requestedByUserId !== caller.userId) throw new BudgetError(m.BUDGET_OVERRIDE_NOT_FOUND, 404);
		if (existing.status !== "pending") throw new BudgetError(m.BUDGET_OVERRIDE_NOT_PENDING, 409);
		where = { ...where, status: "pending" };
		data = { status: "cancelled", decidedAt: now };
	} else {
		if (!caller.canManage) throw new BudgetError(m.BUDGET_OVERRIDE_APPROVER_ONLY, 403);
		if (existing.requestedByUserId === caller.userId) throw new BudgetError(m.BUDGET_OVERRIDE_OWN_REQUEST, 403);
		if (decision === "revoke") {
			if (existing.status !== "approved" || !existing.expiresAt || existing.expiresAt.getTime() <= now.getTime()) {
				throw new BudgetError(m.BUDGET_OVERRIDE_NOT_ACTIVE, 409);
			}
			where = { ...where, status: "approved" };
			data = { status: "cancelled", expiresAt: now, decidedByUserId: caller.userId, decidedAt: now, decisionNote: note };
		} else {
			if (existing.status !== "pending") throw new BudgetError(m.BUDGET_OVERRIDE_NOT_PENDING, 409);
			where = { ...where, status: "pending" };
			if (decision === "deny") {
				data = { status: "denied", decidedByUserId: caller.userId, decidedAt: now, decisionNote: note };
			} else {
				const minutes = raw.minutes === undefined ? existing.requestedMinutes : raw.minutes;
				if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 15 || minutes > MAX_OVERRIDE_MINUTES) {
					throw new BudgetError(m.BUDGET_OVERRIDE_INVALID_DURATION, 400);
				}
				if (raw.everyone !== undefined && typeof raw.everyone !== "boolean") throw new BudgetError(m.BUDGET_INVALID_BODY, 400);
				data = {
					status: "approved",
					decidedByUserId: caller.userId,
					decidedAt: now,
					decisionNote: note,
					startsAt: now,
					expiresAt: new Date(now.getTime() + minutes * 60_000),
					...(raw.everyone === true ? { subjectPerson: null } : {}),
				};
			}
		}
	}
	// Conditional on the status read above, so two approvers cannot both decide.
	const { count } = await prisma.budgetOverride.updateMany({ where, data });
	if (!count) throw new BudgetError(m.BUDGET_OVERRIDE_NOT_PENDING, 409);
	forgetLimits(caller.databaseConfigId);

	const { recordAuditEvent } = await import("@/lib/audit/route");
	await recordAuditEvent({
		action: `budget.override.${decision === "approve" ? "approved" : decision === "deny" ? "denied" : decision === "revoke" ? "revoked" : "cancelled"}`,
		category: "change",
		targetType: "budget_override",
		targetId: id,
		metadata: {
			tenantId: caller.databaseConfigId,
			budgetId: existing.budgetId,
			expiresAt: data.expiresAt instanceof Date ? data.expiresAt.toISOString() : null,
			everyone: data.subjectPerson === null || (existing.subjectPerson === null && decision === "approve"),
		},
	}).catch(() => undefined);

	const row = (await prisma.budgetOverride.findFirst({ where: { id, ...inCaller(caller) }, include: { budget: { select: { name: true } } } })) as OverrideRecord;
	return (await views([row], caller, now))[0];
}
