"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import type { BlueprintSpec, DriftItem } from "@/lib/platform/agent-blueprints/spec";
import type { BlueprintPage } from "@/lib/platform/agent-blueprints/store";
import { Chip, INPUT, MUTED, ROW, SECTION_CLASSES, TABLE, TD, TH, THEAD, callAuthz, list, when } from "./shared";

// SHIELD: agent Blueprints — the approved design, its drift and taking drift
// in. The buttons follow what the server says the viewer may do; it checks
// again.

type View = BlueprintPage & { canManage: boolean };
type Form = { models: string; tools: string; data: string; destinations: string; spend: string; note: string };

const toForm = (s: BlueprintSpec): Form => ({
	models: s.models.join(", "),
	tools: s.tools.join(", "),
	data: s.data.join(", "),
	destinations: s.destinations.join(", "),
	spend: s.monthlySpendUsd === null ? "" : String(s.monthlySpendUsd),
	note: "",
});

const driftKey = (d: DriftItem) => `${d.kind}\u0000${d.dimension}\u0000${d.target}`;

function SpecView({ spec }: { spec: BlueprintSpec }) {
	const m = getMessage();
	const rows: [string, string][] = [
		[m.AGENT_BLUEPRINT_MODELS, spec.models.join(", ")],
		[m.AGENT_BLUEPRINT_TOOLS, spec.tools.join(", ")],
		[m.AGENT_BLUEPRINT_DATA, spec.data.join(", ")],
		[m.AGENT_BLUEPRINT_DESTINATIONS, spec.destinations.join(", ")],
		[m.AGENT_BLUEPRINT_SPEND, spec.monthlySpendUsd === null ? "" : `$${spec.monthlySpendUsd}`],
	];
	return (
		<dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-xs">
			{rows.map(([label, value]) => (
				<div key={label} className="contents">
					<dt className="text-stone-500 dark:text-stone-400">{label}</dt>
					<dd className="wrap-break-word font-mono text-stone-800 dark:text-stone-100">{value || m.AGENT_BLUEPRINT_NOTHING}</dd>
				</div>
			))}
		</dl>
	);
}

export default function Blueprint({ agentId, readOnly }: { agentId: string; readOnly: boolean }) {
	const m = getMessage();
	const [view, setView] = useState<View | null>(null);
	const [failed, setFailed] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [form, setForm] = useState<Form | null>(null);
	const [chosen, setChosen] = useState<Set<string>>(new Set());

	const path = `/api/agent-authorization/agents/${encodeURIComponent(agentId)}/blueprint`;
	const load = useCallback(async () => {
		setFailed(null);
		try {
			setView(await callAuthz<View>(path));
			setChosen(new Set());
		} catch (e) {
			setFailed((e as Error).message);
		}
	}, [path]);

	useEffect(() => {
		load();
	}, [load]);

	const post = async (body: Record<string, unknown>, done: string) => {
		setBusy(true);
		try {
			await callAuthz(path, { method: "POST", body: JSON.stringify(body) });
			toast.success(done);
			setForm(null);
			await load();
		} catch (e) {
			toast.error((e as Error).message);
		} finally {
			setBusy(false);
		}
	};

	if (failed) {
		return (
			<div role="alert" className="flex items-center gap-3 text-sm text-red-700 dark:text-red-300">
				{failed}
				<Button size="sm" variant="outline" onClick={load}>
					{m.AGENT_AUTHZ_RETRY}
				</Button>
			</div>
		);
	}
	if (!view) return <p className={MUTED}>{m.AGENT_AUTHZ_LOADING}</p>;
	const manage = view.canManage && !readOnly;

	const saveForm = () => {
		if (!form) return;
		const spend = form.spend.trim();
		post(
			{
				action: "draft",
				note: form.note,
				spec: { models: list(form.models), tools: list(form.tools), data: list(form.data), destinations: list(form.destinations), monthlySpendUsd: spend ? Number(spend) : null },
			},
			m.AGENT_BLUEPRINT_SAVED
		);
	};

	const field = (k: keyof Form, label: string, extra: Record<string, unknown> = {}) => (
		<label className="flex flex-col gap-1 text-xs text-stone-700 dark:text-stone-200">
			{label}
			<input className={INPUT} value={form?.[k] ?? ""} disabled={busy} onChange={(e) => setForm({ ...(form as Form), [k]: e.target.value })} {...extra} />
		</label>
	);

	return (
		<div className="flex flex-col gap-4">
			<p className={`${MUTED} max-w-3xl`}>{m.AGENT_BLUEPRINT_HINT}</p>

			{view.approved ? (
				<div className={SECTION_CLASSES}>
					<div className="mb-2 flex flex-wrap items-center justify-between gap-2">
						<p className="text-xs font-medium text-stone-800 dark:text-stone-100">{m.AGENT_BLUEPRINT_APPROVED(view.approved.version, when(view.approved.approvedAt))}</p>
						{manage && !view.draft && !form && (
							<DemoReadOnly>
								<Button size="sm" variant="outline" disabled={busy} onClick={() => setForm(toForm(view.approved!.spec))}>
									{m.AGENT_BLUEPRINT_EDIT}
								</Button>
							</DemoReadOnly>
						)}
					</div>
					<SpecView spec={view.approved.spec} />
				</div>
			) : (
				<p className={MUTED}>{m.AGENT_BLUEPRINT_NONE}</p>
			)}

			{view.draft && !form && (
				<div className={SECTION_CLASSES}>
					<div className="mb-2 flex flex-wrap items-center justify-between gap-2">
						<p className="text-xs font-medium text-stone-800 dark:text-stone-100">
							{m.AGENT_BLUEPRINT_DRAFT(view.draft.version)} · {m.AGENT_BLUEPRINT_SOURCE[view.draft.source] ?? view.draft.source}
						</p>
						{manage && (
							<DemoReadOnly>
								<div className="flex gap-2">
									<Button size="sm" variant="outline" disabled={busy} onClick={() => setForm(toForm(view.draft!.spec))}>
										{m.AGENT_BLUEPRINT_EDIT}
									</Button>
									<Button size="sm" disabled={busy} onClick={() => post({ action: "approve", id: view.draft!.id }, m.AGENT_BLUEPRINT_APPROVED_DONE)}>
										{m.AGENT_BLUEPRINT_APPROVE}
									</Button>
								</div>
							</DemoReadOnly>
						)}
					</div>
					<SpecView spec={view.draft.spec} />
				</div>
			)}

			{manage && !form && (
				<DemoReadOnly>
					<Button size="sm" variant="outline" className="w-fit" disabled={busy} onClick={() => post({ action: "draft", fromObserved: true }, m.AGENT_BLUEPRINT_SAVED)}>
						{m.AGENT_BLUEPRINT_DRAFT_FROM_OBSERVED}
					</Button>
				</DemoReadOnly>
			)}

			{form && (
				<div className={SECTION_CLASSES}>
					<div className="grid gap-3 sm:grid-cols-2">
						{field("models", m.AGENT_BLUEPRINT_MODELS)}
						{field("tools", m.AGENT_BLUEPRINT_TOOLS)}
						{field("data", m.AGENT_BLUEPRINT_DATA)}
						{field("destinations", m.AGENT_BLUEPRINT_DESTINATIONS)}
						{field("spend", m.AGENT_BLUEPRINT_SPEND, { inputMode: "decimal" })}
						{field("note", m.AGENT_BLUEPRINT_NOTE, { maxLength: 1000 })}
					</div>
					<p className={`${MUTED} mt-2`}>{m.AGENT_BLUEPRINT_LIST_HINT}</p>
					<div className="mt-3 flex justify-end gap-2">
						<Button size="sm" variant="ghost" disabled={busy} onClick={() => setForm(null)}>
							{m.CANCEL}
						</Button>
						<Button size="sm" disabled={busy} onClick={saveForm}>
							{m.AGENT_BLUEPRINT_SAVE_DRAFT}
						</Button>
					</div>
				</div>
			)}

			{view.approved && (
				<section className="flex flex-col gap-2">
					<h3 className="text-sm font-medium text-stone-800 dark:text-stone-100">{m.AGENT_BLUEPRINT_DRIFT}</h3>
					{view.drift.length === 0 ? (
						<p className={MUTED}>{m.AGENT_BLUEPRINT_NO_DRIFT}</p>
					) : (
						<>
							<div className="overflow-x-auto">
								<table className={TABLE}>
									<thead className={THEAD}>
										<tr>
											{manage && <th className={TH} />}
											<th className={TH}>{m.AGENT_BLUEPRINT_DRIFT}</th>
											<th className={TH} />
											<th className={TH} />
										</tr>
									</thead>
									<tbody>
										{view.drift.map((d) => {
											const key = driftKey(d);
											return (
												<tr key={key} className={ROW}>
													{manage && (
														<td className={TD}>
															<input
																type="checkbox"
																aria-label={`${d.dimension} ${d.target}`}
																checked={chosen.has(key)}
																onChange={(e) => {
																	const next = new Set(chosen);
																	if (e.target.checked) next.add(key);
																	else next.delete(key);
																	setChosen(next);
																}}
															/>
														</td>
													)}
													<td className={TD}>
														<Chip tone={d.kind === "attempted" ? "neutral" : "warn"}>{m.AGENT_BLUEPRINT_DRIFT_KIND[d.kind]}</Chip>
													</td>
													<td className={`${TD} font-mono`}>
														{m.AGENT_BLUEPRINT_DIMENSION_LABELS[d.dimension]} · {d.kind === "spend" ? `$${d.target}` : d.target}
													</td>
													<td className={TD}>{d.count ? `${d.count}× · ${when(d.lastAt)}` : ""}</td>
												</tr>
											);
										})}
									</tbody>
								</table>
							</div>
							{manage && (
								<DemoReadOnly>
									<div className="flex flex-wrap items-center gap-3">
										<Button
											size="sm"
											disabled={busy || chosen.size === 0}
											onClick={() =>
												post(
													{ action: "accept_drift", items: view.drift.filter((d) => chosen.has(driftKey(d))).map((d) => ({ kind: d.kind, dimension: d.dimension, target: d.target })) },
													m.AGENT_BLUEPRINT_ACCEPTED
												)
											}
										>
											{m.AGENT_BLUEPRINT_ACCEPT}
										</Button>
										<span className={MUTED}>{m.AGENT_BLUEPRINT_STOP_HINT}</span>
									</div>
								</DemoReadOnly>
							)}
						</>
					)}
				</section>
			)}

			{view.history.length > 0 && (
				<section className="flex flex-col gap-2">
					<h3 className="text-sm font-medium text-stone-800 dark:text-stone-100">{m.AGENT_BLUEPRINT_HISTORY}</h3>
					<ul className="flex flex-col gap-1 text-xs text-stone-700 dark:text-stone-200">
						{view.history.map((b) => (
							<li key={b.id}>
								v{b.version} · {m.AGENT_BLUEPRINT_STATUS[b.status]} · {m.AGENT_BLUEPRINT_SOURCE[b.source] ?? b.source} · {when(b.approvedAt ?? b.createdAt)}
								{b.note && ` · ${b.note}`}
							</li>
						))}
					</ul>
				</section>
			)}
		</div>
	);
}
