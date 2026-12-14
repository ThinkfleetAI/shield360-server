"use client";

/**
 * SHIELD: user feedback on one trace — the Feedback tab of a trace's detail.
 * Comments show only as the organisation's Data retention setting kept them;
 * a withheld comment says so rather than showing nothing.
 */

import getMessage from "@/constants/messages";
import { formatDateTime } from "@/utils/date";
import type { TraceFeedback } from "@/lib/platform/feedback/read";
import { useJson } from "@/components/(playground)/releases/use-json";

const TRACE_ID = /^[0-9a-fA-F]{32}$/;

function scoreLabel(f: TraceFeedback): string {
	const m = getMessage();
	if (f.scale === "thumbs") return f.score > 0 ? m.FEEDBACK_THUMBS_UP : m.FEEDBACK_THUMBS_DOWN;
	return m.FEEDBACK_STARS(f.score);
}

export default function TraceFeedbackPanel({ traceId }: { traceId: string }) {
	const m = getMessage();
	const valid = TRACE_ID.test(traceId);
	const { data, loading, error } = useJson<{ feedback: TraceFeedback[] }>(valid ? `/api/telemetry/feedback/trace/${encodeURIComponent(traceId)}` : null);
	if (!valid) return <p className="text-sm text-stone-600 dark:text-stone-300">{m.FEEDBACK_TRACE_NONE}</p>;
	if (error) return <p className="text-sm text-red-600 dark:text-red-400">{error}</p>;
	if (loading && !data) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.RELEASES_LOADING}</p>;
	const rows = data?.feedback || [];
	if (!rows.length) return <p className="text-sm text-stone-600 dark:text-stone-300">{m.FEEDBACK_TRACE_NONE}</p>;
	return (
		<ul className="space-y-3">
			{rows.map((f) => (
				<li key={f.feedbackId} className="rounded-md border border-stone-200 p-3 text-sm dark:border-stone-800">
					<div className="flex flex-wrap items-center gap-x-3 gap-y-1">
						<span className="font-medium text-stone-900 dark:text-stone-100">{scoreLabel(f)}</span>
						<span className="text-xs tabular-nums text-stone-500 dark:text-stone-400">{formatDateTime(f.createdAt)}</span>
						{f.release ? <span className="font-mono text-xs text-stone-500 dark:text-stone-400">{f.release}</span> : null}
						{f.spanId ? <span className="font-mono text-xs text-stone-500 dark:text-stone-400">{m.FEEDBACK_ON_SPAN(f.spanId)}</span> : null}
					</div>
					{f.comment ? (
						<p className="mt-2 whitespace-pre-wrap text-stone-700 dark:text-stone-300">{f.comment}</p>
					) : f.commentWithheld ? (
						<p className="mt-2 text-xs italic text-stone-500 dark:text-stone-400">{m.FEEDBACK_COMMENT_WITHHELD}</p>
					) : null}
					{Object.keys(f.metadata).length ? (
						<dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs text-stone-600 dark:text-stone-300">
							{Object.entries(f.metadata).map(([k, v]) => (
								<div key={k} className="contents">
									<dt className="font-mono text-stone-500 dark:text-stone-400">{k}</dt>
									<dd className="break-all">{v}</dd>
								</div>
							))}
						</dl>
					) : null}
				</li>
			))}
		</ul>
	);
}
