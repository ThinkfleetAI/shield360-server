"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import type { AutoStopSettings } from "@/lib/platform/agent-authorization/auto-stop";
import type { VerifiedRecord } from "@/lib/platform/agent-authorization/kill-record";
import type { Person } from "@/lib/platform/agent-authorization/overview";
import { Chip, INPUT, MUTED, ROW, SECTION_CLASSES, TABLE, TD, TH, THEAD, callAuthz, personName, when } from "./shared";

// SHIELD: the kill switch's record and automatic stop. The buttons follow
// what the server says the viewer may do; it checks again.

type RecordsView = { records: VerifiedRecord[]; chainIntact: boolean; total: number; people: Record<string, Person> };
type StopView = { settings: AutoStopSettings | null; canManage: boolean };

function AutoStop({ agentId, readOnly }: { agentId: string; readOnly: boolean }) {
	const m = getMessage();
	const path = `/api/agent-authorization/agents/${encodeURIComponent(agentId)}/auto-stop`;
	const [view, setView] = useState<StopView | null>(null);
	const [form, setForm] = useState({ spend: "", minutes: "60", refusals: "" });
	const [onDrift, setOnDrift] = useState(false);
	const [busy, setBusy] = useState(false);

	const load = useCallback(async () => {
		try {
			const v = await callAuthz<StopView>(path);
			setView(v);
			if (v.settings) setOnDrift(!!v.settings.onDrift);
			if (v.settings) setForm({ spend: v.settings.spendUsd === null ? "" : String(v.settings.spendUsd), minutes: String(v.settings.spendMinutes), refusals: v.settings.refusals === null ? "" : String(v.settings.refusals) });
		} catch (e) {
			toast.error((e as Error).message);
		}
	}, [path]);

	useEffect(() => {
		load();
	}, [load]);

	if (!view) return null;
	if (!view.settings) return <p className={MUTED}>{m.AGENT_AUTO_STOP_NOT_ENROLLED}</p>;
	const manage = view.canManage && !readOnly;

	const save = async () => {
		setBusy(true);
		try {
			await callAuthz(path, {
				method: "PUT",
				body: JSON.stringify({ spendUsd: form.spend.trim() ? Number(form.spend) : null, spendMinutes: Number(form.minutes) || 60, refusals: form.refusals.trim() ? Number(form.refusals) : null, onDrift }),
			});
			toast.success(m.AGENT_AUTO_STOP_SAVED);
			await load();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};

	const field = (k: keyof typeof form, label: string, placeholder: string) => (
		<label className="flex flex-col gap-1 text-xs text-stone-700 dark:text-stone-200">
			{label}
			<input className={INPUT} inputMode="decimal" placeholder={placeholder} value={form[k]} disabled={!manage || busy} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
		</label>
	);

	return (
		<div className={SECTION_CLASSES}>
			<h3 className="mb-1 text-sm font-medium text-stone-800 dark:text-stone-100">{m.AGENT_AUTO_STOP}</h3>
			<p className={`${MUTED} mb-3 max-w-3xl`}>{m.AGENT_AUTO_STOP_HINT}</p>
			<div className="grid gap-3 sm:grid-cols-3">
				{field("spend", m.AGENT_AUTO_STOP_SPEND, "50")}
				{field("minutes", m.AGENT_AUTO_STOP_MINUTES, "60")}
				{field("refusals", m.AGENT_AUTO_STOP_REFUSALS, "20")}
			</div>
			<label className="mt-3 flex items-center gap-2 text-xs text-stone-700 dark:text-stone-200">
				<input type="checkbox" checked={onDrift} disabled={!manage || busy} onChange={(e) => setOnDrift(e.target.checked)} />
				{m.AGENT_AUTO_STOP_ON_DRIFT}
			</label>
			{manage && (
				<DemoReadOnly>
					<div className="mt-3 flex justify-end">
						<Button size="sm" disabled={busy} onClick={save}>
							{m.AGENT_AUTO_STOP_SAVE}
						</Button>
					</div>
				</DemoReadOnly>
			)}
		</div>
	);
}

export default function StopRecord({ agentId, readOnly }: { agentId: string; readOnly: boolean }) {
	const m = getMessage();
	const path = `/api/agent-authorization/agents/${encodeURIComponent(agentId)}/kill-records`;
	const [view, setView] = useState<RecordsView | null>(null);
	const [failed, setFailed] = useState<string | null>(null);

	const load = useCallback(async () => {
		setFailed(null);
		try {
			setView(await callAuthz<RecordsView>(path));
		} catch (e) {
			setFailed((e as Error).message);
		}
	}, [path]);

	useEffect(() => {
		load();
	}, [load]);

	return (
		<div className="flex flex-col gap-4">
			<AutoStop agentId={agentId} readOnly={readOnly} />
			<section className="flex flex-col gap-2">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<h3 className="text-sm font-medium text-stone-800 dark:text-stone-100">{m.AGENT_STOP_RECORD}</h3>
					<div className="flex items-center gap-2">
						{view && view.total > 0 && <Chip tone={view.chainIntact ? "ok" : "bad"}>{view.chainIntact ? m.AGENT_STOP_RECORD_INTACT : m.AGENT_STOP_RECORD_BROKEN}</Chip>}
						<Button size="sm" variant="outline" asChild>
							<a href={`${path}?export=1`}>{m.AGENT_STOP_RECORD_EXPORT}</a>
						</Button>
					</div>
				</div>
				<p className={`${MUTED} max-w-3xl`}>{m.AGENT_STOP_RECORD_HINT}</p>
				{failed && (
					<p role="alert" className="text-sm text-red-700 dark:text-red-300">
						{failed}
					</p>
				)}
				{!view && !failed && <p className={MUTED}>{m.AGENT_AUTHZ_LOADING}</p>}
				{view && view.records.length === 0 && <p className={MUTED}>{m.AGENT_STOP_RECORD_EMPTY}</p>}
				{view && view.records.length > 0 && (
					<div className="overflow-x-auto">
						<table className={TABLE}>
							<thead className={THEAD}>
								<tr>
									<th className={TH}>#</th>
									<th className={TH}>{m.AGENT_STOP_RECORD}</th>
									<th className={TH} />
									<th className={TH} />
								</tr>
							</thead>
							<tbody>
								{view.records.map((r) => {
									const ok = r.checks.hash && r.checks.link && r.checks.signature;
									return (
										<tr key={r.id} className={ROW}>
											<td className={TD}>{r.seq}</td>
											<td className={TD}>
												<div className="flex flex-col gap-0.5">
													<span>
														{m.AGENT_STOP_RECORD_ACTIONS[r.action] ?? r.action} · {m.AGENT_STOP_RECORD_TRIGGERS[r.trigger] ?? r.trigger} · {r.actorUserId ? personName(view.people, r.actorUserId) : m.AGENT_STOP_RECORD_AUTOMATIC}
													</span>
													{r.reason && <span className={MUTED}>{r.reason}</span>}
												</div>
											</td>
											<td className={TD}>{when(r.createdAt)}</td>
											<td className={TD}>
												<Chip tone={ok ? "ok" : "bad"}>{ok ? m.AGENT_STOP_RECORD_CHECK_OK : m.AGENT_STOP_RECORD_CHECK_BAD}</Chip>
											</td>
										</tr>
									);
								})}
							</tbody>
						</table>
					</div>
				)}
			</section>
		</div>
	);
}
