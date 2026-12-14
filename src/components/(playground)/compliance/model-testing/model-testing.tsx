"use client";

/**
 * SHIELD: Govern → Model testing.
 *
 * Every AI system in the current environment with its testing and oversight
 * records (NAIC AI Risk Evaluation Supplement, Exhibit C 10–14 and Exhibit B
 * 3j): when it was last validated, when it is next due, open material
 * changes, the latest drift level and compliance review, open regulatory
 * actions and complaints. Opening one (?asset=<key>) shows its registers as
 * tabs (system-view.tsx).
 */

import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronRight } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import type { SystemList } from "@/lib/platform/governance/model-testing";
import { LIMITS, ROUTE, systemHref } from "@/lib/platform/governance/model-testing/types";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { API, call } from "./api";
import { Badge, ROW, SELECT_CLASS, TABLE, TD, TH, optionLabel } from "./fields";
import { STATE_TONE } from "./state";
import SystemView from "./system-view";

type ListData = SystemList & { canManage: boolean; options: { assets: { key: string; name: string; type: string }[] } | null };

function DefaultCadence({ months, revalidateDays, onSaved }: { months: number; revalidateDays: number; onSaved: () => void }) {
	const m = getMessage();
	const [value, setValue] = useState({ months: String(months), revalidateDays: String(revalidateDays) });
	const [busy, setBusy] = useState(false);
	const save = async () => {
		setBusy(true);
		const result = await call("PUT", `${API}/cadence`, { months: Number(value.months), revalidateDays: Number(value.revalidateDays) });
		setBusy(false);
		if (!result.ok) return void toast.error(result.err, { id: "model-testing-cadence" });
		toast.success(m.MODEL_TESTING_SAVED, { id: "model-testing-cadence" });
		onSaved();
	};
	return (
		<DemoReadOnly>
			<div className="flex flex-wrap items-center gap-2 text-sm">
				<label htmlFor="mt-default-months" className="text-xs text-stone-600 dark:text-stone-300">
					{m.MODEL_TESTING_DEFAULT_CADENCE}
				</label>
				<Input id="mt-default-months" type="number" min={1} max={LIMITS.cadenceMonths} className="h-8 w-20" value={value.months} onChange={(e) => setValue((v) => ({ ...v, months: e.target.value }))} />
				<label htmlFor="mt-default-days" className="text-xs text-stone-600 dark:text-stone-300">
					{m.MODEL_TESTING_REVALIDATE_DAYS}
				</label>
				<Input id="mt-default-days" type="number" min={1} max={LIMITS.revalidateDays} className="h-8 w-20" value={value.revalidateDays} onChange={(e) => setValue((v) => ({ ...v, revalidateDays: e.target.value }))} />
				<Button size="sm" variant="outline" onClick={save} disabled={busy}>
					{m.MODEL_TESTING_SAVE}
				</Button>
			</div>
		</DemoReadOnly>
	);
}

export default function ModelTesting() {
	const m = getMessage();
	const router = useRouter();
	const searchParams = useSearchParams();
	const pingStatus = useRootStore(getPingStatus);
	const projectId = useRootStore(getCurrentProject)?.id;
	const environment = useRootStore(getCurrentProjectEnvironment);
	const [list, setList] = useState<ListData | null>(null);
	const [error, setError] = useState("");
	const [version, setVersion] = useState(0);
	const [asset, setAsset] = useState(() => searchParams.get("asset") || "");
	const [adding, setAdding] = useState("");

	const load = useCallback(async () => {
		const result = await call<ListData>("GET", `${API}?options=1`);
		if (!result.ok) return setError(result.err);
		setError("");
		setList(result.data);
	}, []);
	// Another project or environment never shows the previous one's records.
	useEffect(() => {
		setList(null);
	}, [projectId, environment]);
	useEffect(() => {
		if (pingStatus !== "success") return;
		load();
	}, [load, pingStatus, projectId, environment, version]);

	const open = useCallback(
		(key: string) => {
			setAsset(key);
			router.replace(key ? systemHref(key) : ROUTE, { scroll: false });
		},
		[router]
	);

	if (pingStatus !== "success") return <IntermediateState type="loading" />;
	if (asset) {
		return (
			<div className="flex flex-col gap-3">
				<button type="button" className="self-start text-sm text-stone-600 hover:underline dark:text-stone-300" onClick={() => { open(""); setVersion((v) => v + 1); }}>
					{m.MODEL_TESTING_BACK}
				</button>
				<SystemView assetKey={asset} reloadKey={`${projectId || ""}:${environment || ""}`} />
			</div>
		);
	}
	if (error && !list) {
		return (
			<div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
				<p>{error}</p>
				<Button size="sm" variant="outline" className="mt-2" onClick={load}>
					{m.CONTROLS_RETRY}
				</Button>
			</div>
		);
	}
	if (!list) return <IntermediateState type="loading" />;
	const s = list.summary;
	const listed = new Set(list.systems.map((x) => x.assetKey));
	const addable = (list.options?.assets ?? []).filter((a) => !listed.has(a.key));

	return (
		<div className="flex flex-col gap-4">
			<p className="text-sm text-stone-600 dark:text-stone-300">{m.MODEL_TESTING_INTRO}</p>
			<div className="grid grid-cols-2 gap-3 md:grid-cols-6">
				<Tile label={m.MODEL_TESTING_TILE_SYSTEMS} value={s.systems} />
				<Tile label={m.MODEL_TESTING_TILE_NEVER} value={s.never} tone={s.never ? "text-amber-600 dark:text-amber-400" : undefined} />
				<Tile label={m.MODEL_TESTING_TILE_OVERDUE} value={s.overdue} tone={s.overdue ? "text-red-600 dark:text-red-400" : undefined} />
				<Tile label={m.MODEL_TESTING_TILE_OPEN_CHANGES} value={s.openChanges} tone={s.openChanges ? "text-amber-600 dark:text-amber-400" : undefined} />
				<Tile label={m.MODEL_TESTING_TILE_DRIFT} value={s.driftAct} tone={s.driftAct ? "text-red-600 dark:text-red-400" : undefined} />
				<Tile label={m.MODEL_TESTING_TILE_ACTIONS} value={s.actionsOpen} />
			</div>
			{list.inventoryUnavailable ? (
				<p className="rounded-sm border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">{m.MODEL_TESTING_INVENTORY_UNAVAILABLE}</p>
			) : null}
			{list.canManage ? <DefaultCadence key={`${list.cadence.months}:${list.cadence.revalidateDays}`} months={list.cadence.months} revalidateDays={list.cadence.revalidateDays} onSaved={() => setVersion((v) => v + 1)} /> : null}

			<Panel
				title={m.MODEL_TESTING_SYSTEMS_TITLE(list.systems.length)}
				actions={
					list.canManage && addable.length ? (
						<div className="flex items-center gap-2">
							<select className={`${SELECT_CLASS} h-8 w-56`} value={adding} aria-label={m.MODEL_TESTING_ADD_SYSTEM} onChange={(e) => setAdding(e.target.value)}>
								<option value="">{m.MODEL_TESTING_ADD_SYSTEM}</option>
								{addable.map((a) => (
									<option key={a.key} value={a.key}>
										{a.name} · {m.INVENTORY_TYPE_LABELS[a.type as keyof typeof m.INVENTORY_TYPE_LABELS] || a.type}
									</option>
								))}
							</select>
							<Button size="sm" disabled={!adding} onClick={() => open(adding)}>
								{m.MODEL_TESTING_OPEN_SYSTEM}
							</Button>
						</div>
					) : null
				}
			>
				{!list.systems.length ? (
					<p className="text-sm text-stone-500 dark:text-stone-400" data-testid="mt-empty">
						{m.MODEL_TESTING_EMPTY}
					</p>
				) : (
					<div className="overflow-x-auto">
						<table className={TABLE}>
							<thead>
								<tr>
									<th className={TH}>{m.MODEL_TESTING_COL_SYSTEM}</th>
									<th className={TH}>{m.MODEL_TESTING_LAST_VALIDATED}</th>
									<th className={TH}>{m.MODEL_TESTING_NEXT_DUE}</th>
									<th className={TH}>{m.MODEL_TESTING_COL_STATE}</th>
									<th className={TH}>{m.MODEL_TESTING_OPEN_CHANGES}</th>
									<th className={TH}>{m.MODEL_TESTING_COL_DRIFT}</th>
									<th className={TH}>{m.MODEL_TESTING_COL_REVIEW}</th>
									<th className={TH}>{m.MODEL_TESTING_COL_ACTIONS}</th>
									<th className={TH}>{m.MODEL_TESTING_COL_COMPLAINTS}</th>
									<th className={TH} />
								</tr>
							</thead>
							<tbody>
								{list.systems.map((row) => (
									<tr key={row.assetKey} className={`${ROW} cursor-pointer hover:bg-stone-50 dark:hover:bg-stone-800/50`} onClick={() => open(row.assetKey)}>
										<td className={TD} title={row.assetKey}>
											{row.assetName}
											{row.assetType ? <span className="ml-1 text-xs text-stone-500 dark:text-stone-400">· {m.INVENTORY_TYPE_LABELS[row.assetType as keyof typeof m.INVENTORY_TYPE_LABELS] || row.assetType}</span> : null}
										</td>
										<td className={`${TD} whitespace-nowrap`}>{row.schedule.lastValidated ?? "—"}</td>
										<td className={`${TD} whitespace-nowrap`}>{row.schedule.nextDue ?? m.MODEL_TESTING_DUE_NOW}</td>
										<td className={TD}>
											<Badge tone={STATE_TONE[row.schedule.state]}>{m.MODEL_TESTING_STATE_LABELS[row.schedule.state]}</Badge>
										</td>
										<td className={`${TD} tabular-nums`}>{row.schedule.openChanges || "—"}</td>
										<td className={TD}>{row.driftLevel ? optionLabel("level", row.driftLevel) : "—"}</td>
										<td className={TD}>{row.lastReview ? `${row.lastReview.reviewedOn} · ${optionLabel("conclusion", row.lastReview.conclusion)}` : "—"}</td>
										<td className={`${TD} tabular-nums`}>{row.counts.actionsOpen || "—"}</td>
										<td className={`${TD} tabular-nums`}>{row.counts.complaints ? m.MODEL_TESTING_COMPLAINT_COUNT(row.counts.complaints, row.counts.complaintsOpen) : "—"}</td>
										<td className={TD}>
											<ChevronRight className="h-4 w-4 text-stone-400" />
										</td>
									</tr>
								))}
							</tbody>
						</table>
					</div>
				)}
			</Panel>
		</div>
	);
}
