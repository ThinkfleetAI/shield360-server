"use client";

/**
 * SHIELD: Reports — the report center.
 *
 * Generate any report the organization's modules include for the current
 * environment (AI spend & risk, CVE impact for one advisory or every open
 * CVE, a security posture summary), read it in the browser, download it as
 * PDF, and find every report generated before (on demand or sent with a CVE
 * impact notification) with who generated it and when. Below: who receives
 * CVE impact reports, and the AI spend & risk report's monthly email.
 *
 * Presentation only: the server checks the permission, the module, the
 * environment and whether a reader may download, on every request.
 */

import { useCallback, useEffect, useState } from "react";
import { FileText, Loader2 } from "lucide-react";
import { useSearchParams } from "next/navigation";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Panel } from "@/components/(playground)/compliance/parts";
import AiSpendRiskPage from "@/components/(playground)/reports/ai-spend-risk-page";
import getMessage from "@/constants/messages";
import { ADVISORY_ID, CVE_WINDOWS, POSTURE_WINDOWS, type CenterView, type ReportRow, type ReportType } from "@/lib/reports/center/types";
import type { CveImpactSettingsView } from "@/lib/reports/cve-impact/settings";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

export const CENTER_URL = "/api/reports/center";
const SETTINGS_URL = "/api/reports/cve-impact/settings";
const HEADER_TONE = "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900 dark:bg-sky-950 dark:text-sky-300";
const BUTTON = "inline-flex items-center gap-1.5 rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-800 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-100 dark:hover:bg-stone-800";
const PRIMARY = "inline-flex items-center gap-1.5 rounded-md bg-sky-700 px-3 py-1.5 text-sm font-medium text-white hover:bg-sky-800 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-sky-600 dark:hover:bg-sky-500";
const INPUT = "rounded-md border border-stone-300 bg-white px-2 py-1 text-sm text-stone-900 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-100";
const MUTED = "text-stone-500 dark:text-stone-400";
const MAX_RECIPIENTS = 20;

export const viewHref = (id: string) => `${CENTER_URL}/${encodeURIComponent(id)}`;
export const downloadHref = (id: string) => `${CENTER_URL}/${encodeURIComponent(id)}/download`;

function lastMonth(now = new Date()): string {
	const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/** What the form sends for the chosen type, or null while it is incomplete. */
export function generateBody(type: ReportType, form: { period: "last30" | "month"; month: string; advisory: string; cveWindow: number; postureWindow: number }): Record<string, unknown> | null {
	// SHIELD: managed tiers — the managed service report takes the same period as AI spend & risk.
	if (type === "ai_spend_risk" || type === "managed_monthly") {
		if (form.period === "month" && !/^\d{4}-(0[1-9]|1[0-2])$/.test(form.month)) return null;
		return { type, period: form.period, ...(form.period === "month" ? { month: form.month } : {}) };
	}
	if (type === "cve_impact") {
		const advisory = form.advisory.trim();
		if (advisory && !ADVISORY_ID.test(advisory)) return null;
		return { type, windowDays: form.cveWindow, ...(advisory ? { advisory } : {}) };
	}
	return { type, windowDays: form.postureWindow };
}

function GeneratePanel({ view, onGenerated, initialType, initialAdvisory }: { view: CenterView; onGenerated: () => void; initialType: ReportType | null; initialAdvisory: string }) {
	const m = getMessage();
	const available = view.types.filter((t) => t.available).map((t) => t.type);
	const [type, setType] = useState<ReportType | null>(initialType && available.includes(initialType) ? initialType : available[0] ?? null);
	const [period, setPeriod] = useState<"last30" | "month">("last30");
	const [month, setMonth] = useState(lastMonth());
	const [advisory, setAdvisory] = useState(initialAdvisory);
	const [cveWindow, setCveWindow] = useState<number>(CVE_WINDOWS[0]);
	const [postureWindow, setPostureWindow] = useState<number>(POSTURE_WINDOWS[1]);
	const generate = useFetchWrapper<{ id: string; title: string }>();
	const [made, setMade] = useState<{ id: string; title: string } | null>(null);

	if (!type) return <Panel title={m.RC_GENERATE_TITLE}><p className={`text-sm ${MUTED}`}>{m.RC_NO_TYPES}</p></Panel>;
	const body = generateBody(type, { period, month, advisory, cveWindow, postureWindow });

	const submit = () => {
		if (!body) return;
		setMade(null);
		generate.fireRequest({
			requestType: "POST",
			url: CENTER_URL,
			body: JSON.stringify({ ...body, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }),
			responseDataKey: "data",
			successCb: (report: { id: string; title: string }) => {
				setMade(report);
				onGenerated();
			},
		});
	};

	return (
		<Panel title={m.RC_GENERATE_TITLE}>
			<p className={`mb-3 text-sm ${MUTED}`}>{m.RC_GENERATE_HINT}</p>
			<div className="flex flex-col gap-3 text-sm">
				<label className="flex flex-col gap-1">
					<span className="font-medium text-stone-800 dark:text-stone-200">{m.RC_TYPE_LABEL}</span>
					<select className={INPUT} value={type} onChange={(e) => setType(e.target.value as ReportType)} aria-label={m.RC_TYPE_LABEL}>
						{view.types.map((t) => (
							<option key={t.type} value={t.type} disabled={!t.available}>
								{m.RC_TYPE_NAMES[t.type]}
								{t.available ? "" : ` (${m.RC_TYPE_NOT_INCLUDED})`}
							</option>
						))}
					</select>
					<span className={`text-xs ${MUTED}`}>{m.RC_TYPE_DESCRIPTIONS[type]}</span>
				</label>
				{type === "ai_spend_risk" || type === "managed_monthly" ? (
					<fieldset className="flex flex-wrap items-center gap-4">
						<legend className="sr-only">{m.AI_SPEND_RISK_UI_PERIOD}</legend>
						<label className="flex items-center gap-2">
							<input type="radio" name="rc-period" checked={period === "last30"} onChange={() => setPeriod("last30")} />
							{m.AI_SPEND_RISK_UI_LAST30}
						</label>
						<label className="flex items-center gap-2">
							<input type="radio" name="rc-period" checked={period === "month"} onChange={() => setPeriod("month")} />
							{m.AI_SPEND_RISK_UI_MONTH}
						</label>
						<input type="month" aria-label={m.AI_SPEND_RISK_UI_MONTH} className={INPUT} value={month} disabled={period !== "month"} onChange={(e) => setMonth(e.target.value)} />
					</fieldset>
				) : null}
				{type === "cve_impact" ? (
					<>
						<label className="flex flex-col gap-1">
							<span className="font-medium text-stone-800 dark:text-stone-200">{m.RC_ADVISORY_LABEL}</span>
							<input className={INPUT} value={advisory} placeholder={m.RC_ADVISORY_PLACEHOLDER} onChange={(e) => setAdvisory(e.target.value)} aria-label={m.RC_ADVISORY_LABEL} />
							<span className={`text-xs ${MUTED}`}>{m.RC_ADVISORY_HINT}</span>
						</label>
						<label className="flex items-center gap-2">
							<span>{m.RC_WINDOW_LABEL}</span>
							<select className={INPUT} value={cveWindow} onChange={(e) => setCveWindow(Number(e.target.value))} aria-label={m.RC_WINDOW_LABEL}>
								{CVE_WINDOWS.map((d) => (
									<option key={d} value={d}>{m.CVEI_WINDOW(d)}</option>
								))}
							</select>
						</label>
					</>
				) : null}
				{type === "security_posture" ? (
					<label className="flex items-center gap-2">
						<span>{m.RC_WINDOW_LABEL}</span>
						<select className={INPUT} value={postureWindow} onChange={(e) => setPostureWindow(Number(e.target.value))} aria-label={m.RC_WINDOW_LABEL}>
							{POSTURE_WINDOWS.map((d) => (
								<option key={d} value={d}>{m.CVEI_WINDOW(d)}</option>
							))}
						</select>
					</label>
				) : null}
				{!body ? <p className="text-xs text-red-700 dark:text-red-300">{type === "cve_impact" ? m.KCVE_INPUT_ERRORS.advisory : m.AI_SPEND_RISK_PERIOD_INVALID}</p> : null}
				{generate.error ? <p role="alert" className="text-red-700 dark:text-red-300">{String(generate.error)}</p> : null}
				<div className="flex flex-wrap items-center gap-2">
					<button type="button" className={PRIMARY} disabled={!body || generate.isLoading} onClick={submit}>
						{generate.isLoading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
						{generate.isLoading ? m.RC_GENERATING : m.RC_GENERATE}
					</button>
					{made ? (
						<span role="status" className="flex flex-wrap items-center gap-2 text-emerald-700 dark:text-emerald-300">
							{m.RC_GENERATED(made.title)}
							<a className={BUTTON} href={viewHref(made.id)} target="_blank" rel="noopener noreferrer">{m.RC_VIEW}</a>
							{view.canDownload ? <a className={BUTTON} href={downloadHref(made.id)} download>{m.RC_DOWNLOAD_PDF}</a> : null}
						</span>
					) : null}
				</div>
			</div>
		</Panel>
	);
}

function HistoryPanel({ view, focus }: { view: CenterView; focus: string | null }) {
	const m = getMessage();
	const rows: ReportRow[] = view.history;
	return (
		<Panel title={m.RC_HISTORY_TITLE}>
			{!rows.length ? (
				<p className={`text-sm ${MUTED}`}>{m.RC_HISTORY_EMPTY}</p>
			) : (
				<div className="overflow-x-auto">
					<table className="w-full text-left text-sm">
						<thead className={`text-xs ${MUTED}`}>
							<tr>
								{m.RC_HISTORY_HEADERS.map((h) => (
									<th key={h} className="px-2 py-1 font-medium">{h}</th>
								))}
							</tr>
						</thead>
						<tbody>
							{rows.map((r) => (
								<tr key={r.id} className={`border-t border-stone-100 dark:border-stone-800 ${focus === r.id ? "bg-sky-50 dark:bg-sky-950/40" : ""}`} data-testid="report-row">
									<td className="px-2 py-1.5">
										<div className="font-medium text-stone-900 dark:text-stone-100">{r.title}</div>
										<div className={`text-xs ${MUTED}`}>{m.RC_TYPE_NAMES[r.type]}{r.trigger === "cve_impact" ? ` · ${m.RC_TRIGGER_NOTIFICATION}` : ""}</div>
									</td>
									<td className="px-2 py-1.5">{r.generatedBy}</td>
									<td className="px-2 py-1.5 whitespace-nowrap">{r.createdAt.slice(0, 16).replace("T", " ")}</td>
									<td className="px-2 py-1.5">
										{r.canView ? (
											<span className="flex flex-wrap gap-2">
												<a className={BUTTON} href={viewHref(r.id)} target="_blank" rel="noopener noreferrer">{m.RC_VIEW}</a>
												{view.canDownload ? <a className={BUTTON} href={downloadHref(r.id)} download>{m.RC_DOWNLOAD_PDF}</a> : null}
											</span>
										) : (
											<span className={`text-xs ${MUTED}`}>{m.RC_NAMED_FORBIDDEN}</span>
										)}
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
			{!view.canDownload ? <p className={`mt-2 text-xs ${MUTED}`}>{m.RC_DOWNLOAD_FORBIDDEN}</p> : null}
		</Panel>
	);
}

function CveSettingsPanel() {
	const m = getMessage();
	const load = useFetchWrapper<CveImpactSettingsView>();
	const save = useFetchWrapper<CveImpactSettingsView>();
	const [enabled, setEnabled] = useState(true);
	const [includeMedium, setIncludeMedium] = useState(false);
	const [recipients, setRecipients] = useState<string[]>([]);
	const [saved, setSaved] = useState(false);
	const apply = (v: CveImpactSettingsView) => {
		setEnabled(!!v?.enabled);
		setIncludeMedium(!!v?.includeMedium);
		setRecipients(v?.recipients || []);
	};
	useEffect(() => {
		load.fireRequest({ requestType: "GET", url: SETTINGS_URL, responseDataKey: "data", successCb: apply });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	const view = save.data || load.data;
	const submit = () => {
		setSaved(false);
		save.fireRequest({
			requestType: "PUT",
			url: SETTINGS_URL,
			body: JSON.stringify({ enabled, includeMedium, recipients }),
			responseDataKey: "data",
			successCb: (next: CveImpactSettingsView) => {
				apply(next);
				setSaved(true);
			},
		});
	};
	const toggle = (email: string) => {
		setSaved(false);
		setRecipients((current) => (current.includes(email) ? current.filter((r) => r !== email) : current.length >= MAX_RECIPIENTS ? current : [...current, email]));
	};
	return (
		<Panel title={m.CVEI_SETTINGS_TITLE}>
			{load.error ? (
				<p role="alert" className="text-sm text-red-700 dark:text-red-300">{String(load.error)}</p>
			) : !view ? (
				<p className={`flex items-center gap-2 text-sm ${MUTED}`}>
					{load.isLoading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
					{m.AI_SPEND_RISK_UI_LOADING}
				</p>
			) : (
				<div className="flex flex-col gap-3 text-sm" data-testid="cve-impact-settings">
					<p className={MUTED}>{m.CVEI_SETTINGS_HINT}</p>
					<p className="text-stone-800 dark:text-stone-200">{view.enabled ? m.CVEI_SETTINGS_ON(view.includeMedium, view.effectiveRecipients) : m.CVEI_SETTINGS_OFF}</p>
					{!view.emailAvailable ? <p className="text-amber-700 dark:text-amber-300">{m.AI_SPEND_RISK_EMAIL_UNAVAILABLE}</p> : null}
					{!view.canManage ? (
						<p className={`text-xs ${MUTED}`}>{m.CVEI_SETTINGS_MANAGE_DENIED}</p>
					) : (
						<>
							<label className="flex items-center gap-2">
								<input
									type="checkbox"
									checked={enabled}
									onChange={(e) => {
										setSaved(false);
										setEnabled(e.target.checked);
									}}
								/>
								{m.CVEI_SETTINGS_ENABLE}
							</label>
							<label className="flex items-center gap-2">
								<input
									type="checkbox"
									checked={includeMedium}
									disabled={!enabled}
									onChange={(e) => {
										setSaved(false);
										setIncludeMedium(e.target.checked);
									}}
								/>
								{m.CVEI_SETTINGS_MEDIUM}
							</label>
							<div>
								<p className="mb-1 font-medium text-stone-800 dark:text-stone-200">{m.AI_SPEND_RISK_UI_RECIPIENTS(recipients.length, MAX_RECIPIENTS)}</p>
								<p className={`mb-1 text-xs ${MUTED}`}>{m.CVEI_SETTINGS_RECIPIENTS_HINT}</p>
								{view.members && view.members.length ? (
									<ul className="max-h-64 overflow-y-auto rounded-md border border-stone-200 dark:border-stone-800">
										{view.members.map((member) => (
											<li key={member.email} className="border-b border-stone-100 px-3 py-1.5 last:border-b-0 dark:border-stone-800">
												<label className="flex items-center gap-2">
													<input type="checkbox" checked={recipients.includes(member.email)} disabled={!recipients.includes(member.email) && recipients.length >= MAX_RECIPIENTS} onChange={() => toggle(member.email)} />
													<span className="truncate">{member.name ? `${member.name} · ${member.email}` : member.email}</span>
												</label>
											</li>
										))}
									</ul>
								) : (
									<p className={MUTED}>{m.AI_SPEND_RISK_UI_NO_MEMBERS}</p>
								)}
							</div>
							{save.error ? <p role="alert" className="text-red-700 dark:text-red-300">{String(save.error)}</p> : null}
							{saved ? <p role="status" className="text-emerald-700 dark:text-emerald-300">{m.AI_SPEND_RISK_UI_SAVED}</p> : null}
							<div>
								<button type="button" className={PRIMARY} disabled={save.isLoading} onClick={submit}>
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

type CenterLoad = { state: "loading" } | { state: "forbidden" } | { state: "error"; message: string } | { state: "ready"; data: CenterView };

export default function ReportCenter() {
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const search = useSearchParams();
	const focus = search?.get("report") ?? null;
	const initialType = (search?.get("type") as ReportType | null) ?? null;
	const initialAdvisory = search?.get("advisory") ?? "";
	const [load, setLoad] = useState<CenterLoad>({ state: "loading" });

	const reload = useCallback(async () => {
		try {
			const response = await fetch(CENTER_URL, { headers: getRequestHeaders({}) });
			const body = (await response.json().catch(() => ({}))) as { data?: CenterView; err?: string };
			if (response.status === 403 && !body.data) return setLoad({ state: "forbidden" });
			if (!response.ok || !body.data) return setLoad({ state: "error", message: body.err || m.RC_LOAD_FAILED });
			setLoad({ state: "ready", data: body.data });
		} catch {
			setLoad({ state: "error", message: m.RC_LOAD_FAILED });
		}
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	useEffect(() => {
		if (pingStatus !== "pending") void reload();
	}, [pingStatus, reload]);

	// Without the report center's permission, the AI spend & risk report page as before (its routes check reports.read).
	if (load.state === "forbidden") return <AiSpendRiskPage />;
	const data = load.state === "ready" ? load.data : null;
	const has = (type: ReportType) => !!data?.types.find((t) => t.type === type && t.available);

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader eyebrow={m.SIDEBAR_MONITOR} title={m.RC_TITLE} description={m.RC_DESCRIPTION} icon={<FileText className="h-4 w-4" />} tone={HEADER_TONE} />
			<div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{load.state === "error" ? (
					<p role="alert" className="flex items-center gap-3 text-sm text-red-700 dark:text-red-300">
						{load.message}
						<button type="button" className={BUTTON} onClick={() => void reload()}>
							{m.KCVE_RETRY}
						</button>
					</p>
				) : !data ? (
					<p className={`flex items-center gap-2 text-sm ${MUTED}`}>
						<Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
						{m.AI_SPEND_RISK_UI_LOADING}
					</p>
				) : (
					<>
						<GeneratePanel view={data} onGenerated={() => void reload()} initialType={initialType} initialAdvisory={initialAdvisory} />
						<HistoryPanel view={data} focus={focus} />
						{has("cve_impact") ? <CveSettingsPanel /> : null}
						{has("ai_spend_risk") ? <AiSpendRiskPage embedded /> : null}
					</>
				)}
			</div>
		</div>
	);
}
