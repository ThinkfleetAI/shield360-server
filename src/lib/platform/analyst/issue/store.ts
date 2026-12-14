import prisma from "@/lib/prisma";
import { redactSecrets } from "../privacy";
import { permissionsOf, type IssueToolName } from "./access";
import {
	ISSUE_FOCUSES,
	ISSUE_LIMITS,
	ISSUE_SOURCES,
	ISSUE_TURN_STATUSES,
	SOURCE_STATES,
	isIssueWorkspace,
	type EvidenceItem,
	type IssueScope,
	type IssueThreadSummary,
	type IssueThreadView,
	type IssueTurnStatus,
	type IssueTurnView,
	type IssueWorkspace,
	type ProgressLine,
	type SourceCoverage,
} from "./types";

// SHIELD: Investigate an issue — threads and turns. Every read and write is
// bound to the caller's organisation and project (the route's scope, never an
// id from the request), and a thread is seen only by the person who asked it,
// or, once they share it, by others in the project whose role holds every
// permission the investigation's tools used: a shared answer never shows a
// reader what their own role could not open.

export type IssueCaller = {
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	userId: string;
	allows: (key: string) => boolean;
};

export class IssueAccessError extends Error {
	constructor(readonly why: "not_found" | "forbidden" | "turn_limit" | "busy") {
		super(why);
	}
}

const MAX_CACHE_ENTRIES = 60;
const MAX_CACHE_CHARS = 400_000;

export const cleanQuestion = (question: string) => redactSecrets(question.replace(/\r\n?/g, "\n").trim()).slice(0, ISSUE_LIMITS.questionChars);

export async function createThread(
	caller: IssueCaller,
	input: { question: string; scope: IssueScope; workspace: IssueWorkspace | null; tools: IssueToolName[] }
): Promise<{ threadId: string; turnId: string }> {
	const question = cleanQuestion(input.question);
	const thread = await prisma.issueInvestigation.create({
		data: {
			organisationId: caller.organisationId,
			projectId: caller.projectId,
			databaseConfigId: caller.databaseConfigId,
			createdByUserId: caller.userId,
			title: question.split("\n")[0].slice(0, 200),
			workspace: input.workspace,
			scope: input.scope,
			permissions: permissionsOf(input.tools),
		},
		select: { id: true },
	});
	const turn = await prisma.issueInvestigationTurn.create({
		data: { investigationId: thread.id, organisationId: caller.organisationId, question, permissions: permissionsOf(input.tools) },
		select: { id: true },
	});
	return { threadId: thread.id, turnId: turn.id };
}

/** The thread in the caller's organisation and project, if they may see it. */
async function visibleThread(caller: IssueCaller, id: string) {
	const thread = await prisma.issueInvestigation.findFirst({
		where: { id, organisationId: caller.organisationId, projectId: caller.projectId },
	});
	if (!thread) throw new IssueAccessError("not_found");
	const mine = thread.createdByUserId === caller.userId;
	if (!mine && !thread.shared) throw new IssueAccessError("not_found");
	if (!mine && !thread.permissions.every((key) => caller.allows(key))) throw new IssueAccessError("forbidden");
	return { thread, mine };
}

export async function addTurn(caller: IssueCaller, id: string, question: string, scope: IssueScope | null, tools: IssueToolName[]): Promise<{ turnId: string }> {
	const { thread, mine } = await visibleThread(caller, id);
	if (!mine) throw new IssueAccessError("forbidden");
	const turns = await prisma.issueInvestigationTurn.findMany({ where: { investigationId: thread.id }, select: { status: true } });
	if (turns.length >= ISSUE_LIMITS.maxTurns) throw new IssueAccessError("turn_limit");
	if (turns.some((t) => t.status === "pending" || t.status === "running")) throw new IssueAccessError("busy");
	// Readers of a shared thread must hold what every turn read: the union only grows.
	const permissions = [...new Set([...thread.permissions, ...permissionsOf(tools)])].sort();
	await prisma.issueInvestigation.update({ where: { id: thread.id }, data: { permissions, ...(scope ? { scope } : {}) } });
	const turn = await prisma.issueInvestigationTurn.create({
		data: { investigationId: thread.id, organisationId: caller.organisationId, question: cleanQuestion(question), permissions: permissionsOf(tools) },
		select: { id: true },
	});
	return { turnId: turn.id };
}

export async function setShared(caller: IssueCaller, id: string, shared: boolean): Promise<void> {
	const { thread, mine } = await visibleThread(caller, id);
	if (!mine) throw new IssueAccessError("forbidden");
	await prisma.issueInvestigation.update({ where: { id: thread.id }, data: { shared } });
}

export async function deleteThread(caller: IssueCaller, id: string): Promise<void> {
	const { thread, mine } = await visibleThread(caller, id);
	if (!mine) throw new IssueAccessError("forbidden");
	await prisma.issueInvestigation.delete({ where: { id: thread.id } });
}

// ------------------------------------------------------------------ views

const oneOf = <T extends string>(list: readonly T[], v: unknown, fallback: T): T => ((list as readonly string[]).includes(String(v)) ? (v as T) : fallback);
const arr = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? (v.filter((x) => x && typeof x === "object") as Record<string, unknown>[]) : []);
const s = (v: unknown, max = 500) => (typeof v === "string" ? v.slice(0, max) : "");

export function scopeOf(raw: unknown): IssueScope {
	const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	return {
		apps: Array.isArray(r.apps) ? r.apps.filter((a): a is string => typeof a === "string").slice(0, ISSUE_LIMITS.apps) : [],
		from: s(r.from, 40),
		to: s(r.to, 40),
		focus: Array.isArray(r.focus) ? r.focus.filter((f): f is (typeof ISSUE_FOCUSES)[number] => (ISSUE_FOCUSES as readonly string[]).includes(String(f))) : [],
	};
}

/** A link is kept only when it is one of the app's own pages or the AWS console. */
const safeHref = (v: unknown): string | null => {
	const h = s(v, 1_000);
	if (h.startsWith("/") && !h.startsWith("//")) return h;
	if (/^https:\/\/console\.aws\.amazon\.com\//.test(h)) return h;
	return null;
};

export function turnView(row: {
	id: string;
	question: string;
	status: string;
	reason: string | null;
	progress: unknown;
	answer: string | null;
	confidence: string | null;
	evidence: unknown;
	sources: unknown;
	createdAt: Date;
	finishedAt: Date | null;
}): IssueTurnView {
	return {
		id: row.id,
		question: row.question,
		status: oneOf(ISSUE_TURN_STATUSES, row.status, "pending") as IssueTurnStatus,
		reason: row.reason,
		progress: arr(row.progress).map((l) => ({
			at: s(l.at, 40),
			tool: s(l.tool, 60),
			source: (ISSUE_SOURCES as readonly string[]).includes(String(l.source)) ? (l.source as ProgressLine["source"]) : null,
			state: oneOf(["running", "done", "empty", "denied", "failed", "cached"] as const, l.state, "done"),
			text: s(l.text, 240),
		})),
		answer: row.answer,
		confidence: row.confidence === "high" || row.confidence === "medium" || row.confidence === "low" ? row.confidence : null,
		evidence: arr(row.evidence).map((e) => ({
			id: s(e.id, 8),
			source: oneOf(ISSUE_SOURCES, e.source, "logs"),
			tool: s(e.tool, 60),
			label: s(e.label, 300),
			query: s(e.query, 500),
			href: safeHref(e.href),
			alt: safeHref(e.alt),
			count: typeof e.count === "number" ? e.count : null,
		})) as EvidenceItem[],
		sources: arr(row.sources).map((c) => ({ source: oneOf(ISSUE_SOURCES, c.source, "logs"), state: oneOf(SOURCE_STATES, c.state, "empty") })) as SourceCoverage[],
		createdAt: row.createdAt.toISOString(),
		finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
	};
}

export async function threadView(caller: IssueCaller, id: string): Promise<IssueThreadView> {
	const { thread, mine } = await visibleThread(caller, id);
	const turns = await prisma.issueInvestigationTurn.findMany({ where: { investigationId: thread.id }, orderBy: { createdAt: "asc" }, take: ISSUE_LIMITS.maxTurns });
	return {
		id: thread.id,
		title: thread.title,
		workspace: isIssueWorkspace(thread.workspace) ? thread.workspace : null,
		scope: scopeOf(thread.scope),
		shared: thread.shared,
		mine,
		createdAt: thread.createdAt.toISOString(),
		turns: turns.map(turnView),
		canAsk: mine && caller.allows("analyst.manage"),
	};
}

export async function listThreads(caller: IssueCaller): Promise<IssueThreadSummary[]> {
	const rows = await prisma.issueInvestigation.findMany({
		where: { organisationId: caller.organisationId, projectId: caller.projectId, OR: [{ createdByUserId: caller.userId }, { shared: true }] },
		orderBy: { createdAt: "desc" },
		take: ISSUE_LIMITS.listLimit,
		select: { id: true, title: true, shared: true, createdByUserId: true, createdAt: true, permissions: true },
	});
	const visible = rows.filter((r) => r.createdByUserId === caller.userId || r.permissions.every((key) => caller.allows(key)));
	const turns = visible.length
		? await prisma.issueInvestigationTurn.findMany({
				where: { investigationId: { in: visible.map((r) => r.id) }, organisationId: caller.organisationId },
				orderBy: { createdAt: "desc" },
				select: { investigationId: true, status: true },
				take: visible.length * ISSUE_LIMITS.maxTurns,
			})
		: [];
	const latest = new Map<string, string>();
	for (const t of turns) if (!latest.has(t.investigationId)) latest.set(t.investigationId, t.status);
	return visible.map((r) => ({
		id: r.id,
		title: r.title,
		shared: r.shared,
		mine: r.createdByUserId === caller.userId,
		createdAt: r.createdAt.toISOString(),
		status: oneOf(ISSUE_TURN_STATUSES, latest.get(r.id), "done") as IssueTurnStatus,
	}));
}

// ------------------------------------------------------------------ cache

type CacheEntry = { v: unknown; exp: number; at: number };

/** The thread's tool cache: loaded once per turn, written back bounded. */
export function threadCache(raw: unknown, now: () => number) {
	const entries = new Map<string, CacheEntry>();
	if (raw && typeof raw === "object" && !Array.isArray(raw)) {
		for (const [k, e] of Object.entries(raw as Record<string, CacheEntry>)) if (e && typeof e === "object" && typeof e.exp === "number" && e.exp > now()) entries.set(k, e);
	}
	let dirty = false;
	return {
		get: (key: string) => {
			const e = entries.get(key);
			return e && e.exp > now() ? e.v : undefined;
		},
		set: (key: string, value: unknown, ttlMs: number) => {
			entries.set(key, { v: value, exp: now() + ttlMs, at: now() });
			dirty = true;
		},
		get dirty() {
			return dirty;
		},
		/** Newest entries first, at most MAX_CACHE_ENTRIES and MAX_CACHE_CHARS. */
		serialize(): Record<string, CacheEntry> {
			const out: Record<string, CacheEntry> = {};
			let size = 0;
			for (const [k, e] of [...entries.entries()].sort((a, b) => b[1].at - a[1].at).slice(0, MAX_CACHE_ENTRIES)) {
				const length = JSON.stringify(e).length + k.length;
				if (size + length > MAX_CACHE_CHARS) continue;
				size += length;
				out[k] = e;
			}
			return out;
		},
	};
}
