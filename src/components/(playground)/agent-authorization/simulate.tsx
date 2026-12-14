"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { ACTIONS, REQUEST_KINDS, type Decision } from "@/lib/platform/agent-authorization/types";
import { INPUT, MUTED, OutcomeChip, SECTION_CLASSES, SELECT_CLASSES, callAuthz, list } from "./shared";

// SHIELD: agent authorization — "what would happen if…?": the decision the
// gateways would make now, without logging it. Open to anyone who can read,
// the demo and auditors included.

export default function Simulate({ agentId }: { agentId: string }) {
	const m = getMessage();
	const [kind, setKind] = useState<string>("tool");
	const [target, setTarget] = useState("");
	const [action, setAction] = useState("");
	const [classes, setClasses] = useState("");
	const [cost, setCost] = useState("");
	const [onBehalfOf, setOnBehalfOf] = useState("");
	const [environment, setEnvironment] = useState("production");
	const [result, setResult] = useState<(Decision & { fix: string }) | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const run = async () => {
		setBusy(true);
		setError(null);
		try {
			setResult(
				await callAuthz(`/api/agent-authorization/agents/${agentId}/simulate`, {
					method: "POST",
					body: JSON.stringify({ kind, target, action: action || undefined, dataClasses: list(classes), estimatedCostUsd: cost || undefined, onBehalfOf, environment }),
				})
			);
		} catch (e) {
			setResult(null);
			setError((e as Error).message);
		} finally {
			setBusy(false);
		}
	};

	return (
		<section className={SECTION_CLASSES}>
			<p className={MUTED}>{m.AGENT_AUTHZ_SIM_HINT}</p>
			<div className="grid gap-2 md:grid-cols-3">
				<label className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.AGENT_AUTHZ_SIM_KIND}
					<select className={SELECT_CLASSES} value={kind} onChange={(e) => setKind(e.target.value)}>
						{REQUEST_KINDS.map((k) => (
							<option key={k} value={k}>
								{m.AGENT_AUTHZ_DIMENSION_LABELS[k]}
							</option>
						))}
					</select>
				</label>
				<label className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300 md:col-span-2">
					{m.AGENT_AUTHZ_SIM_TARGET}
					<input className={INPUT} value={target} onChange={(e) => setTarget(e.target.value)} />
				</label>
				{(kind === "tool" || kind === "destination") && (
					<label className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
						{m.AGENT_AUTHZ_SIM_ACTION}
						<select className={SELECT_CLASSES} value={action} onChange={(e) => setAction(e.target.value)}>
							<option value="">—</option>
							{ACTIONS.map((a) => (
								<option key={a} value={a}>
									{m.AGENT_AUTHZ_ACTION_LABELS[a]}
								</option>
							))}
						</select>
					</label>
				)}
				{kind === "data" && (
					<label className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
						{m.AGENT_AUTHZ_SIM_CLASSES}
						<input className={INPUT} value={classes} onChange={(e) => setClasses(e.target.value)} />
					</label>
				)}
				{kind === "model" && (
					<label className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
						{m.AGENT_AUTHZ_SIM_COST}
						<input className={INPUT} type="number" min={0} step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} />
					</label>
				)}
				<label className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.AGENT_AUTHZ_SIM_FOR}
					<input className={INPUT} value={onBehalfOf} onChange={(e) => setOnBehalfOf(e.target.value)} />
				</label>
				<label className="flex flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.AGENT_AUTHZ_SIM_ENV}
					<input className={INPUT} value={environment} onChange={(e) => setEnvironment(e.target.value)} />
				</label>
			</div>
			<div>
				<Button size="sm" disabled={busy || !target.trim()} onClick={run}>
					{m.AGENT_AUTHZ_SIM_RUN}
				</Button>
			</div>
			{error && <p className="text-xs text-red-700 dark:text-red-300">{error}</p>}
			{result && (
				<div className="flex flex-col gap-1 rounded-md border border-stone-200 p-3 text-xs dark:border-stone-800" role="status">
					<div className="flex items-center gap-2">
						<OutcomeChip outcome={result.outcome} />
						<span className="text-stone-800 dark:text-stone-100">{result.message}</span>
					</div>
					{result.fix && (
						<p className="text-stone-600 dark:text-stone-300">
							{m.AGENT_AUTHZ_SIM_FIX}: {result.fix}
						</p>
					)}
					<p className={MUTED}>{m.AGENT_AUTHZ_POLICY_VERSION(result.policyVersion)}</p>
				</div>
			)}
		</section>
	);
}
