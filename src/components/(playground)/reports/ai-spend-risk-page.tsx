"use client";

/**
 * SHIELD: Reports — the AI spend & risk report.
 *
 * Download it for the last 30 days (a pilot's deliverable) or a calendar
 * month, as PDF or HTML, and choose who receives it by email each month.
 * The server decides what the report contains and whether people are named;
 * this page only picks the period and the schedule.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { FileText, Loader2 } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Panel } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import type { ScheduleView } from "@/lib/reports/ai-spend-risk/schedule";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const HEADER_TONE = "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-300";
const SCHEDULE_URL = "/api/reports/ai-spend-risk/schedule";
const BUTTON = "inline-flex items-center gap-1.5 rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-800 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100 dark:hover:bg-stone-800";
const PRIMARY = "inline-flex items-center gap-1.5 rounded-md bg-sky-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-sky-600 dark:hover:bg-sky-500";
const INPUT = "rounded-md border border-stone-300 bg-white px-2 py-1 text-sm text-stone-900 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-100";
const MAX_RECIPIENTS = 20;

type PeriodKind = "last30" | "month";

/** The month before this one, as YYYY-MM in the browser's zone. */
function lastMonth(now = new Date()): string {
	const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function thisMonth(now = new Date()): string {
	return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

export function reportHref(format: "pdf" | "html", kind: PeriodKind, month: string): string {
	const q = new URLSearchParams({ format, period: kind });
	if (kind === "month") q.set("month", month);
	return `/api/reports/ai-spend-risk?${q.toString()}`;
}

function DownloadPanel() {
	const m = getMessage();
	const [kind, setKind] = useState<PeriodKind>("last30");
	const [month, setMonth] = useState<string>(lastMonth());
	const validMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month <= thisMonth();
	const disabled = kind === "month" && !validMonth;
	return (
		<Panel title={m.AI_SPEND_RISK_UI_DOWNLOAD_TITLE}>
			<p className="mb-3 text-sm text-stone-600 dark:text-stone-400">{m.AI_SPEND_RISK_UI_DOWNLOAD_HINT}</p>
			<fieldset className="flex flex-wrap items-center gap-4">
				<legend className="sr-only">{m.AI_SPEND_RISK_UI_PERIOD}</legend>
				<label className="flex items-center gap-2 text-sm text-stone-800 dark:text-stone-200">
					<input type="radio" name="ai-spend-risk-period" checked={kind === "last30"} onChange={() => setKind("last30")} />
					{m.AI_SPEND_RISK_UI_LAST30}
				</label>
				<label className="flex items-center gap-2 text-sm text-stone-800 dark:text-stone-200">
					<input type="radio" name="ai-spend-risk-period" checked={kind === "month"} onChange={() => setKind("month")} />
					{m.AI_SPEND_RISK_UI_MONTH}
				</label>
				<input
					type="month"
					aria-label={m.AI_SPEND_RISK_UI_MONTH}
					className={INPUT}
					value={month}
					max={thisMonth()}
					disabled={kind !== "month"}
					onChange={(e) => setMonth(e.target.value)}
				/>
			</fieldset>
			{disabled ? <p className="mt-2 text-xs text-red-700 dark:text-red-300">{m.AI_SPEND_RISK_PERIOD_INVALID}</p> : null}
			<div className="mt-4 flex flex-wrap gap-2">
				{disabled ? (
					<>
						<span className={`${BUTTON} cursor-not-allowed opacity-50`} aria-disabled="true">{m.AI_SPEND_RISK_UI_DOWNLOAD_PDF}</span>
						<span className={`${BUTTON} cursor-not-allowed opacity-50`} aria-disabled="true">{m.AI_SPEND_RISK_UI_DOWNLOAD_HTML}</span>
					</>
				) : (
					<>
						<a className={BUTTON} href={reportHref("pdf", kind, month)} download>
							{m.AI_SPEND_RISK_UI_DOWNLOAD_PDF}
						</a>
						<a className={BUTTON} href={reportHref("html", kind, month)} download>
							{m.AI_SPEND_RISK_UI_DOWNLOAD_HTML}
						</a>
					</>
				)}
			</div>
			<p className="mt-3 text-xs text-stone-500 dark:text-stone-400">{m.AI_SPEND_RISK_UI_DOWNLOAD_NOTE}</p>
		</Panel>
	);
}

function SchedulePanel() {
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const { data, error, fireRequest, isLoading } = useFetchWrapper<ScheduleView>();
	const save = useFetchWrapper<ScheduleView>();
	const [enabled, setEnabled] = useState(false);
	const [recipients, setRecipients] = useState<string[]>([]);
	const [saved, setSaved] = useState(false);

	const load = useCallback(() => {
		fireRequest({
			requestType: "GET",
			url: SCHEDULE_URL,
			responseDataKey: "data",
			successCb: (view: ScheduleView) => {
				setEnabled(!!view?.enabled);
				setRecipients(view?.recipients || []);
			},
		});
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	useEffect(() => {
		if (pingStatus !== "pending") load();
	}, [pingStatus, load]);

	const view = save.data || data;
	const dirty = useMemo(() => {
		if (!view) return false;
		return enabled !== view.enabled || recipients.slice().sort().join("\n") !== view.recipients.slice().sort().join("\n");
	}, [view, enabled, recipients]);

	const toggle = (email: string) => {
		setSaved(false);
		setRecipients((current) => (current.includes(email) ? current.filter((r) => r !== email) : current.length >= MAX_RECIPIENTS ? current : [...current, email]));
	};

	const submit = () => {
		setSaved(false);
		save.fireRequest({
			requestType: "PUT",
			url: SCHEDULE_URL,
			body: JSON.stringify({ enabled, recipients }),
			responseDataKey: "data",
			successCb: (next: ScheduleView) => {
				setEnabled(!!next?.enabled);
				setRecipients(next?.recipients || []);
				setSaved(true);
			},
		});
	};

	return (
		<Panel title={m.AI_SPEND_RISK_UI_SCHEDULE_TITLE}>
			{error ? (
				<p role="alert" className="text-sm text-red-700 dark:text-red-300">{String(error)}</p>
			) : !view ? (
				<p className="flex items-center gap-2 text-sm text-stone-500 dark:text-stone-400">
					{isLoading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
					{m.AI_SPEND_RISK_UI_LOADING}
				</p>
			) : (
				<div className="flex flex-col gap-3 text-sm">
					<p className="text-stone-600 dark:text-stone-400">{m.AI_SPEND_RISK_UI_SCHEDULE_HINT}</p>
					<p className="text-stone-800 dark:text-stone-200" data-testid="ai-spend-risk-schedule-status">
						{view.enabled ? m.AI_SPEND_RISK_UI_SCHEDULE_ON(view.recipients.length, view.nextPeriod) : m.AI_SPEND_RISK_UI_SCHEDULE_OFF}
						{view.lastSentAt ? ` ${m.AI_SPEND_RISK_UI_LAST_SENT(view.lastPeriod || "", view.lastSentAt.slice(0, 10))}` : ""}
					</p>
					{view.lastError ? <p className="text-amber-700 dark:text-amber-300">{m.AI_SPEND_RISK_UI_LAST_ERROR(view.lastError)}</p> : null}
					{!view.emailAvailable ? <p className="text-amber-700 dark:text-amber-300">{m.AI_SPEND_RISK_EMAIL_UNAVAILABLE}</p> : null}
					{!view.canManage ? (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.AI_SPEND_RISK_UI_MANAGE_DENIED}</p>
					) : (
						<>
							<label className="flex items-center gap-2 text-stone-800 dark:text-stone-200">
								<input
									type="checkbox"
									checked={enabled}
									onChange={(e) => {
										setSaved(false);
										setEnabled(e.target.checked);
									}}
								/>
								{m.AI_SPEND_RISK_UI_ENABLE}
							</label>
							<div>
								<p className="mb-1 font-medium text-stone-800 dark:text-stone-200">{m.AI_SPEND_RISK_UI_RECIPIENTS(recipients.length, MAX_RECIPIENTS)}</p>
								{view.members && view.members.length ? (
									<ul className="max-h-64 overflow-y-auto rounded-md border border-stone-200 dark:border-stone-800">
										{view.members.map((member) => (
											<li key={member.email} className="border-b border-stone-100 px-3 py-1.5 last:border-b-0 dark:border-stone-800">
												<label className="flex items-center gap-2 text-stone-800 dark:text-stone-200">
													<input
														type="checkbox"
														checked={recipients.includes(member.email)}
														disabled={!recipients.includes(member.email) && recipients.length >= MAX_RECIPIENTS}
														onChange={() => toggle(member.email)}
													/>
													<span className="truncate">{member.name ? `${member.name} · ${member.email}` : member.email}</span>
												</label>
											</li>
										))}
									</ul>
								) : (
									<p className="text-stone-500 dark:text-stone-400">{m.AI_SPEND_RISK_UI_NO_MEMBERS}</p>
								)}
							</div>
							{save.error ? <p role="alert" className="text-red-700 dark:text-red-300">{String(save.error)}</p> : null}
							{saved && !dirty ? <p role="status" className="text-emerald-700 dark:text-emerald-300">{m.AI_SPEND_RISK_UI_SAVED}</p> : null}
							<div>
								<button type="button" className={PRIMARY} disabled={!dirty || save.isLoading || (enabled && !recipients.length)} onClick={submit}>
									{save.isLoading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
									{m.AI_SPEND_RISK_UI_SAVE}
								</button>
							</div>
						</>
					)}
				</div>
			)}
		</Panel>
	);
}

export default function AiSpendRiskPage({ embedded = false }: { embedded?: boolean } = {}) {
	const m = getMessage();
	// SHIELD: the report center generates the report itself; embedded, only its monthly email is shown.
	if (embedded) return <SchedulePanel />;
	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.SIDEBAR_MONITOR} title={m.AI_SPEND_RISK_UI_TITLE} description={m.AI_SPEND_RISK_UI_DESCRIPTION} icon={<FileText className="h-4 w-4" />} tone={HEADER_TONE} />
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				<DownloadPanel />
				<SchedulePanel />
			</div>
		</div>
	);
}
