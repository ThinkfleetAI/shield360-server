"use client";

/**
 * SHIELD: Telemetry → SLOs: each app's promises — availability, latency or
 * uptime over a rolling window — with the error budget left and how fast it
 * is burning. Tiles filter the list; a row opens the SLO.
 */

import { useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { FileUp, Plus, Target } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Tile } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import { Empty, Failed, Forbidden, Loading, ReadOnlyNote, useAlertsData } from "@/components/(playground)/alerts/parts";
import { SLO_STATUSES, type SloListView, type SloStatus, type SloView } from "@/lib/slo/shared";
import { getRequestHeaders } from "@/utils/api";
import SloFormDialog from "./slo-form";
import { StatusBadge, budgetTone, burnText, percentText } from "./parts";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

const TONE = "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";
const TILE_TONE: Record<SloStatus, string> = {
	healthy: "text-emerald-600 dark:text-emerald-400",
	at_risk: "text-amber-600 dark:text-amber-400",
	breached: "text-red-600 dark:text-red-400",
	no_data: "text-stone-500 dark:text-stone-400",
};

export const statusOf = (s: SloView): SloStatus => s.snapshot?.status ?? "no_data";
const isStatus = (v: string | null): v is SloStatus => !!v && (SLO_STATUSES as readonly string[]).includes(v);

function ImportDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (slo: SloView) => void }) {
	const m = getMessage();
	const [text, setText] = useState("");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const save = async () => {
		setSaving(true);
		setError(null);
		try {
			const response = await fetch("/api/telemetry/slos/openslo", { method: "POST", cache: "no-store", headers: getRequestHeaders({ "Content-Type": "application/yaml" }), body: text });
			const body = (await response.json().catch(() => ({}))) as { data?: SloView; err?: string };
			if (!response.ok || !body.data) throw new Error(body.err || m.ALERTS_LOAD_FAILED);
			toast.success(m.SLO_SAVED);
			onSaved(body.data);
		} catch (err) {
			setError(err instanceof Error ? err.message : m.ALERTS_LOAD_FAILED);
		} finally {
			setSaving(false);
		}
	};
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>{m.SLO_IMPORT}</DialogTitle>
					<DialogDescription>{m.SLO_IMPORT_DESCRIPTION}</DialogDescription>
				</DialogHeader>
				<Textarea value={text} rows={14} className="font-mono text-xs" aria-label={m.SLO_IMPORT} placeholder={m.SLO_IMPORT_PLACEHOLDER} onChange={(e) => setText(e.target.value)} />
				{error ? (
					<p role="alert" className="text-sm text-red-700 dark:text-red-400">
						{error}
					</p>
				) : null}
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						{m.ALERTS_CANCEL}
					</Button>
					<Button onClick={save} disabled={saving || !text.trim()}>
						{m.SLO_IMPORT_SAVE}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** The SLO table; rows open the SLO. */
export function SloTable({ items, onOpen, compact = false }: { items: SloView[]; onOpen?: (id: string) => void; compact?: boolean }) {
	const m = getMessage();
	return (
		<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
			<table className="w-full text-left text-sm">
				<thead className="border-b border-stone-200 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
					<tr>
						<th className="px-3 py-2 font-medium">{m.SLO_COL_NAME}</th>
						<th className="px-3 py-2 font-medium">{m.SLO_COL_STATUS}</th>
						<th className="px-3 py-2 font-medium">{m.SLO_COL_SLI}</th>
						<th className="px-3 py-2 font-medium">{m.SLO_COL_BUDGET}</th>
						<th className="px-3 py-2 font-medium">{m.SLO_COL_BURN}</th>
						{compact ? null : <th className="px-3 py-2 font-medium">{m.SLO_COL_WINDOW}</th>}
					</tr>
				</thead>
				<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
					{items.map((s) => (
						<tr
							key={s.id}
							// SHIELD: workspace isolation — without onOpen (another workspace's page) a row is not a link.
							tabIndex={onOpen ? 0 : undefined}
							onClick={onOpen ? () => onOpen(s.id) : undefined}
							onKeyDown={onOpen ? (e) => (e.key === "Enter" || e.key === " ") && onOpen(s.id) : undefined}
							className={onOpen ? "cursor-pointer hover:bg-stone-50 focus:bg-stone-50 focus:outline-hidden dark:hover:bg-stone-800/60 dark:focus:bg-stone-800/60" : undefined}
						>
							<td className="px-3 py-2">
								<p className="truncate font-medium text-stone-900 dark:text-stone-100">{s.name}</p>
								<p className="truncate text-xs text-stone-500 dark:text-stone-400">
									{compact ? m.SLO_INDICATOR_LABELS[s.indicator] : `${s.service} · ${m.SLO_INDICATOR_LABELS[s.indicator]}`}
								</p>
							</td>
							<td className="px-3 py-2">
								<StatusBadge status={statusOf(s)} />
								{s.lastError ? <span className="mt-1 block max-w-[16rem] truncate text-xs text-red-600 dark:text-red-400">{s.lastError}</span> : null}
							</td>
							<td className="whitespace-nowrap px-3 py-2 text-stone-700 dark:text-stone-300">
								{percentText(s.snapshot?.sli)} <span className="text-xs text-stone-500 dark:text-stone-400">{m.SLO_OF_TARGET(s.target)}</span>
							</td>
							<td className={`whitespace-nowrap px-3 py-2 font-medium ${budgetTone(s.snapshot?.budgetRemaining)}`}>{percentText(s.snapshot?.budgetRemaining, 1)}</td>
							<td className="whitespace-nowrap px-3 py-2 text-stone-700 dark:text-stone-300">{burnText(s.snapshot?.burnRate)}</td>
							{compact ? null : <td className="whitespace-nowrap px-3 py-2 text-stone-500 dark:text-stone-400">{m.SLO_WINDOW_LABEL(s.windowDays)}</td>}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

export default function SlosPage() {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const m = getMessage();
	const router = useRouter();
	const params = useSearchParams();
	const [load, reload] = useAlertsData<SloListView>("/api/telemetry/slos");
	const initialStatus = params?.get("status") ?? null;
	const [status, setStatus] = useState<SloStatus | null>(isStatus(initialStatus) ? initialStatus : null);
	const [dialog, setDialog] = useState<"new" | "import" | null>(null);
	const canManage = load.state === "ready" && load.data.canManage;
	const items = load.state === "ready" ? load.data.items : [];
	const counts = useMemo(() => {
		const out: Record<SloStatus, number> = { healthy: 0, at_risk: 0, breached: 0, no_data: 0 };
		for (const s of items) out[statusOf(s)] += 1;
		return out;
	}, [items]);
	const shown = status ? items.filter((s) => statusOf(s) === status) : items;
	const open = (id: string) => {
		const href = inWorkspace(`/telemetry/slos/${encodeURIComponent(id)}`);
		if (href) router.push(href);
	};
	const saved = (slo: SloView) => {
		setDialog(null);
		open(slo.id);
	};

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_TELEMETRY}
				title={m.SLO_TITLE}
				description={m.SLO_DESCRIPTION}
				icon={<Target className="h-4 w-4" />}
				tone={TONE}
				actions={
					canManage ? (
						<div className="flex flex-wrap gap-2">
							<Button size="sm" variant="outline" onClick={() => setDialog("import")}>
								<FileUp className="mr-1 h-4 w-4" aria-hidden />
								{m.SLO_IMPORT}
							</Button>
							<Button size="sm" onClick={() => setDialog("new")}>
								<Plus className="mr-1 h-4 w-4" aria-hidden />
								{m.SLO_NEW}
							</Button>
						</div>
					) : null
				}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{load.state === "loading" ? <Loading /> : null}
				{load.state === "forbidden" ? <Forbidden message={load.message} /> : null}
				{load.state === "error" ? <Failed message={load.message} onRetry={reload} /> : null}
				{load.state === "ready" ? (
					<>
						{!canManage ? <ReadOnlyNote /> : null}
						<div className="grid grid-cols-2 gap-3 md:grid-cols-4">
							{SLO_STATUSES.map((s) => (
								<Tile key={s} label={m.SLO_STATUS_LABELS[s]} value={counts[s]} tone={TILE_TONE[s]} pressed={status === s} onClick={() => setStatus(status === s ? null : s)} />
							))}
						</div>
						{!items.length ? (
							<Empty
								action={
									canManage ? (
										<Button size="sm" onClick={() => setDialog("new")}>
											{m.SLO_NEW}
										</Button>
									) : undefined
								}
							>
								{m.SLO_EMPTY}
							</Empty>
						) : !shown.length ? (
							<Empty action={<Button size="sm" variant="outline" onClick={() => setStatus(null)}>{m.SLO_SHOW_ALL}</Button>}>{m.SLO_EMPTY_FILTERED}</Empty>
						) : (
							<SloTable items={shown} onOpen={open} />
						)}
					</>
				) : null}
			</section>
			{dialog === "new" ? <SloFormDialog initial={null} onClose={() => setDialog(null)} onSaved={saved} /> : null}
			{dialog === "import" ? <ImportDialog onClose={() => setDialog(null)} onSaved={saved} /> : null}
		</div>
	);
}
