"use client";

// SHIELD: code security — pieces the Code page's tabs share: the load state
// of one read, the filter select, and the severity, priority and status marks.

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import IntermediateState from "@/components/(playground)/intermediate-state";
import getMessage from "@/constants/messages";
import type { CodeFindingStatusValue, CodePriority, CodeSeverityView } from "@/lib/security/code/types";
import { getDatabaseConfigList, getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";

export const ALL = "__all__";
export const FINDINGS_API = "/api/code-security/findings";
export const HISTORY_API = "/api/code-security/history";
export const COMPONENTS_API = "/api/code-security/components";
export const MUTED = "text-stone-500 dark:text-stone-400";
export const TABLE = "overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900";
export const HEAD_ROW = "border-b border-stone-200 dark:border-stone-800";
export const BODY_ROW = "border-b border-stone-100 align-top last:border-0 dark:border-stone-800/60";

export type Load<T> = { state: "loading" } | { state: "forbidden" } | { state: "error"; message?: string } | { state: "ready"; data: T };

/**
 * One GET of the Code page's APIs, reloaded when the URL, the environment or
 * the ping changes. Only the latest load may set what is shown, so an answer
 * for an environment the page moved away from is dropped.
 */
export function useCodeSecurityLoad<T>(url: string | null) {
	const pingStatus = useRootStore(getPingStatus);
	const configId = useRootStore(getDatabaseConfigList)?.find((c) => c.isCurrent)?.id ?? "";
	const generation = useRef(0);
	const [load, setLoad] = useState<Load<T>>({ state: "loading" });

	const fetchData = useCallback(async () => {
		if (!url) return;
		const mine = ++generation.current;
		const settle = (next: Load<T>) => {
			if (generation.current === mine) setLoad(next);
		};
		setLoad({ state: "loading" });
		try {
			const response = await fetch(url, { headers: getRequestHeaders({}) });
			if (response.status === 401 || response.status === 403) return settle({ state: "forbidden" });
			const body = (await response.json().catch(() => ({}))) as { data?: T; err?: string };
			if (!response.ok || !body.data) return settle({ state: "error", message: body.err });
			settle({ state: "ready", data: body.data });
		} catch {
			settle({ state: "error" });
		}
	}, [url]);

	useEffect(() => {
		if (pingStatus === "pending") {
			generation.current++;
			setLoad({ state: "loading" });
			return;
		}
		void fetchData();
	}, [fetchData, pingStatus, configId]);

	return { load, setLoad, reload: fetchData, generation, pending: pingStatus === "pending" };
}

/** The loading, forbidden and error states; null when the load is ready. */
export function LoadState<T>({ load, pending, onRetry }: { load: Load<T>; pending: boolean; onRetry: () => void }) {
	const m = getMessage();
	if (pending || load.state === "loading") return <IntermediateState type="loading" />;
	if (load.state === "forbidden") {
		return <p className="rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">{m.CODE_SECURITY_FORBIDDEN}</p>;
	}
	if (load.state === "error") {
		return (
			<div role="alert" className="flex items-center gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
				{load.message || m.CODE_SECURITY_LOAD_FAILED}
				<Button size="sm" variant="outline" onClick={onRetry}>
					{m.CODE_SECURITY_RETRY}
				</Button>
			</div>
		);
	}
	return null;
}

/** No scans yet: what to run. */
export function NoScans() {
	const m = getMessage();
	return (
		<div className="rounded-lg border border-dashed border-stone-300 p-6 text-sm text-stone-600 dark:border-stone-700 dark:text-stone-400">
			<p className="font-medium text-stone-800 dark:text-stone-200">{m.CODE_SECURITY_EMPTY}</p>
			<p className="mt-1 text-xs">{m.CODE_SECURITY_EMPTY_HINT}</p>
			<pre className="mt-3 overflow-x-auto rounded-sm bg-stone-100 p-3 font-mono text-xs text-stone-800 dark:bg-stone-800 dark:text-stone-200">{m.CODE_SECURITY_EMPTY_COMMANDS.join("\n")}</pre>
		</div>
	);
}

export function FilterSelect({ label, value, options, onChange }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (value: string) => void }) {
	const m = getMessage();
	return (
		<Select value={value || ALL} onValueChange={(v) => onChange(v === ALL ? "" : v)}>
			<SelectTrigger className="h-8 w-[170px] text-xs" aria-label={label}>
				<SelectValue placeholder={label} />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value={ALL}>{m.CODE_SECURITY_FILTER_ANY(label)}</SelectItem>
				{options.map((o) => (
					<SelectItem key={o.value} value={o.value}>
						{o.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

const SEVERITY_TONE: Record<CodeSeverityView, string> = {
	CRITICAL: "bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
	HIGH: "bg-orange-50 text-orange-700 ring-orange-200 dark:bg-orange-950/40 dark:text-orange-300 dark:ring-orange-900",
	MEDIUM: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
	LOW: "bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
	UNKNOWN: "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
};
const PRIORITY_TONE: Record<CodePriority, string> = {
	P1: "bg-red-600 text-white ring-red-600 dark:bg-red-500 dark:ring-red-500",
	P2: "bg-orange-500 text-white ring-orange-500 dark:bg-orange-500 dark:ring-orange-500",
	P3: "bg-amber-100 text-amber-900 ring-amber-200 dark:bg-amber-900/50 dark:text-amber-200 dark:ring-amber-800",
	P4: "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
};
const STATUS_TONE: Record<CodeFindingStatusValue, string> = {
	open: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
	fixed: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	accepted_risk: "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
};
const MARK = "inline-flex whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset";

export const SeverityMark = ({ severity }: { severity: CodeSeverityView }) => <span className={`${MARK} ${SEVERITY_TONE[severity]}`}>{getMessage().CODE_SECURITY_SEVERITY_LABEL[severity] || severity}</span>;
export const PriorityMark = ({ priority, score }: { priority: CodePriority; score: number }) => (
	<span className={`${MARK} ${PRIORITY_TONE[priority]}`} title={getMessage().CODE_SECURITY_PRIORITY_SCORE(score)}>
		{getMessage().CODE_SECURITY_PRIORITY_LABEL[priority] || priority}
	</span>
);
export const StatusMark = ({ status }: { status: CodeFindingStatusValue }) => <span className={`${MARK} ${STATUS_TONE[status]}`}>{getMessage().CODE_SECURITY_STATUS_LABEL[status] || status}</span>;
export const AiMark = () => (
	<span className={`${MARK} bg-violet-50 text-violet-700 ring-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:ring-violet-900`}>{getMessage().CODE_SECURITY_AI_BADGE}</span>
);

export const targetLabel = (type: string) => getMessage().CODE_SECURITY_TARGET_LABEL[type] || type;
export const targetText = (t: { app: string; targetType: string; targetName: string }) => `${t.app} · ${targetLabel(t.targetType)} ${t.targetName}`;

/** The finding in one line: its advisory or check id and title. */
export function findingTitle(f: { ruleId: string; title: string }): string {
	return f.title && f.title !== f.ruleId ? `${f.ruleId}: ${f.title}` : f.ruleId;
}

export function when(iso: string | null | undefined): string {
	if (!iso) return "—";
	return formatDateTime(iso, { dateStyle: "medium", timeStyle: "short" });
}
