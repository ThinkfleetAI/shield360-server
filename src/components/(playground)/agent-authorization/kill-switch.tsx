"use client";

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import type { AgentListRow } from "@/lib/platform/agent-authorization/overview";
import { INPUT, callAuthz } from "./shared";

// SHIELD: agent authorization — the kill switch, with a reason and a
// confirmation; clearing it gives nothing back. Shown to people who may
// manage; the server checks again.

type KillSwitchAgent = Pick<AgentListRow, "id" | "name"> & { profile: { killedAt: string | null } | null };

export default function KillSwitch({ agent, onChanged, compact }: { agent: KillSwitchAgent; onChanged: () => void; compact?: boolean }) {
	const m = getMessage();
	const [confirming, setConfirming] = useState(false);
	const [reason, setReason] = useState("");
	const [busy, setBusy] = useState(false);
	const killed = !!agent.profile?.killedAt;

	const send = async (method: "POST" | "DELETE") => {
		setBusy(true);
		try {
			await callAuthz(`/api/agent-authorization/agents/${agent.id}/kill`, method === "POST" ? { method, body: JSON.stringify({ reason }) } : { method });
			toast.success(method === "POST" ? m.AGENT_AUTHZ_KILL_DONE : m.AGENT_AUTHZ_REINSTATED);
			setConfirming(false);
			setReason("");
			onChanged();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};

	if (killed) {
		return (
			<DemoReadOnly>
				<Button size="sm" variant="outline" disabled={busy} onClick={() => send("DELETE")}>
					{m.AGENT_AUTHZ_REINSTATE}
				</Button>
			</DemoReadOnly>
		);
	}
	if (!confirming) {
		return (
			<DemoReadOnly>
				<Button size="sm" variant="destructive" className={compact ? "h-7 px-2 text-xs" : ""} onClick={() => setConfirming(true)}>
					{m.AGENT_AUTHZ_KILL}
				</Button>
			</DemoReadOnly>
		);
	}
	return (
		<div role="alertdialog" aria-label={m.AGENT_AUTHZ_KILL_CONFIRM_TITLE(agent.name)} className="flex max-w-sm flex-col gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-xs text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200">
			<p className="font-medium">{m.AGENT_AUTHZ_KILL_CONFIRM_TITLE(agent.name)}</p>
			<p>{m.AGENT_AUTHZ_KILL_CONFIRM_BODY}</p>
			<label className="flex flex-col gap-1">
				{m.AGENT_AUTHZ_KILL_REASON}
				<input className={INPUT} value={reason} onChange={(e) => setReason(e.target.value)} />
			</label>
			<div className="flex gap-2">
				<Button size="sm" variant="destructive" disabled={busy || reason.trim().length < 5} onClick={() => send("POST")}>
					{m.AGENT_AUTHZ_KILL}
				</Button>
				<Button size="sm" variant="outline" onClick={() => setConfirming(false)}>
					{m.AGENT_AUTHZ_CANCEL}
				</Button>
			</div>
		</div>
	);
}
