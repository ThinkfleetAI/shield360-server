"use client";

/**
 * Settings → Integrations → SIEM & security tools.
 *
 * Where Shield360's security events are sent: add a destination, choose the
 * kinds of events, send a test event, watch delivery health, pause, backfill
 * and remove. Credentials go in once and are never shown again. The server
 * enforces who may do what; the buttons only follow its answer.
 */

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Copy, History, Pause, Pencil, Play, Plus, RadioTower, RefreshCw, Send, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import getMessage from "@/constants/messages";
import { siemTypeLabel } from "@/lib/platform/siem/fields";
import type { SiemDestinationView, SiemHealth } from "@/lib/platform/siem/types";
import { getCurrentOrganisation } from "@/selectors/organisation";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";
import DestinationForm from "./destination-form";
import { categoryLabel, lagLabel, siemApi, statusLabel, trustPolicy } from "./shared";

type ListResponse = {
	destinations: SiemDestinationView[];
	canManage: boolean;
	hasProject: boolean;
	s3SourceRoleArn: string | null;
	privateNetworkAllowed: boolean;
};

const STATUS_TONE: Record<SiemHealth["status"], string> = {
	healthy: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	pending: "bg-stone-100 text-stone-600 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
	paused: "bg-stone-100 text-stone-600 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
	lagging: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
	failing: "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
};

function StatusBadge({ status }: { status: SiemHealth["status"] }) {
	return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${STATUS_TONE[status]}`}>{statusLabel(status)}</span>;
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className="min-w-0">
			<dt className="text-xs text-stone-500 dark:text-stone-400">{label}</dt>
			<dd className="truncate text-sm text-stone-800 dark:text-stone-200">{children}</dd>
		</div>
	);
}

function copy(text: string) {
	navigator.clipboard?.writeText(text).then(
		() => toast.success(getMessage().SIEM_COPIED),
		() => undefined
	);
}

function S3Setup({ destination, sourceRoleArn }: { destination: SiemDestinationView; sourceRoleArn: string | null }) {
	const m = getMessage();
	const externalId = String(destination.settings.externalId || "");
	const policy = sourceRoleArn ? trustPolicy(sourceRoleArn, externalId) : "";
	return (
		<div className="space-y-2 rounded-md border border-stone-200 bg-stone-50 p-3 text-sm dark:border-stone-800 dark:bg-stone-900/60">
			<p className="font-medium text-stone-800 dark:text-stone-200">{m.SIEM_S3_SETUP_TITLE}</p>
			<p className="text-xs text-stone-600 dark:text-stone-400">{m.SIEM_S3_SETUP_BODY}</p>
			<div className="flex items-center gap-2">
				<span className="text-xs text-stone-500 dark:text-stone-400">{m.SIEM_S3_EXTERNAL_ID}</span>
				<code className="break-all rounded-sm bg-white px-1.5 py-0.5 text-xs text-stone-800 dark:bg-stone-950 dark:text-stone-200">{externalId}</code>
				<Button size="sm" variant="ghost" onClick={() => copy(externalId)} aria-label={m.SIEM_COPY}>
					<Copy className="h-3.5 w-3.5" />
				</Button>
			</div>
			{sourceRoleArn ? (
				<div className="space-y-1">
					<div className="flex items-center justify-between">
						<span className="text-xs text-stone-500 dark:text-stone-400">{m.SIEM_S3_TRUST_POLICY}</span>
						<Button size="sm" variant="ghost" onClick={() => copy(policy)}>
							<Copy className="mr-1 h-3.5 w-3.5" />
							{m.SIEM_COPY}
						</Button>
					</div>
					<pre className="overflow-x-auto rounded-sm bg-white p-2 text-xs text-stone-800 dark:bg-stone-950 dark:text-stone-200">{policy}</pre>
				</div>
			) : (
				<p className="text-xs text-amber-700 dark:text-amber-400">{m.SIEM_S3_SOURCE_ROLE_MISSING}</p>
			)}
		</div>
	);
}

function BackfillDialog({ destination, onClose, onDone }: { destination: SiemDestinationView | null; onClose: () => void; onDone: (d: SiemDestinationView) => void }) {
	const m = getMessage();
	const [from, setFrom] = useState("");
	const [saving, setSaving] = useState(false);
	useEffect(() => setFrom(""), [destination]);
	const submit = async () => {
		if (!destination || !from) return;
		setSaving(true);
		try {
			const updated = await siemApi<SiemDestinationView>(`/api/integrations/siem/${destination.id}/backfill`, {
				method: "POST",
				body: JSON.stringify({ from: new Date(`${from}T00:00:00`).toISOString() }),
			});
			toast.success(m.SIEM_BACKFILL_STARTED);
			onDone(updated);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : m.SIEM_ACTION_FAILED);
		} finally {
			setSaving(false);
		}
	};
	return (
		<Dialog open={!!destination} onOpenChange={(o) => !o && onClose()}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{m.SIEM_BACKFILL_TITLE}</DialogTitle>
					<DialogDescription>{m.SIEM_BACKFILL_BODY}</DialogDescription>
				</DialogHeader>
				<label className="block space-y-1 text-sm">
					<span className="font-medium text-stone-800 dark:text-stone-200">{m.SIEM_BACKFILL_FROM}</span>
					<Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
				</label>
				<DialogFooter>
					<Button variant="outline" onClick={onClose} disabled={saving}>
						{m.SIEM_CANCEL}
					</Button>
					<Button onClick={submit} disabled={saving || !from}>
						{m.SIEM_BACKFILL_SUBMIT}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function DestinationRow({
	destination,
	canManage,
	sourceRoleArn,
	onChanged,
	onEdit,
	onBackfill,
	onDelete,
}: {
	destination: SiemDestinationView;
	canManage: boolean;
	sourceRoleArn: string | null;
	onChanged: (d: SiemDestinationView) => void;
	onEdit: () => void;
	onBackfill: () => void;
	onDelete: () => void;
}) {
	const m = getMessage();
	const [busy, setBusy] = useState<"test" | "pause" | null>(null);
	const [showSetup, setShowSetup] = useState(false);
	const h = destination.health;

	const test = async () => {
		setBusy("test");
		try {
			await siemApi(`/api/integrations/siem/${destination.id}/test`, { method: "POST", body: "{}" });
			toast.success(m.SIEM_TEST_SENT);
		} catch (e) {
			toast.error(m.SIEM_TEST_FAILED(e instanceof Error ? e.message : m.SIEM_ACTION_FAILED));
		} finally {
			setBusy(null);
		}
	};

	const togglePause = async () => {
		setBusy("pause");
		try {
			const updated = await siemApi<SiemDestinationView>(`/api/integrations/siem/${destination.id}`, {
				method: "PATCH",
				body: JSON.stringify({ paused: !destination.paused }),
			});
			toast.success(updated.paused ? m.SIEM_PAUSED_TOAST : m.SIEM_RESUMED_TOAST);
			onChanged(updated);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : m.SIEM_ACTION_FAILED);
		} finally {
			setBusy(null);
		}
	};

	return (
		<li className="space-y-3 p-4">
			<div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
				<div className="min-w-0">
					<div className="flex flex-wrap items-center gap-2">
						<span className="truncate text-sm font-semibold text-stone-900 dark:text-stone-100">{destination.name}</span>
						<StatusBadge status={h.status} />
						<span className="rounded-full border border-stone-300 px-2 py-0.5 text-xs text-stone-600 dark:border-stone-700 dark:text-stone-300">
							{destination.scope === "project" ? m.SIEM_SCOPE_PROJECT : m.SIEM_SCOPE_ORGANISATION}
						</span>
					</div>
					<p className="text-xs text-stone-500 dark:text-stone-400">{siemTypeLabel(destination.type)}</p>
				</div>
				{canManage ? (
					<div className="flex flex-wrap gap-1">
						<Button size="sm" variant="outline" onClick={test} disabled={busy !== null}>
							<Send className="mr-1 h-3.5 w-3.5" />
							{m.SIEM_ACTION_TEST}
						</Button>
						<Button size="sm" variant="outline" onClick={togglePause} disabled={busy !== null}>
							{destination.paused ? <Play className="mr-1 h-3.5 w-3.5" /> : <Pause className="mr-1 h-3.5 w-3.5" />}
							{destination.paused ? m.SIEM_ACTION_RESUME : m.SIEM_ACTION_PAUSE}
						</Button>
						<Button size="sm" variant="outline" onClick={onBackfill}>
							<History className="mr-1 h-3.5 w-3.5" />
							{m.SIEM_ACTION_BACKFILL}
						</Button>
						{destination.type === "s3" ? (
							<Button size="sm" variant="outline" onClick={() => setShowSetup((v) => !v)}>
								{m.SIEM_ACTION_SETUP}
							</Button>
						) : null}
						<Button size="sm" variant="outline" onClick={onEdit} aria-label={m.SIEM_ACTION_EDIT}>
							<Pencil className="h-3.5 w-3.5" />
						</Button>
						<Button size="sm" variant="outline" onClick={onDelete} aria-label={m.SIEM_ACTION_DELETE}>
							<Trash2 className="h-3.5 w-3.5 text-red-600 dark:text-red-400" />
						</Button>
					</div>
				) : null}
			</div>

			<dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
				<Fact label={m.SIEM_HEALTH_LAST_SUCCESS}>{h.lastSuccessAt ? formatDateTime(h.lastSuccessAt) : m.SIEM_NEVER}</Fact>
				<Fact label={m.SIEM_HEALTH_LAG}>{lagLabel(h.lagSeconds)}</Fact>
				<Fact label={m.SIEM_HEALTH_SENT_24H}>{h.eventsSent24h.toLocaleString()}</Fact>
				<Fact label={m.SIEM_HEALTH_CATEGORIES}>{destination.categories.map((c) => categoryLabel(c)).join(", ")}</Fact>
			</dl>

			{h.lastError && h.status === "failing" ? (
				<div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 p-2 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
					<AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
					<div className="min-w-0">
						<p className="wrap-break-word">
							<span className="font-medium">{m.SIEM_HEALTH_LAST_ERROR}: </span>
							{h.lastError}
						</p>
						{h.nextAttemptAt ? <p className="text-red-700/80 dark:text-red-300/80">{m.SIEM_HEALTH_NEXT_ATTEMPT(formatDateTime(h.nextAttemptAt))}</p> : null}
					</div>
				</div>
			) : null}

			{showSetup && destination.type === "s3" ? <S3Setup destination={destination} sourceRoleArn={sourceRoleArn} /> : null}
		</li>
	);
}

export default function SiemDestinations() {
	const m = getMessage();
	const organisationId = useRootStore(getCurrentOrganisation)?.id;
	const projectId = useRootStore(getCurrentProject)?.id;
	const [data, setData] = useState<ListResponse | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [formOpen, setFormOpen] = useState(false);
	const [editing, setEditing] = useState<SiemDestinationView | null>(null);
	const [backfilling, setBackfilling] = useState<SiemDestinationView | null>(null);
	const [deleting, setDeleting] = useState<SiemDestinationView | null>(null);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			setData(await siemApi<ListResponse>("/api/integrations/siem"));
		} catch (e) {
			setError(e instanceof Error ? e.message : m.SIEM_LOAD_FAILED);
		} finally {
			setLoading(false);
		}
	}, [m.SIEM_LOAD_FAILED]);

	// Reloaded when the organisation or project changes: the list is scoped to both.
	useEffect(() => {
		load();
	}, [load, organisationId, projectId]);

	const replace = (d: SiemDestinationView) =>
		setData((cur) => (cur ? { ...cur, destinations: cur.destinations.some((x) => x.id === d.id) ? cur.destinations.map((x) => (x.id === d.id ? d : x)) : [...cur.destinations, d] } : cur));

	const remove = async () => {
		if (!deleting) return;
		try {
			await siemApi(`/api/integrations/siem/${deleting.id}`, { method: "DELETE" });
			setData((cur) => (cur ? { ...cur, destinations: cur.destinations.filter((x) => x.id !== deleting.id) } : cur));
			toast.success(m.SIEM_DELETED_TOAST);
		} catch (e) {
			toast.error(e instanceof Error ? e.message : m.SIEM_ACTION_FAILED);
		} finally {
			setDeleting(null);
		}
	};

	const canManage = !!data?.canManage;

	return (
		<div className="flex flex-col gap-4 text-stone-900 dark:text-stone-300">
			<div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
				<div className="space-y-1 text-xs text-stone-600 dark:text-stone-400">
					<Link href="https://docs.shield360.ai/latest/shield360/integrations/siem" target="_blank" className="text-sky-700 hover:underline dark:text-sky-400">
						{m.SIEM_DOCS_LINK}
					</Link>
					{data && !canManage ? <p>{m.SIEM_READ_ONLY}</p> : null}
					{data?.privateNetworkAllowed ? <p>{m.SIEM_PRIVATE_NETWORK_NOTE}</p> : null}
				</div>
				<div className="flex gap-2">
					<Button size="sm" variant="outline" onClick={load} disabled={loading} aria-label={m.SIEM_RETRY}>
						<RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
					</Button>
					<Button
						size="sm"
						onClick={() => {
							setEditing(null);
							setFormOpen(true);
						}}
						disabled={!canManage}
						title={data && !canManage ? m.SIEM_READ_ONLY : undefined}
					>
						<Plus className="mr-1 h-3.5 w-3.5" />
						{m.SIEM_ADD}
					</Button>
				</div>
			</div>

			{loading && !data ? (
				<div className="space-y-3 rounded-md border border-stone-200 p-4 dark:border-stone-800" aria-label={m.SIEM_LOADING}>
					{[0, 1].map((i) => (
						<div key={i} className="space-y-2">
							<Skeleton className="h-4 w-48" />
							<Skeleton className="h-3 w-full" />
						</div>
					))}
				</div>
			) : error ? (
				<div className="flex flex-col items-start gap-2 rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
					<p>
						{m.SIEM_LOAD_FAILED} {error !== m.SIEM_LOAD_FAILED ? error : null}
					</p>
					<Button size="sm" variant="outline" onClick={load}>
						{m.SIEM_RETRY}
					</Button>
				</div>
			) : !data?.destinations.length ? (
				<div className="flex flex-col items-center gap-2 rounded-md border border-dashed border-stone-300 p-8 text-center dark:border-stone-700">
					<RadioTower className="h-6 w-6 text-stone-400" />
					<p className="text-sm font-medium text-stone-800 dark:text-stone-200">{m.SIEM_EMPTY_TITLE}</p>
					<p className="max-w-lg text-xs text-stone-500 dark:text-stone-400">{m.SIEM_EMPTY_BODY}</p>
					{canManage ? (
						<Button size="sm" onClick={() => setFormOpen(true)}>
							<Plus className="mr-1 h-3.5 w-3.5" />
							{m.SIEM_ADD}
						</Button>
					) : null}
				</div>
			) : (
				<ul className="divide-y divide-stone-200 rounded-md border border-stone-200 dark:divide-stone-800 dark:border-stone-800">
					{data.destinations.map((d) => (
						<DestinationRow
							key={d.id}
							destination={d}
							canManage={canManage}
							sourceRoleArn={data.s3SourceRoleArn}
							onChanged={replace}
							onEdit={() => {
								setEditing(d);
								setFormOpen(true);
							}}
							onBackfill={() => setBackfilling(d)}
							onDelete={() => setDeleting(d)}
						/>
					))}
				</ul>
			)}

			<DestinationForm
				open={formOpen}
				destination={editing}
				hasProject={!!data?.hasProject}
				onClose={() => setFormOpen(false)}
				onSaved={(d) => {
					replace(d);
					setFormOpen(false);
				}}
			/>
			<BackfillDialog
				destination={backfilling}
				onClose={() => setBackfilling(null)}
				onDone={(d) => {
					replace(d);
					setBackfilling(null);
				}}
			/>
			<AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{deleting ? m.SIEM_DELETE_TITLE(deleting.name) : ""}</AlertDialogTitle>
						<AlertDialogDescription>{m.SIEM_DELETE_BODY}</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>{m.SIEM_CANCEL}</AlertDialogCancel>
						<AlertDialogAction onClick={remove}>{m.SIEM_ACTION_DELETE}</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	);
}
