"use client";

import { useCallback, useState } from "react";
import { toast } from "sonner";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";

// SHIELD: AI Defense command center — every action goes through the route
// that already owns it, which checks the permission, the environment and the
// guardrails again. No action model of its own:
//   response rules   POST /api/response-rules/actions/:id { op: approve | reject }
//   gateway calls    POST /api/agent-access/approvals/:id { decision: approve | reject }
//   kill switch      POST / DELETE /api/agent-authorization/agents/:id/kill
// RASP decisions are made on the RASP decision queue itself (they need the
// event's context), so the command center links there.

type Answer = { ok: true } | { ok: false; err: string };

async function send(url: string, method: "POST" | "DELETE", body?: unknown): Promise<Answer> {
	const m = getMessage();
	try {
		const response = await fetch(url, {
			method,
			headers: getRequestHeaders(body === undefined ? {} : { "Content-Type": "application/json" }),
			...(body === undefined ? {} : { body: JSON.stringify(body) }),
			cache: "no-store",
		});
		if (response.ok) return { ok: true };
		let parsed: { err?: unknown } = {};
		try {
			parsed = await response.json();
		} catch {
			parsed = {};
		}
		return { ok: false, err: typeof parsed.err === "string" ? parsed.err : m.AID_ACT_FAILED };
	} catch {
		return { ok: false, err: m.AID_ACT_FAILED };
	}
}

export type AidActions = {
	busy: string | null;
	decideRule: (id: string, op: "approve" | "reject") => Promise<boolean>;
	decideApproval: (id: string, op: "approve" | "reject") => Promise<boolean>;
	kill: (agentId: string, name: string) => Promise<boolean>;
	reinstate: (agentId: string, name: string) => Promise<boolean>;
};

export const actionUrls = {
	rule: (id: string) => `/api/response-rules/actions/${encodeURIComponent(id)}`,
	approval: (id: string) => `/api/agent-access/approvals/${encodeURIComponent(id)}`,
	kill: (agentId: string) => `/api/agent-authorization/agents/${encodeURIComponent(agentId)}/kill`,
};

/** `done` runs after every change that worked, so the page asks again. */
export function useAidActions(done: () => void): AidActions {
	const m = getMessage();
	const [busy, setBusy] = useState<string | null>(null);
	const run = useCallback(
		async (key: string, work: () => Promise<Answer>, success: string) => {
			setBusy(key);
			try {
				const answer = await work();
				if (!answer.ok) {
					toast.error(answer.err);
					return false;
				}
				toast.success(success);
				done();
				return true;
			} finally {
				setBusy(null);
			}
		},
		[done]
	);
	const decideRule = useCallback<AidActions["decideRule"]>((id, op) => run(`rule:${op}:${id}`, () => send(actionUrls.rule(id), "POST", { op }), op === "approve" ? m.AID_APPROVED : m.AID_REJECTED), [run, m]);
	const decideApproval = useCallback<AidActions["decideApproval"]>(
		(id, op) => run(`approval:${op}:${id}`, () => send(actionUrls.approval(id), "POST", { decision: op }), op === "approve" ? m.AID_APPROVED : m.AID_REJECTED),
		[run, m]
	);
	const kill = useCallback<AidActions["kill"]>((id, name) => run(`kill:${id}`, () => send(actionUrls.kill(id), "POST", { reason: m.AID_KILL_REASON }), m.AID_KILLED(name)), [run, m]);
	const reinstate = useCallback<AidActions["reinstate"]>((id, name) => run(`reinstate:${id}`, () => send(actionUrls.kill(id), "DELETE"), m.AID_REINSTATED(name)), [run, m]);
	return { busy, decideRule, decideApproval, kill, reinstate };
}
