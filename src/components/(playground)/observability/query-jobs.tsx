"use client";

// SHIELD: background telemetry queries — the drawer and the hook behind it.
//
// A search too large for the page to wait for runs on the server instead
// (lib/platform/telemetry/query-jobs). This lists the person's jobs with a
// progress bar from ClickHouse's rows read, lets them cancel one and download
// a finished result, and says so with a toast when one they started finishes,
// wherever on the Telemetry page they are.

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Download, ListChecks, Loader2 } from "lucide-react";
import getMessage from "@/constants/messages";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { deleteData, getRequestHeaders, postData } from "@/utils/api";

export const QUERY_JOBS_URL = "/api/telemetry/query-jobs";
const POLL_MS = 3_000;

export type QueryJob = {
	id: string;
	signal: string;
	status: string;
	cancelRequested: boolean;
	rowsRead: number;
	totalRows: number;
	progress: number;
	resultRows: number;
	truncated: boolean;
	sizeBytes: number | null;
	error: string | null;
	window: { start: string | null; end: string | null };
	createdAt: string;
	completedAt: string | null;
	expiresAt: string | null;
};

const isActive = (job: QueryJob) => job.status === "queued" || job.status === "running";

/** The person's background queries, kept fresh while any is running or the drawer is open. */
export function useQueryJobs(open: boolean, enabled = true) {
	const m = getMessage();
	const [jobs, setJobs] = useState<QueryJob[]>([]);
	const [loaded, setLoaded] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const known = useRef(new Map<string, string>());

	const load = useCallback(async () => {
		try {
			const res = await fetch(QUERY_JOBS_URL, { headers: getRequestHeaders() });
			const body = await res.json().catch(() => null);
			if (!res.ok || !body || !Array.isArray(body.data)) throw new Error(body?.err || m.QUERY_JOB_LOAD_FAILED);
			const next = body.data as QueryJob[];
			// A job seen running that has now finished is announced once.
			for (const job of next) {
				const before = known.current.get(job.id);
				if (before && (before === "queued" || before === "running")) {
					if (job.status === "ready") toast.success(m.QUERY_JOB_READY_TOAST(job.signal), { id: `query-job-${job.id}` });
					if (job.status === "failed") toast.error(m.QUERY_JOB_FAILED_TOAST, { id: `query-job-${job.id}` });
				}
				known.current.set(job.id, job.status);
			}
			setJobs(next);
			setError(null);
		} catch {
			setError(m.QUERY_JOB_LOAD_FAILED);
		} finally {
			setLoaded(true);
		}
	}, [m]);

	const anyActive = jobs.some(isActive);
	useEffect(() => {
		if (enabled) void load();
	}, [enabled, load]);
	useEffect(() => {
		if (!enabled || (!open && !anyActive)) return;
		const timer = setInterval(() => void load(), POLL_MS);
		return () => clearInterval(timer);
	}, [enabled, open, anyActive, load]);

	const start = useCallback(
		async (body: Record<string, unknown>) => {
			try {
				const response = (await postData({ url: QUERY_JOBS_URL, data: body })) as { data?: QueryJob };
				if (response?.data) known.current.set(response.data.id, response.data.status);
				toast.success(m.QUERY_JOB_STARTED);
				await load();
				return true;
			} catch (err) {
				toast.error(err instanceof Error && err.message ? err.message : m.QUERY_JOB_START_FAILED);
				return false;
			}
		},
		[load, m]
	);

	const cancel = useCallback(
		async (id: string) => {
			try {
				await deleteData({ url: `${QUERY_JOBS_URL}/${encodeURIComponent(id)}` });
			} catch (err) {
				toast.error(err instanceof Error && err.message ? err.message : m.QUERY_JOB_LOAD_FAILED);
			}
			await load();
		},
		[load, m]
	);

	return { jobs, loaded, error, reload: load, start, cancel, activeCount: jobs.filter(isActive).length };
}

function formatWindow(job: QueryJob): string {
	const fmt = (value: string | null) => (value ? new Date(value).toLocaleString() : "");
	return `${fmt(job.window.start)} – ${fmt(job.window.end)}`;
}

function JobRow({ job, onCancel }: { job: QueryJob; onCancel: (id: string) => void }) {
	const m = getMessage();
	const active = isActive(job);
	return (
		<li className="grid gap-2 rounded-md border border-stone-200 p-3 text-sm dark:border-stone-800">
			<div className="flex items-center justify-between gap-2">
				<span className="font-medium text-stone-900 dark:text-stone-100">{m.QUERY_JOB_SIGNAL(job.signal)}</span>
				<span className="text-xs text-stone-500 dark:text-stone-400">{m.QUERY_JOB_STATUS[job.status] || job.status}</span>
			</div>
			<span className="text-xs text-stone-500 dark:text-stone-400">{formatWindow(job)}</span>
			{active && (
				<>
					<div
						role="progressbar"
						aria-valuemin={0}
						aria-valuemax={100}
						aria-valuenow={job.progress}
						aria-label={m.QUERY_JOB_PROGRESS(job.rowsRead, job.totalRows)}
						className="h-2 w-full overflow-hidden rounded-full bg-stone-200 dark:bg-stone-800"
					>
						<div className="h-full rounded-full bg-primary transition-all" style={{ width: `${Math.max(job.progress, 2)}%` }} />
					</div>
					<span className="text-xs text-stone-500 dark:text-stone-400">{m.QUERY_JOB_PROGRESS(job.rowsRead, job.totalRows)}</span>
				</>
			)}
			{job.status === "ready" && (
				<span className="text-xs text-stone-600 dark:text-stone-300">{m.QUERY_JOB_RESULT(job.resultRows, job.truncated)}</span>
			)}
			{job.status === "failed" && (
				<span className="text-xs text-red-700 dark:text-red-300">{m.QUERY_JOB_ERRORS[job.error || "failed"] || m.QUERY_JOB_ERRORS.failed}</span>
			)}
			<div className="flex justify-end gap-2">
				{active && (
					<Button variant="outline" size="sm" className="h-7" disabled={job.cancelRequested} onClick={() => onCancel(job.id)}>
						{job.cancelRequested ? m.QUERY_JOB_CANCELLING : m.QUERY_JOB_CANCEL}
					</Button>
				)}
				{job.status === "ready" && (
					<Button asChild variant="outline" size="sm" className="h-7 gap-1">
						<a href={`${QUERY_JOBS_URL}/${encodeURIComponent(job.id)}/download`} download>
							<Download className="h-3.5 w-3.5" aria-hidden />
							{m.QUERY_JOB_DOWNLOAD}
						</a>
					</Button>
				)}
			</div>
		</li>
	);
}

/** The toolbar button and the drawer it opens. */
export function QueryJobsDrawer({
	open,
	onOpenChange,
	state,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	state: ReturnType<typeof useQueryJobs>;
}) {
	const m = getMessage();
	return (
		<>
			<Button variant="outline" size="sm" className="h-8 gap-1.5" onClick={() => onOpenChange(true)}>
				{state.activeCount ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <ListChecks className="h-3.5 w-3.5" aria-hidden />}
				{m.QUERY_JOB_DRAWER_OPEN(state.activeCount)}
			</Button>
			<Sheet open={open} onOpenChange={onOpenChange}>
				<SheetContent className="flex w-full flex-col gap-4 sm:max-w-md">
					<SheetHeader>
						<SheetTitle>{m.QUERY_JOB_DRAWER_TITLE}</SheetTitle>
						<SheetDescription>{m.QUERY_JOB_DRAWER_DESCRIPTION}</SheetDescription>
					</SheetHeader>
					{!state.loaded ? (
						<p className="text-sm text-stone-500" aria-busy="true">
							{m.QUERY_JOB_LOADING}
						</p>
					) : state.error && !state.jobs.length ? (
						<div role="alert" className="flex items-center justify-between gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-200">
							<span>{state.error}</span>
							<Button variant="outline" size="sm" className="h-7" onClick={() => void state.reload()}>
								{m.TELEMETRY_LIST_RETRY}
							</Button>
						</div>
					) : state.jobs.length === 0 ? (
						<p className="rounded-md border border-dashed border-stone-300 p-6 text-center text-sm text-stone-500 dark:border-stone-700 dark:text-stone-400">
							{m.QUERY_JOB_EMPTY}
						</p>
					) : (
						<ul className="grid gap-2 overflow-y-auto">
							{state.jobs.map((job) => (
								<JobRow key={job.id} job={job} onCancel={(id) => void state.cancel(id)} />
							))}
						</ul>
					)}
				</SheetContent>
			</Sheet>
		</>
	);
}

/** The offer shown where a search could not finish in time. */
export function RunInBackgroundOffer({ onRun, compact = false }: { onRun: () => void; compact?: boolean }) {
	const m = getMessage();
	const [busy, setBusy] = useState(false);
	return (
		<div className={compact ? "flex items-center gap-2" : "flex flex-col items-center gap-2"}>
			{!compact && <span className="text-xs">{m.QUERY_JOB_OFFER}</span>}
			<Button
				variant="outline"
				size="sm"
				className="h-7"
				disabled={busy}
				onClick={async () => {
					setBusy(true);
					try {
						await Promise.resolve(onRun());
					} finally {
						setBusy(false);
					}
				}}
			>
				{m.QUERY_JOB_RUN_IN_BACKGROUND}
			</Button>
		</div>
	);
}

