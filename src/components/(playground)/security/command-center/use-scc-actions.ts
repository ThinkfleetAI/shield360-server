"use client";

import { useCallback, useState } from "react";
import { toast } from "sonner";
import getMessage from "@/constants/messages";
import { SCC_API } from "@/lib/platform/security-command/shared";
import { getRequestHeaders } from "@/utils/api";

// SHIELD: Security command center — the actions, each through its own route,
// which checks the permission, the environment and the guardrails again.
// Block, Challenge and Dismiss: /api/security/command-center/actions. Undo,
// Approve and Reject a pending one: the response rules' own route. Open case
// and Build attack story: /api/security/command-center/cases. For one
// detection: Acknowledge and Mark false positive through the analyst's
// findings route (status and feedback, the existing triage), Investigate
// through the analyst's investigations route, and Open case / Build attack
// story through the cases routes, with the detection as the case's evidence.

type Answer<T> = { ok: true; data: T } | { ok: false; err: string };

async function post<T>(url: string, body: unknown, method: "POST" | "PATCH" = "POST"): Promise<Answer<T>> {
	const m = getMessage();
	try {
		const response = await fetch(url, { method, headers: getRequestHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(body), cache: "no-store" });
		let parsed: { data?: T; err?: string } & Record<string, unknown> = {};
		try {
			parsed = await response.json();
		} catch {
			parsed = {};
		}
		if (!response.ok) return { ok: false, err: typeof parsed.err === "string" ? parsed.err : m.SCC_ACT_FAILED };
		return { ok: true, data: (parsed.data ?? parsed) as T };
	} catch {
		return { ok: false, err: m.SCC_ACT_FAILED };
	}
}

export type SccActions = {
	busy: string | null;
	block: (target: string, op: "block" | "challenge", ttlMinutes: number, sourceActionId?: string) => Promise<boolean>;
	undo: (actionId: string) => Promise<boolean>;
	decide: (actionId: string, op: "approve" | "reject") => Promise<boolean>;
	dismiss: (actionId: string) => Promise<boolean>;
	openCase: (client: string, story: boolean) => Promise<{ caseId: string } | null>;
	triage: (findingId: string, change: FindingTriage) => Promise<boolean>;
	investigate: (alertId: string) => Promise<boolean>;
	findingCase: (findingId: string, story: boolean, caseId: string | null) => Promise<{ caseId: string } | null>;
};

/** The existing triage of a detection: acknowledge it, or dismiss it as noise (a false positive). */
export type FindingTriage = "acknowledge" | "false_positive";
const TRIAGE_BODY: Record<FindingTriage, Record<string, string>> = { acknowledge: { status: "acknowledged" }, false_positive: { status: "dismissed", feedback: "noise" } };

/** `done` runs after every change that worked, so the page asks again. */
export function useSccActions(done: () => void, openCaseHref: (caseId: string, story: boolean) => void): SccActions {
	const m = getMessage();
	const [busy, setBusy] = useState<string | null>(null);
	const run = useCallback(
		async <T>(key: string, work: () => Promise<Answer<T>>, success: (data: T) => string): Promise<T | null> => {
			setBusy(key);
			try {
				const answer = await work();
				if (!answer.ok) {
					toast.error(answer.err);
					return null;
				}
				toast.success(success(answer.data));
				done();
				return answer.data;
			} finally {
				setBusy(null);
			}
		},
		[done]
	);

	const block = useCallback<SccActions["block"]>(
		async (target, op, ttlMinutes, sourceActionId) =>
			!!(await run<{ existing: boolean }>(
				`${op}:${sourceActionId ?? target}`,
				() => post(`${SCC_API}/actions`, { op, target, ttlMinutes, ...(sourceActionId ? { sourceActionId } : {}) }),
				(d) => (d.existing ? m.SCC_ACT_ALREADY : op === "block" ? m.SCC_ACT_BLOCKED(target, ttlMinutes) : m.SCC_ACT_CHALLENGED(target, ttlMinutes))
			)),
		[run, m]
	);
	const undo = useCallback<SccActions["undo"]>(
		async (id) => !!(await run(`undo:${id}`, () => post(`/api/response-rules/actions/${encodeURIComponent(id)}`, { op: "undo" }), () => m.SCC_ACT_UNDONE)),
		[run, m]
	);
	const decide = useCallback<SccActions["decide"]>(
		async (id, op) => !!(await run(`${op}:${id}`, () => post(`/api/response-rules/actions/${encodeURIComponent(id)}`, { op }), () => (op === "approve" ? m.SCC_ACT_APPROVED : m.SCC_ACT_REJECTED))),
		[run, m]
	);
	const dismiss = useCallback<SccActions["dismiss"]>(
		async (id) => !!(await run(`dismiss:${id}`, () => post(`${SCC_API}/actions`, { op: "dismiss", actionId: id }), () => m.SCC_ACT_DISMISSED)),
		[run, m]
	);
	const openCase = useCallback<SccActions["openCase"]>(
		async (client, story) => {
			const data = await run<{ caseId: string; existing: boolean; story: boolean; storyError: string | null }>(
				`${story ? "story" : "case"}:${client}`,
				() => post(`${SCC_API}/cases`, { client, story }),
				(d) => (d.storyError ? d.storyError : d.story ? m.SCC_STORY_STARTED : d.existing ? m.SCC_CASE_EXISTING : m.SCC_CASE_OPENED)
			);
			if (!data) return null;
			openCaseHref(data.caseId, story && data.story);
			return { caseId: data.caseId };
		},
		[run, m, openCaseHref]
	);
	const triage = useCallback<SccActions["triage"]>(
		async (id, change) =>
			!!(await run(`${change}:${id}`, () => post(`/api/analyst/findings/${encodeURIComponent(id)}`, TRIAGE_BODY[change], "PATCH"), () => (change === "acknowledge" ? m.SCC_DETAIL_ACKNOWLEDGED : m.SCC_DETAIL_FALSE_POSITIVE_DONE))),
		[run, m]
	);
	const investigate = useCallback<SccActions["investigate"]>(
		async (alertId) => !!(await run(`investigate:${alertId}`, () => post("/api/analyst/investigations", { alertId }), () => m.SCC_DETAIL_INVESTIGATE_STARTED)),
		[run, m]
	);
	const findingCase = useCallback<SccActions["findingCase"]>(
		async (findingId, story, caseId) => {
			const data = await run<{ caseId: string; storyError: string | null }>(
				`${story ? "story" : "case"}:${findingId}`,
				async () => {
					let id = caseId;
					if (!id) {
						const created = await post<{ cases?: { id: string }[] }>("/api/cases", { evidence: [{ kind: "story", ref: findingId }] });
						if (!created.ok) return created;
						id = created.data.cases?.[0]?.id ?? null;
						if (!id) return { ok: false, err: m.SCC_ACT_FAILED };
					}
					if (!story) return { ok: true, data: { caseId: id, storyError: null } };
					const built = await post(`/api/cases/${encodeURIComponent(id)}/attack-story`, { windowHours: 1 });
					return { ok: true, data: { caseId: id, storyError: built.ok ? null : built.err } };
				},
				(d) => (d.storyError ? d.storyError : story ? m.SCC_STORY_STARTED : caseId ? m.SCC_CASE_EXISTING : m.SCC_CASE_OPENED)
			);
			if (!data) return null;
			openCaseHref(data.caseId, story && !data.storyError);
			return { caseId: data.caseId };
		},
		[run, m, openCaseHref]
	);
	return { busy, block, undo, decide, dismiss, openCase, triage, investigate, findingCase };
}
