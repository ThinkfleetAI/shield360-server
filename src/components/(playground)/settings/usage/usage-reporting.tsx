"use client";

// SHIELD: usage reporting — Settings → Licence: whether this install sends
// its daily usage report to Shield360 (and how to turn it off), when it last
// did, and, for licence admins, the offline usage statement to download for
// installs that cannot connect out. Presentation only: GET
// /api/usage/reporting checks `billing.read`, GET /api/usage/statement the
// licence admin check.

import { useCallback, useEffect, useState } from "react";
import { FileDown, Loader2, Send } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import getMessage from "@/constants/messages";
import type { UsageReportingState, UsageReportingStatus } from "@/lib/usage/reporting-shared";
import { cn } from "@/lib/utils";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const TOAST_ID = "usage-statement";

const STATE_TONE: Record<UsageReportingState, string> = {
	on: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300",
	off: "border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300",
	not_licensed: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200",
	not_required: "border-stone-200 bg-stone-50 text-stone-700 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300",
};

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : null);

function Field({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div className="flex flex-col gap-0.5">
			<dt className="text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{label}</dt>
			<dd className="text-sm text-stone-900 dark:text-stone-100">{children}</dd>
		</div>
	);
}

/** Saves the statement the server signed; the file name comes from its Content-Disposition. */
export async function downloadStatement(): Promise<string | null> {
	const response = await fetch("/api/usage/statement", { cache: "no-store", credentials: "same-origin" });
	if (!response.ok) {
		const body = (await response.json().catch(() => ({}))) as { err?: string };
		return body.err || getMessage().USAGE_STATEMENT_FAILED("failed");
	}
	const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") || "")?.[1] || "shield360-usage.json";
	const url = URL.createObjectURL(await response.blob());
	const link = document.createElement("a");
	link.href = url;
	link.download = name;
	document.body.appendChild(link);
	link.click();
	link.remove();
	URL.revokeObjectURL(url);
	return null;
}

export default function UsageReporting({ canManage }: { canManage: boolean }) {
	const m = getMessage();
	const { data, error, fireRequest, isLoading } = useFetchWrapper<UsageReportingStatus>();
	const [downloading, setDownloading] = useState(false);
	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: "/api/usage/reporting", responseDataKey: "data" });
	}, [fireRequest]);
	useEffect(() => {
		load();
	}, [load]);

	const download = async () => {
		setDownloading(true);
		toast.loading(m.USAGE_STATEMENT_DOWNLOADING, { id: TOAST_ID });
		try {
			const problem = await downloadStatement();
			if (problem) toast.error(problem, { id: TOAST_ID });
			else toast.success(m.USAGE_STATEMENT_DOWNLOADED, { id: TOAST_ID });
		} catch {
			toast.error(m.USAGE_STATEMENT_FAILED("failed"), { id: TOAST_ID });
		} finally {
			setDownloading(false);
		}
	};

	if (isLoading && !data) return <div className="h-32 w-full animate-pulse rounded-lg bg-stone-100 dark:bg-stone-900" aria-busy="true" />;
	// Without billing.read the page shows the rest of the licence; this card is not for them.
	if (error && !data) return null;
	if (!data || data.state === "not_required") return null;

	return (
		<Card className="w-full" data-testid="usage-reporting">
			<CardHeader className="pb-4">
				<CardTitle className="flex flex-wrap items-center gap-2 text-base">
					<Send className="h-4 w-4" aria-hidden />
					{m.USAGE_REPORTING_TITLE}
					<Badge variant="outline" className={cn("font-medium", STATE_TONE[data.state])} data-testid="usage-reporting-state">
						{m.USAGE_REPORTING_STATE(data.state)}
					</Badge>
				</CardTitle>
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.USAGE_REPORTING_DESCRIPTION}</p>
			</CardHeader>
			<CardContent className="flex flex-col gap-4">
				<dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
					<Field label={m.USAGE_REPORTING_LAST_SENT}>{when(data.lastSentAt) ?? m.USAGE_REPORTING_NEVER}</Field>
					<Field label={m.USAGE_REPORTING_DESTINATION}>{data.destination ?? m.USAGE_REPORTING_INVALID_DESTINATION}</Field>
					<Field label={m.USAGE_REPORTING_KEY}>
						<span className="font-mono text-xs">{data.keyFingerprint ?? m.USAGE_REPORTING_KEY_NONE}</span>
						{data.keyFingerprint ? <span className="ml-2 text-xs text-stone-500 dark:text-stone-400">{m.USAGE_REPORTING_KEY_PINNED(data.keyPinned)}</span> : null}
					</Field>
				</dl>
				{data.state === "on" && data.lastError ? (
					<p className="text-sm text-amber-700 dark:text-amber-300" data-testid="usage-reporting-problem">
						{m.USAGE_REPORTING_PROBLEM(data.lastError, when(data.lastAttemptAt), when(data.nextAttemptAt))}
					</p>
				) : null}
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.USAGE_REPORTING_HOW_TO_TURN_OFF}</p>
				{canManage ? (
					<div className="flex flex-col items-start gap-2 border-t border-stone-100 pt-4 dark:border-stone-800">
						<Button type="button" variant="outline" onClick={download} disabled={downloading} data-testid="usage-statement-download">
							{downloading ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden /> : <FileDown className="mr-1.5 h-3.5 w-3.5" aria-hidden />}
							{m.USAGE_STATEMENT_DOWNLOAD}
						</Button>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.USAGE_STATEMENT_HELP}</p>
					</div>
				) : null}
			</CardContent>
		</Card>
	);
}
