"use client";

/**
 * SHIELD: inventory lifecycle — the daily inventory history on the inventory
 * page: one row per recorded day with what was added, removed and changed,
 * that day's changes on request, the inventory "as of" that day for download,
 * and the organisation's grace period and retention.
 */

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Download, Lock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Panel } from "@/components/(playground)/compliance/parts";
import { LifecycleBadge } from "@/components/(playground)/compliance/inventory-lifecycle/lifecycle-badge";
import getMessage from "@/constants/messages";
import { assetHref } from "@/lib/platform/governance/inventory/links";
import type { ChangeView, HistoryEntry, LifecycleSettings } from "@/lib/platform/governance/inventory/lifecycle/model";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type Bounds = Record<keyof LifecycleSettings, { min: number; max: number }>;
type SettingsPayload = { settings: LifecycleSettings; bounds: Bounds; canManage?: boolean };
type DayPayload = { entry: HistoryEntry; changes: ChangeView[]; truncated: boolean };

const PAGE = 30;
const TOAST_ID = "ai-inventory-history";

async function downloadAsOf(day: string) {
	const m = getMessage();
	try {
		const response = await fetch(`/api/governance/inventory/export?format=csv&asOf=${encodeURIComponent(day)}`, { headers: getRequestHeaders() });
		if (!response.ok) throw new Error(String(response.status));
		const blob = await response.blob();
		const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || `shield360-ai-inventory_as-of_${day}.csv`;
		const href = URL.createObjectURL(blob);
		const anchor = document.createElement("a");
		anchor.href = href;
		anchor.download = name;
		anchor.click();
		URL.revokeObjectURL(href);
	} catch {
		toast.error(m.INVENTORY_EXPORT_FAILED, { id: TOAST_ID });
	}
}

function DayChanges({ day }: { day: string }) {
	const m = getMessage();
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<DayPayload>();
	useEffect(() => {
		fireRequest({ requestType: "GET", url: `/api/governance/inventory/history?day=${encodeURIComponent(day)}`, responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [day]);
	const payload = data as DayPayload | null;
	if (!isFetched && isLoading) return <p className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_LIFECYCLE_LOADING}</p>;
	if (error && !payload) return <p className="text-xs text-red-700 dark:text-red-300">{typeof error === "string" ? error : m.INVENTORY_HISTORY_LOAD_FAILED}</p>;
	if (!payload) return null;
	if (payload.entry.baseline) return <p className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_HISTORY_BASELINE_DAY}</p>;
	if (!payload.changes.length) return <p className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_HISTORY_NO_CHANGES}</p>;
	return (
		<>
			<ul className="space-y-1">
				{payload.changes.map((c) => (
					<li key={`${c.kind}-${c.assetKey}`} className="flex flex-wrap items-center gap-2 text-xs">
						<span className="w-20 shrink-0 font-medium text-stone-600 dark:text-stone-300">{m.INVENTORY_HISTORY_KIND_LABELS[c.kind]}</span>
						<Link href={assetHref(c.assetKey)} className="text-stone-800 hover:underline dark:text-stone-200">
							{c.name || c.assetKey}
						</Link>
						<span className="text-stone-500 dark:text-stone-400">{m.INVENTORY_TYPE_LABELS[c.assetType]}</span>
						{c.fromState !== c.toState ? (
							<span className="inline-flex items-center gap-1">
								<LifecycleBadge state={c.fromState} />→<LifecycleBadge state={c.toState} />
							</span>
						) : null}
					</li>
				))}
			</ul>
			{payload.truncated ? <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_HISTORY_TRUNCATED}</p> : null}
		</>
	);
}

function SettingsForm({ projectId, environment }: { projectId?: string; environment?: string }) {
	const m = getMessage();
	const { data, error, fireRequest, isFetched, isLoading, reset } = useFetchWrapper<SettingsPayload>();
	const { fireRequest: save, isLoading: saving } = useFetchWrapper<SettingsPayload>();
	const [grace, setGrace] = useState("");
	const [retention, setRetention] = useState("");

	const load = useCallback(() => {
		fireRequest({
			requestType: "GET",
			url: "/api/governance/inventory/lifecycle/settings",
			responseDataKey: "data",
			successCb: (payload?: SettingsPayload) => {
				if (!payload) return;
				setGrace(String(payload.settings.vanishGraceDays));
				setRetention(String(payload.settings.historyRetentionDays));
			},
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	useEffect(() => {
		reset();
		load();
		// reset is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [load, projectId, environment]);

	const payload = data as SettingsPayload | null;
	if (!isFetched && isLoading) return <p className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_LIFECYCLE_LOADING}</p>;
	if (error && !payload) return <p className="text-xs text-red-700 dark:text-red-300">{typeof error === "string" ? error : m.INVENTORY_LIFECYCLE_SETTINGS_LOAD_FAILED}</p>;
	if (!payload) return null;
	const canManage = !!payload.canManage;
	const graceN = Number(grace);
	const retentionN = Number(retention);
	const valid =
		Number.isInteger(graceN) &&
		graceN >= payload.bounds.vanishGraceDays.min &&
		graceN <= payload.bounds.vanishGraceDays.max &&
		Number.isInteger(retentionN) &&
		retentionN >= payload.bounds.historyRetentionDays.min &&
		retentionN <= payload.bounds.historyRetentionDays.max;
	const dirty = graceN !== payload.settings.vanishGraceDays || retentionN !== payload.settings.historyRetentionDays;

	const submit = () => {
		toast.loading(m.SAVING, { id: TOAST_ID });
		save({
			requestType: "PUT",
			url: "/api/governance/inventory/lifecycle/settings",
			responseDataKey: "data",
			body: JSON.stringify({ vanishGraceDays: graceN, historyRetentionDays: retentionN }),
			successCb: () => {
				toast.success(m.INVENTORY_LIFECYCLE_SETTINGS_SAVED, { id: TOAST_ID });
				load();
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID }),
		});
	};

	return (
		<div className="flex flex-col gap-3">
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_LIFECYCLE_SETTINGS_HINT}</p>
			<div className="flex flex-wrap items-end gap-3">
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="inventory-grace">{m.INVENTORY_LIFECYCLE_GRACE_LABEL}</Label>
					<Input
						id="inventory-grace"
						type="number"
						className="h-8 w-[120px] text-xs"
						min={payload.bounds.vanishGraceDays.min}
						max={payload.bounds.vanishGraceDays.max}
						value={grace}
						onChange={(e) => setGrace(e.target.value)}
						disabled={!canManage || saving}
					/>
				</div>
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="inventory-retention">{m.INVENTORY_LIFECYCLE_RETENTION_LABEL}</Label>
					<Input
						id="inventory-retention"
						type="number"
						className="h-8 w-[120px] text-xs"
						min={payload.bounds.historyRetentionDays.min}
						max={payload.bounds.historyRetentionDays.max}
						value={retention}
						onChange={(e) => setRetention(e.target.value)}
						disabled={!canManage || saving}
					/>
				</div>
				{canManage ? (
					<Button size="sm" onClick={submit} disabled={saving || !valid || !dirty}>
						{saving ? m.SAVING : m.INVENTORY_SAVE}
					</Button>
				) : (
					<p className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
						<Lock className="h-3.5 w-3.5" />
						{m.INVENTORY_LIFECYCLE_SETTINGS_READ_ONLY}
					</p>
				)}
			</div>
			{canManage && !valid ? (
				<p className="text-xs text-amber-700 dark:text-amber-400">
					{m.INVENTORY_LIFECYCLE_SETTINGS_BOUNDS(payload.bounds.vanishGraceDays.min, payload.bounds.vanishGraceDays.max, payload.bounds.historyRetentionDays.min, payload.bounds.historyRetentionDays.max)}
				</p>
			) : null}
		</div>
	);
}

export default function InventoryHistory() {
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const projectId = useRootStore(getCurrentProject)?.id;
	const environment = useRootStore(getCurrentProjectEnvironment);
	const { data, error, fireRequest, isFetched, isLoading, reset } = useFetchWrapper<{ entries: HistoryEntry[] }>();
	const [open, setOpen] = useState<string | null>(null);

	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: `/api/governance/inventory/history?limit=${PAGE}`, responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	useEffect(() => {
		if (pingStatus !== "success") return;
		setOpen(null);
		reset();
		load();
		// reset is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [load, pingStatus, projectId, environment]);

	const entries = (data as { entries: HistoryEntry[] } | null)?.entries;

	let body: React.ReactNode;
	if (pingStatus !== "success" || (!isFetched && isLoading)) body = <p className="text-sm text-stone-500 dark:text-stone-400">{m.INVENTORY_LIFECYCLE_LOADING}</p>;
	else if (error && !entries) body = (
		<div className="text-sm text-red-700 dark:text-red-300">
			<p>{typeof error === "string" ? error : m.INVENTORY_HISTORY_LOAD_FAILED}</p>
			<Button size="sm" variant="outline" className="mt-2" onClick={load}>
				{m.INVENTORY_RETRY}
			</Button>
		</div>
	);
	else if (!entries?.length) body = <p className="text-sm text-stone-500 dark:text-stone-400">{m.INVENTORY_HISTORY_EMPTY}</p>;
	else body = (
		<div className="overflow-x-auto">
			<table className="w-full text-left text-sm">
				<thead className="text-xs text-stone-500 dark:text-stone-400">
					<tr className="border-b border-stone-200 dark:border-stone-800">
						<th className="py-2 pr-3 font-medium">{m.INVENTORY_HISTORY_COL_DAY}</th>
						<th className="py-2 pr-3 text-right font-medium">{m.INVENTORY_HISTORY_COL_ASSETS}</th>
						<th className="py-2 pr-3 text-right font-medium">{m.INVENTORY_HISTORY_KIND_LABELS.added}</th>
						<th className="py-2 pr-3 text-right font-medium">{m.INVENTORY_HISTORY_KIND_LABELS.removed}</th>
						<th className="py-2 pr-3 text-right font-medium">{m.INVENTORY_HISTORY_KIND_LABELS.changed}</th>
						<th className="py-2 pr-3 text-right font-medium">{m.INVENTORY_HISTORY_KIND_LABELS.state}</th>
						<th className="py-2 pr-3 font-medium">
							<span className="sr-only">{m.INVENTORY_HISTORY_COL_ACTIONS}</span>
						</th>
					</tr>
				</thead>
				<tbody className="text-stone-800 dark:text-stone-200">
					{entries.map((e) => (
						<HistoryRow key={e.day} entry={e} open={open === e.day} onToggle={() => setOpen((d) => (d === e.day ? null : e.day))} />
					))}
				</tbody>
			</table>
		</div>
	);

	return (
		<div className="grid gap-4 lg:grid-cols-3">
			<div className="lg:col-span-2">
				<Panel title={m.INVENTORY_HISTORY_TITLE}>{body}</Panel>
			</div>
			<Panel title={m.INVENTORY_LIFECYCLE_SETTINGS_TITLE}>
				{pingStatus === "success" ? <SettingsForm projectId={projectId} environment={environment} /> : null}
			</Panel>
		</div>
	);
}

function HistoryRow({ entry, open, onToggle }: { entry: HistoryEntry; open: boolean; onToggle: () => void }) {
	const m = getMessage();
	const changes = entry.added + entry.removed + entry.changed + entry.stateChanges;
	return (
		<>
			<tr className="border-b border-stone-100 align-top last:border-0 dark:border-stone-800/60">
				<td className="whitespace-nowrap py-2 pr-3 tabular-nums">
					{formatDateTime(entry.day, { dateStyle: "medium" })}
					{entry.baseline ? <span className="ml-1 text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_HISTORY_BASELINE}</span> : null}
				</td>
				<td className="py-2 pr-3 text-right tabular-nums">{entry.assetCount.toLocaleString()}</td>
				<td className="py-2 pr-3 text-right tabular-nums">{entry.added.toLocaleString()}</td>
				<td className="py-2 pr-3 text-right tabular-nums">{entry.removed.toLocaleString()}</td>
				<td className="py-2 pr-3 text-right tabular-nums">{entry.changed.toLocaleString()}</td>
				<td className="py-2 pr-3 text-right tabular-nums">{entry.stateChanges.toLocaleString()}</td>
				<td className="whitespace-nowrap py-2 pr-3 text-right">
					<div className="flex justify-end gap-2">
						<Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={onToggle} disabled={!changes && !entry.baseline} aria-expanded={open}>
							{open ? m.INVENTORY_HISTORY_HIDE : m.INVENTORY_HISTORY_SHOW}
						</Button>
						<Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => downloadAsOf(entry.day)} title={m.INVENTORY_HISTORY_EXPORT_AS_OF(entry.day)}>
							<Download className="mr-1 h-3.5 w-3.5" />
							{m.INVENTORY_HISTORY_EXPORT}
						</Button>
					</div>
				</td>
			</tr>
			{open ? (
				<tr className="border-b border-stone-100 dark:border-stone-800/60">
					<td colSpan={7} className="bg-stone-50 px-3 py-2 dark:bg-stone-800/30">
						<DayChanges day={entry.day} />
					</td>
				</tr>
			) : null}
		</>
	);
}
