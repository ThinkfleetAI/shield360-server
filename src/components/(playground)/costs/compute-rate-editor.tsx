"use client";

/**
 * SHIELD: Costs → Compute — set a project's own rate, or the bill project, for
 * one cluster or for servers outside Kubernetes. The server checks
 * costs.manage; this only hides the form from someone who would be refused.
 */

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { SERVERS_KEY, type RateOverride } from "@/lib/platform/compute-cost/shared";
import { getRequestHeaders } from "@/utils/api";

export async function saveRate(value: RateOverride): Promise<void> {
	const response = await fetch("/api/costs/compute/rates", {
		method: "PUT",
		cache: "no-store",
		headers: getRequestHeaders({ "Content-Type": "application/json" }),
		body: JSON.stringify(value),
	});
	if (!response.ok) {
		const body = (await response.json().catch(() => ({}))) as { err?: string };
		throw new Error(body.err || getMessage().COMPUTE_COSTS_RATES_FAILED);
	}
}

const text = (v: number | null) => (v === null ? "" : String(v));

export default function ComputeRateEditor({
	cluster,
	label,
	current,
	onDone,
}: {
	cluster: string;
	label: string;
	current: RateOverride | null;
	onDone: (changed: boolean) => void;
}) {
	const m = getMessage();
	const [cpu, setCpu] = useState(text(current?.cpuCoreHour ?? null));
	const [mem, setMem] = useState(text(current?.memGiBHour ?? null));
	const [project, setProject] = useState(current?.billProject ?? "");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const servers = cluster === SERVERS_KEY;

	const submit = async (clear: boolean) => {
		const cpuValue = clear || !cpu.trim() ? null : Number(cpu);
		const memValue = clear || !mem.trim() ? null : Number(mem);
		if ((cpuValue === null) !== (memValue === null)) {
			setError(m.COMPUTE_COSTS_RATES_BOTH);
			return;
		}
		setBusy(true);
		setError(null);
		try {
			await saveRate({ cluster, cpuCoreHour: cpuValue, memGiBHour: memValue, billProject: clear || servers || !project.trim() ? null : project.trim() });
			toast.success(m.COMPUTE_COSTS_RATES_SAVED);
			onDone(true);
		} catch (err) {
			setError(err instanceof Error ? err.message : m.COMPUTE_COSTS_RATES_FAILED);
		} finally {
			setBusy(false);
		}
	};

	return (
		<form
			className="mt-3 flex flex-col gap-3 rounded-md border border-stone-200 p-3 text-xs dark:border-stone-800"
			onSubmit={(e) => {
				e.preventDefault();
				void submit(false);
			}}
		>
			<div>
				<p className="font-medium text-stone-800 dark:text-stone-200">{m.COMPUTE_COSTS_RATES_TITLE(label)}</p>
				<p className="mt-1 max-w-3xl text-stone-500 dark:text-stone-400">{m.COMPUTE_COSTS_RATES_INTRO}</p>
			</div>
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
				<label className="flex flex-col gap-1">
					<span className="text-stone-600 dark:text-stone-300">{m.COMPUTE_COSTS_RATES_CPU}</span>
					<Input inputMode="decimal" value={cpu} onChange={(e) => setCpu(e.target.value)} placeholder="0.0316" aria-label={m.COMPUTE_COSTS_RATES_CPU} />
				</label>
				<label className="flex flex-col gap-1">
					<span className="text-stone-600 dark:text-stone-300">{m.COMPUTE_COSTS_RATES_MEM}</span>
					<Input inputMode="decimal" value={mem} onChange={(e) => setMem(e.target.value)} placeholder="0.0042" aria-label={m.COMPUTE_COSTS_RATES_MEM} />
				</label>
				{servers ? null : (
					<label className="flex flex-col gap-1" title={m.COMPUTE_COSTS_RATES_PROJECT_HINT}>
						<span className="text-stone-600 dark:text-stone-300">{m.COMPUTE_COSTS_RATES_PROJECT}</span>
						<Input value={project} onChange={(e) => setProject(e.target.value)} maxLength={256} aria-label={m.COMPUTE_COSTS_RATES_PROJECT} />
					</label>
				)}
			</div>
			{error ? <p className="text-red-700 dark:text-red-300">{error}</p> : null}
			<div className="flex flex-wrap gap-2">
				<Button type="submit" size="sm" disabled={busy}>
					{m.COMPUTE_COSTS_RATES_SAVE}
				</Button>
				{current ? (
					<Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void submit(true)}>
						{m.COMPUTE_COSTS_RATES_CLEAR}
					</Button>
				) : null}
				<Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => onDone(false)}>
					{m.COMPUTE_COSTS_RATES_CANCEL}
				</Button>
			</div>
		</form>
	);
}
