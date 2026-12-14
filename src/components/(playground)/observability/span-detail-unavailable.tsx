"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";

// What the span detail shows instead of a blank panel: why the span is not
// there, a way to ask again, and for a coding-agent session whose span has not
// arrived yet (it is still running, or reports through hooks), the session's
// summary so far from the same digest the Sessions list and header use.

type SessionDigest = {
	total_tokens?: number;
	cost_usd?: number;
	duration_ms?: number;
	model?: string;
	repo_url?: string;
	branch?: string;
	working_dir?: string;
	working_dir_label?: string;
	lines_added?: number;
	lines_removed?: number;
	commit_count?: number;
};

export interface SpanDetailUnavailableProps {
	/** The API's message, when it gave one. */
	error?: string | null;
	/** The span is simply not there (as opposed to the read failing). */
	notFound?: boolean;
	/** The coding-agent session the span was opened for, when known. */
	sessionId?: string | null;
	onRetry: () => void;
	retrying?: boolean;
}

function formatDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return "";
	const seconds = Math.round(ms / 1000);
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
	return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function repoName(url: string): string {
	return url.replace(/\.git$/, "").split("/").slice(-2).join("/");
}

function useSessionDigest(sessionId?: string | null) {
	const [digest, setDigest] = useState<SessionDigest | null>(null);
	useEffect(() => {
		setDigest(null);
		if (!sessionId) return;
		let cancelled = false;
		(async () => {
			try {
				const res = await fetch(
					`/api/coding-agents/sessions/${encodeURIComponent(sessionId)}/digest`
				);
				if (!res.ok) return;
				const body = (await res.json()) as { data?: SessionDigest };
				if (!cancelled && body?.data) setDigest(body.data);
			} catch {
				// The summary is best-effort; the message and Try again still stand.
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [sessionId]);
	return digest;
}

function Fact({ label, value }: { label: string; value?: string }) {
	if (!value) return null;
	return (
		<div className="rounded-md border border-stone-200 px-2.5 py-1.5 dark:border-stone-800">
			<div className="text-[10px] uppercase tracking-wide text-stone-500 dark:text-stone-400">{label}</div>
			<div className="truncate text-sm text-stone-900 dark:text-stone-100" title={value}>
				{value}
			</div>
		</div>
	);
}

export default function SpanDetailUnavailable({
	error,
	notFound,
	sessionId,
	onRetry,
	retrying,
}: SpanDetailUnavailableProps) {
	const m = getMessage();
	const digest = useSessionDigest(notFound ? sessionId : null);
	const title = notFound ? m.SPAN_DETAIL_NOT_FOUND_TITLE : m.SPAN_DETAIL_LOAD_FAILED_TITLE;
	const body = notFound
		? sessionId
			? m.SPAN_DETAIL_SESSION_RUNNING
			: m.SPAN_DETAIL_NOT_FOUND_BODY
		: error || m.SPAN_DETAIL_LOAD_FAILED_BODY;

	const tokens = Number(digest?.total_tokens || 0);
	const cost = Number(digest?.cost_usd || 0);
	const added = Number(digest?.lines_added || 0);
	const removed = Number(digest?.lines_removed || 0);
	const commits = Number(digest?.commit_count || 0);

	return (
		<div className="flex flex-col gap-3 p-1" data-testid="span-detail-unavailable">
			<div
				role="alert"
				className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-sm text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
			>
				<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<p className="font-medium">{title}</p>
					<p className="text-xs">{body}</p>
				</div>
				<Button
					variant="outline"
					size="sm"
					className="h-7 shrink-0 gap-1.5"
					onClick={onRetry}
					disabled={retrying}
				>
					<RefreshCw className={`h-3.5 w-3.5 ${retrying ? "animate-spin" : ""}`} />
					{retrying ? m.SPAN_DETAIL_RETRYING : m.SPAN_DETAIL_RETRY}
				</Button>
			</div>
			{digest ? (
				<section aria-label={m.SPAN_DETAIL_SESSION_SUMMARY} className="flex flex-col gap-2">
					<h3 className="text-xs font-medium text-stone-600 dark:text-stone-300">
						{m.SPAN_DETAIL_SESSION_SUMMARY}
					</h3>
					<div className="grid grid-cols-2 gap-1.5 md:grid-cols-3">
						<Fact label={m.SPAN_DETAIL_SESSION_ID} value={sessionId || undefined} />
						<Fact label={m.SPAN_DETAIL_SESSION_TOKENS} value={tokens > 0 ? tokens.toLocaleString() : undefined} />
						<Fact label={m.SPAN_DETAIL_SESSION_COST} value={cost > 0 ? `$${cost.toFixed(4)}` : undefined} />
						<Fact label={m.SPAN_DETAIL_SESSION_DURATION} value={formatDuration(Number(digest.duration_ms || 0)) || undefined} />
						<Fact label={m.SPAN_DETAIL_SESSION_MODEL} value={digest.model || undefined} />
						<Fact label={m.SPAN_DETAIL_SESSION_REPOSITORY} value={digest.repo_url ? repoName(digest.repo_url) : undefined} />
						<Fact label={m.SPAN_DETAIL_SESSION_BRANCH} value={digest.branch || undefined} />
						<Fact label={m.SPAN_DETAIL_SESSION_FOLDER} value={digest.working_dir_label || digest.working_dir || undefined} />
						<Fact label={m.SPAN_DETAIL_SESSION_LINES} value={added || removed ? `+${added.toLocaleString()} / -${removed.toLocaleString()}` : undefined} />
						<Fact label={m.SPAN_DETAIL_SESSION_COMMITS} value={commits > 0 ? commits.toLocaleString() : undefined} />
					</div>
				</section>
			) : null}
		</div>
	);
}
