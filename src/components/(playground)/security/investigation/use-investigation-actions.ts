"use client";

import { useCallback, useState } from "react";
import { toast } from "sonner";
import getMessage from "@/constants/messages";
import type { RecommendedAction } from "@/lib/security/investigation/shared";
import { getRequestHeaders } from "@/utils/api";
import { useLiveActions } from "@/components/(playground)/security/live/use-live-actions";

// SHIELD: investigation — the next steps the analyst panel offers, each an
// existing, permission-checked action a person presses; nothing runs on its
// own. Block an address everywhere (/api/blocks: Edge, the Defend SDK, RASP,
// external firewalls and every host), block a network on Edge and open a case
// (the Security command center's routes), freeze or kill a process and
// quarantine a pod (the host agent's actions route), contain an agent (the
// agent authorization kill switch), and on a case: run the AI investigator,
// build the attack story, resolve the case (the cases routes). Each route
// checks the permission, the environment and its guardrails again.

type Answer = { ok: true; data: Record<string, unknown> } | { ok: false; err: string };

async function send(url: string, body: unknown, method: "POST" | "PATCH" = "POST"): Promise<Answer> {
	const m = getMessage();
	try {
		const response = await fetch(url, { method, headers: getRequestHeaders({ "Content-Type": "application/json" }), body: JSON.stringify(body), cache: "no-store" });
		let parsed: Record<string, unknown> = {};
		try {
			parsed = await response.json();
		} catch {
			parsed = {};
		}
		if (!response.ok) return { ok: false, err: typeof parsed.err === "string" ? parsed.err : m.INV_ACT_FAILED };
		return { ok: true, data: parsed };
	} catch {
		return { ok: false, err: m.INV_ACT_FAILED };
	}
}

/** A stable key for an action, for the busy state and the list. */
export function actionKey(a: RecommendedAction): string {
	switch (a.id) {
		case "block_everywhere":
		case "block_network":
			return `${a.id}:${a.target}`;
		case "host_action":
			return `${a.id}:${a.kind}:${a.detectionId}`;
		case "contain_agent":
			return `${a.id}:${a.agentId}`;
		case "open_case":
			return `${a.id}:${a.client}`;
		default:
			return `${a.id}:${a.caseId}`;
	}
}

export function useInvestigationActions(done: () => void) {
	const m = getMessage();
	const live = useLiveActions(done);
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

	const act = useCallback(
		async (a: RecommendedAction, ttlMinutes: number) => {
			const key = actionKey(a);
			switch (a.id) {
				case "block_everywhere":
					return run(key, () => send("/api/blocks", { actor: { kind: "ip", value: a.target }, action: "block", ttlMinutes, reason: m.INV_BLOCK_REASON }), m.INV_ACT_BLOCKED(a.target, ttlMinutes));
				case "block_network":
					return live.scc.block(a.target, "block", ttlMinutes);
				case "host_action": {
					const body: Record<string, unknown> = { kind: a.kind, detectionId: a.detectionId, ttlMinutes, reason: m.INV_BLOCK_REASON };
					if (a.kind === "quarantine_pod") body.podUid = a.podUid;
					else Object.assign(body, { pid: a.pid, start: a.start, name: a.name || undefined });
					return run(key, () => send(`/api/host-agent/hosts/${encodeURIComponent(a.hostAgentId)}/actions`, body), m.HA_ACTION_SENT);
				}
				case "contain_agent":
					return live.aid.kill(a.agentId, a.name);
				case "open_case":
					return !!(await live.scc.openCase(a.client, false));
				case "investigate_case":
					return run(key, () => send(`/api/cases/${encodeURIComponent(a.caseId)}/investigation`, {}), m.INV_ACT_INVESTIGATING);
				case "build_story":
					return run(key, () => send(`/api/cases/${encodeURIComponent(a.caseId)}/attack-story`, {}), m.INV_ACT_STORY);
				case "close_case":
					return run(key, () => send(`/api/cases/${encodeURIComponent(a.caseId)}`, { action: "resolve", resolution: m.INV_CASE_RESOLUTION }, "PATCH"), m.INV_ACT_CLOSED);
			}
		},
		[run, live, m]
	);

	const liveBusy = live.scc.busy || live.aid.busy;
	return { act, busy: busy ?? liveBusy ?? null };
}
