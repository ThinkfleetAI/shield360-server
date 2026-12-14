"use client";

// SHIELD: security — a change Rex proposed. Nothing changes until the person
// clicks Confirm; the server then checks the proposal and that person's own
// permission (app/api/chat/proposals). What is shown comes from the server's
// check of the signed proposal, never from the model's text.

import { useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, ShieldQuestion, XCircle } from "lucide-react";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";

type Checked = { tool: string; params: Array<{ name: string; value: string }>; expiresAt: string };
type State =
	| { kind: "checking" }
	| { kind: "ready"; data: Checked }
	| { kind: "running"; data: Checked }
	| { kind: "done"; data: Checked; message: string | null }
	| { kind: "cancelled"; data: Checked }
	| { kind: "refused"; message: string };

async function post(action: "check" | "confirm", token: string): Promise<{ ok: boolean; body: { data?: unknown; err?: string } }> {
	try {
		const res = await fetch("/api/chat/proposals", {
			method: "POST",
			headers: { ...getRequestHeaders(), "Content-Type": "application/json" },
			body: JSON.stringify({ action, token }),
		});
		const body = await res.json().catch(() => ({}));
		return { ok: res.ok, body };
	} catch {
		return { ok: false, body: {} };
	}
}

export default function ProposalCard({ token }: { token: string }) {
	const m = getMessage();
	const [state, setState] = useState<State>({ kind: "checking" });

	useEffect(() => {
		let live = true;
		post("check", token).then(({ ok, body }) => {
			if (!live) return;
			if (ok && body.data) setState({ kind: "ready", data: body.data as Checked });
			else setState({ kind: "refused", message: body.err || m.REX_PROPOSAL_INVALID });
		});
		return () => {
			live = false;
		};
	}, [token, m.REX_PROPOSAL_INVALID]);

	const confirm = async () => {
		if (state.kind !== "ready") return;
		const data = state.data;
		setState({ kind: "running", data });
		const { ok, body } = await post("confirm", token);
		if (ok) setState({ kind: "done", data, message: ((body.data as { message?: string | null }) || {}).message ?? null });
		else setState({ kind: "refused", message: body.err || m.REX_PROPOSAL_FAILED });
	};

	const data = "data" in state ? state.data : null;
	const label = data ? m.REX_PROPOSAL_TOOL_LABELS[data.tool] || data.tool : m.REX_PROPOSAL_TITLE;

	return (
		<div data-testid="rex-proposal" className="my-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/30">
			<div className="flex items-center gap-2 font-medium text-stone-900 dark:text-stone-100">
				<ShieldQuestion className="h-4 w-4 text-amber-600" aria-hidden="true" />
				<span>
					{m.REX_PROPOSAL_TITLE}: {label}
				</span>
			</div>
			{state.kind === "checking" ? (
				<div className="mt-2 flex items-center gap-2 text-stone-600 dark:text-stone-300">
					<Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
					{m.REX_PROPOSAL_CHECKING}
				</div>
			) : null}
			{data ? (
				<>
					<p className="mt-1 text-stone-700 dark:text-stone-300">{m.REX_PROPOSAL_INTRO}</p>
					<dl className="mt-2 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 rounded-md bg-white p-2 font-mono text-xs dark:bg-stone-900">
						{data.params.map((p) => (
							<div key={p.name} className="contents">
								<dt className="text-stone-500 dark:text-stone-400">{p.name}</dt>
								<dd className="break-all text-stone-900 dark:text-stone-100">{p.value}</dd>
							</div>
						))}
					</dl>
					<p className="mt-1 text-xs text-stone-500 dark:text-stone-400">{m.REX_PROPOSAL_EXPIRES(new Date(data.expiresAt).toLocaleTimeString())}</p>
				</>
			) : null}
			{state.kind === "ready" ? (
				<div className="mt-3 flex gap-2">
					<button type="button" onClick={confirm} className="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-white hover:opacity-90">
						{m.REX_PROPOSAL_CONFIRM}
					</button>
					<button
						type="button"
						onClick={() => setState({ kind: "cancelled", data: state.data })}
						className="rounded-md border border-stone-300 px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-200 dark:hover:bg-stone-800"
					>
						{m.REX_PROPOSAL_CANCEL}
					</button>
				</div>
			) : null}
			{state.kind === "running" ? (
				<div className="mt-2 flex items-center gap-2 text-stone-600 dark:text-stone-300">
					<Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
					{m.REX_PROPOSAL_RUNNING}
				</div>
			) : null}
			{state.kind === "done" ? (
				<div className="mt-2 flex items-center gap-2 text-emerald-700 dark:text-emerald-400">
					<CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
					{state.message || m.REX_PROPOSAL_DONE}
				</div>
			) : null}
			{state.kind === "cancelled" ? (
				<div className="mt-2 flex items-center gap-2 text-stone-600 dark:text-stone-300">
					<XCircle className="h-3.5 w-3.5" aria-hidden="true" />
					{m.REX_PROPOSAL_CANCELLED}
				</div>
			) : null}
			{state.kind === "refused" ? (
				<div role="alert" className="mt-2 flex items-center gap-2 text-rose-700 dark:text-rose-400">
					<AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
					{state.message}
				</div>
			) : null}
		</div>
	);
}
