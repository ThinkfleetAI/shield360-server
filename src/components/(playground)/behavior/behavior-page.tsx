"use client";

/**
 * SHIELD: behavior engine — Telemetry → Behavior. What the engine found
 * unusual in the current environment (spikes, drops, drift, new error log
 * patterns) or predicts is about to cross a line, each with its evidence and
 * the change it started after. People who manage alerts acknowledge and
 * resolve findings and set the organisation's engine settings.
 *
 * Presentation only: the routes enforce the permissions, the environment and
 * which findings (security ones need Security) the caller may see. A project
 * or environment switch reloads everything.
 */

import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { AlertTriangle, Loader2, RefreshCw, ScanEye } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Panel } from "@/components/(playground)/compliance/parts";
import { SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import getMessage from "@/constants/messages";
import { findingSummary, findingTitle, signalLabel } from "@/lib/behavior/describe";
import {
	BEHAVIOR_SENSITIVITIES,
	BEHAVIOR_SEVERITIES,
	type BehaviorFindingView,
	type BehaviorSettingsView,
	type BehaviorSeverity,
	type BehaviorStatus,
} from "@/lib/behavior/shared";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import FindingDetail from "./finding-detail";
import ForecastPanel from "./forecast-panel";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { cn } from "@/lib/utils";

type StatusFilter = BehaviorStatus | "active";
const STATUS_FILTERS: StatusFilter[] = ["active", "open", "acknowledged", "resolved"];
const MUTED = "text-sm text-stone-500 dark:text-stone-400";

export const SEVERITY_TONE: Record<BehaviorSeverity, string> = {
	critical: "border-rose-200 bg-rose-50 text-rose-700 dark:border-rose-900 dark:bg-rose-950/50 dark:text-rose-300",
	warning: "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300",
	info: "border-stone-200 bg-stone-50 text-stone-600 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300",
};

export function BehaviorSeverityBadge({ severity }: { severity: BehaviorSeverity }) {
	return <span className={`inline-flex rounded-sm border px-1.5 py-0.5 text-[11px] font-medium ${SEVERITY_TONE[severity]}`}>{getMessage().BEHAVIOR_SEVERITY_LABELS[severity]}</span>;
}

/** A tiny inline chart of the recent buckets, no axes: the shape is the point. */
export function Sparkline({ values }: { values: number[] }) {
	if (values.length < 2) return null;
	const max = Math.max(...values);
	const min = Math.min(...values);
	const span = max - min || 1;
	const points = values.map((v, i) => `${(i / (values.length - 1)) * 80},${20 - ((v - min) / span) * 18 - 1}`).join(" ");
	return (
		<svg viewBox="0 0 80 20" className="h-5 w-20 text-sky-600 dark:text-sky-400" aria-hidden>
			<polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
		</svg>
	);
}

type FindingsData = { findings: BehaviorFindingView[]; enabled: boolean; canManage: boolean; securityVisible: boolean };
type SettingsData = { settings: BehaviorSettingsView; canManage: boolean };
type Load<T> = { status: "loading" | "ready" | "error"; data: T | null; error: string | null };

async function request<T>(url: string, init?: RequestInit): Promise<T> {
	const response = await fetch(url, { cache: "no-store", ...init, headers: getRequestHeaders(init?.body ? { "Content-Type": "application/json" } : undefined) });
	const body = await response.json().catch(() => ({}));
	if (!response.ok) throw new Error(typeof body?.err === "string" ? body.err : getMessage().BEHAVIOR_ERROR_LOAD_FAILED);
	return body.data as T;
}

function useLoad<T>(url: string, key: string): Load<T> & { reload: () => void; set: (data: T) => void } {
	const [state, setState] = useState<Load<T>>({ status: "loading", data: null, error: null });
	const [nonce, setNonce] = useState(0);
	useEffect(() => {
		let live = true;
		setState((s) => ({ status: "loading", data: s.data, error: null }));
		request<T>(url)
			.then((data) => live && setState({ status: "ready", data, error: null }))
			.catch((err) => live && setState({ status: "error", data: null, error: err instanceof Error ? err.message : String(err) }));
		return () => {
			live = false;
		};
	}, [url, key, nonce]);
	return { ...state, reload: useCallback(() => setNonce((n) => n + 1), []), set: useCallback((data: T) => setState({ status: "ready", data, error: null }), []) };
}

function SettingsPanel({ load }: { load: ReturnType<typeof useLoad<SettingsData>> }) {
	const m = getMessage();
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const data = load.data;
	const save = async (change: Partial<BehaviorSettingsView>) => {
		setSaving(true);
		setError(null);
		try {
			load.set(await request<SettingsData>("/api/telemetry/behavior/settings", { method: "PUT", body: JSON.stringify(change) }));
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setSaving(false);
		}
	};
	if (!data) return load.status === "error" ? <p className="text-sm text-rose-700 dark:text-rose-300">{load.error}</p> : null;
	const disabled = !data.canManage || saving;
	const s = data.settings;
	return (
		<div className="flex flex-col gap-2" data-testid="behavior-settings">
			<div className="flex flex-wrap items-center gap-3 text-xs text-stone-600 dark:text-stone-300">
				<label className="flex items-center gap-2">
					<input type="checkbox" checked={s.enabled} disabled={disabled} onChange={(e) => save({ enabled: e.target.checked })} />
					{m.BEHAVIOR_SETTINGS_ENABLED}
				</label>
				<label className="flex items-center gap-2">
					{m.BEHAVIOR_SETTINGS_ALERT_SEVERITY}
					<select aria-label={m.BEHAVIOR_SETTINGS_ALERT_SEVERITY} className={cn(SELECT_CLASSES, "w-36")} value={s.alertMinSeverity} disabled={disabled} onChange={(e) => save({ alertMinSeverity: e.target.value as BehaviorSettingsView["alertMinSeverity"] })}>
						{[...BEHAVIOR_SEVERITIES, "off" as const].map((v) => (
							<option key={v} value={v}>
								{m.BEHAVIOR_ALERT_SEVERITY_OPTIONS[v]}
							</option>
						))}
					</select>
				</label>
				<label className="flex items-center gap-2">
					{m.BEHAVIOR_SETTINGS_SENSITIVITY}
					<select aria-label={m.BEHAVIOR_SETTINGS_SENSITIVITY} className={cn(SELECT_CLASSES, "w-32")} value={s.sensitivity} disabled={disabled} onChange={(e) => save({ sensitivity: e.target.value as BehaviorSettingsView["sensitivity"] })}>
						{BEHAVIOR_SENSITIVITIES.map((v) => (
							<option key={v} value={v}>
								{m.BEHAVIOR_SENSITIVITY_LABELS[v]}
							</option>
						))}
					</select>
				</label>
				<label className="flex items-center gap-2">
					{m.BEHAVIOR_SETTINGS_COOLDOWN}
					<select aria-label={m.BEHAVIOR_SETTINGS_COOLDOWN} className={cn(SELECT_CLASSES, "w-28")} value={String(s.cooldownMinutes)} disabled={disabled} onChange={(e) => save({ cooldownMinutes: Number(e.target.value) })}>
						{Array.from(new Set([15, 30, 60, 120, 240, 1440, s.cooldownMinutes])).sort((a, b) => a - b).map((v) => (
							<option key={v} value={v}>
								{m.BEHAVIOR_MINUTES(v)}
							</option>
						))}
					</select>
				</label>
				{saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-label={m.BEHAVIOR_SAVING} /> : null}
			</div>
			{!data.canManage ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.BEHAVIOR_SETTINGS_READ_ONLY}</p> : null}
			{error ? <p role="alert" className="text-xs text-rose-700 dark:text-rose-300">{error}</p> : null}
		</div>
	);
}

export function FindingActions({ finding, onChange }: { finding: BehaviorFindingView; onChange: (id: string, status: BehaviorStatus) => void }) {
	const m = getMessage();
	return (
		<div className="flex gap-1">
			{finding.status === "open" ? (
				<Button size="sm" variant="outline" onClick={() => onChange(finding.id, "acknowledged")}>
					{m.BEHAVIOR_ACTION_ACKNOWLEDGE}
				</Button>
			) : null}
			{finding.status !== "resolved" ? (
				<Button size="sm" variant="outline" onClick={() => onChange(finding.id, "resolved")}>
					{m.BEHAVIOR_ACTION_RESOLVE}
				</Button>
			) : (
				<Button size="sm" variant="outline" onClick={() => onChange(finding.id, "open")}>
					{m.BEHAVIOR_ACTION_REOPEN}
				</Button>
			)}
		</div>
	);
}

// SHIELD: behavior engine — a row opens the finding's detail panel (click, or Enter on the title).
function FindingRow({ finding, canManage, onChange, highlighted, onOpen }: { finding: BehaviorFindingView; canManage: boolean; onChange: (id: string, status: BehaviorStatus) => void; highlighted: boolean; onOpen: (id: string) => void }) {
	const m = getMessage();
	const change = finding.evidence.correlatedChange;
	const title = findingTitle(finding);
	return (
		<TableRow data-testid="behavior-finding-row" onClick={() => onOpen(finding.id)} className={`cursor-pointer hover:bg-stone-50 dark:hover:bg-stone-900/60 ${highlighted ? "bg-sky-50 dark:bg-sky-950/30" : ""}`}>
			<TableCell>
				<BehaviorSeverityBadge severity={finding.severity} />
			</TableCell>
			<TableCell className="max-w-xl">
				<button type="button" onClick={(e) => { e.stopPropagation(); onOpen(finding.id); }} aria-label={m.BEHAVIOR_DETAIL_OPEN(title)} className="text-left font-medium text-stone-900 hover:underline dark:text-stone-100">
					{title}
				</button>
				<div className="text-xs text-stone-600 dark:text-stone-300">{findingSummary(finding)}</div>
				{change ? <div className="mt-0.5 text-[11px] text-sky-700 dark:text-sky-400">{m.BEHAVIOR_CHANGE_KIND_LABELS[change.kind]}</div> : null}
			</TableCell>
			<TableCell>{finding.entity || m.BEHAVIOR_NO_APP}</TableCell>
			<TableCell className="whitespace-nowrap">{finding.signal === "log_pattern" ? m.BEHAVIOR_SIGNAL_LABELS.log_pattern : signalLabel(finding.signal, finding.dimension)}</TableCell>
			<TableCell>
				<Sparkline values={finding.evidence.recent ?? []} />
			</TableCell>
			<TableCell className="whitespace-nowrap tabular-nums text-xs">{new Date(finding.lastSeenAt).toLocaleString()}</TableCell>
			<TableCell className="whitespace-nowrap text-xs">{m.BEHAVIOR_STATUS_LABELS[finding.status]}</TableCell>
			<TableCell className="whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
				{canManage ? <FindingActions finding={finding} onChange={onChange} /> : null}
			</TableCell>
		</TableRow>
	);
}

export default function BehaviorPage() {
	const m = getMessage();
	const params = useSearchParams();
	const highlighted = params?.get("finding") ?? "";
	const project = useRootStore(getCurrentProject);
	const environment = useRootStore(getCurrentProjectEnvironment);
	// Whose data it is: a project or environment switch reloads.
	const scopeKey = `${project?.id ?? ""}\u0000${environment ?? ""}`;
	const [status, setStatus] = useState<StatusFilter>("active");
	const findings = useLoad<FindingsData>(`/api/telemetry/behavior/findings?status=${status}`, scopeKey);
	const settings = useLoad<SettingsData>("/api/telemetry/behavior/settings", scopeKey);
	const [actionError, setActionError] = useState<string | null>(null);
	// The finding in the side panel; a link with ?finding= opens it.
	const [openId, setOpenId] = useState<string | null>(highlighted || null);

	const changeStatus = async (id: string, next: BehaviorStatus) => {
		setActionError(null);
		try {
			await request(`/api/telemetry/behavior/findings/${encodeURIComponent(id)}`, { method: "PATCH", body: JSON.stringify({ status: next }) });
			findings.reload();
		} catch (err) {
			setActionError(err instanceof Error ? err.message : String(err));
		}
	};

	const data = findings.data;
	let body: React.ReactNode;
	if (findings.status === "error" && !data) {
		body = (
			<div role="alert" className="flex flex-col items-start gap-2 rounded-md border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900 dark:bg-rose-950/40 dark:text-rose-200">
				<span className="flex items-center gap-2 font-medium">
					<AlertTriangle className="h-4 w-4" aria-hidden />
					{m.BEHAVIOR_ERROR_TITLE}
				</span>
				<span>{findings.error}</span>
				<Button size="sm" variant="outline" onClick={findings.reload}>
					{m.BEHAVIOR_RETRY}
				</Button>
			</div>
		);
	} else if (!data) {
		body = (
			<div role="status" className={`flex items-center gap-2 ${MUTED}`}>
				<Loader2 className="h-4 w-4 animate-spin" aria-hidden />
				{m.BEHAVIOR_LOADING}
			</div>
		);
	} else if (!data.findings.length) {
		body = (
			<div className="flex flex-col gap-1" data-testid="behavior-empty">
				<p className="text-sm text-stone-700 dark:text-stone-200">{data.enabled ? m.BEHAVIOR_EMPTY_TITLE : m.BEHAVIOR_DISABLED_TITLE}</p>
				<p className={MUTED}>{data.enabled ? m.BEHAVIOR_EMPTY_BODY : m.BEHAVIOR_DISABLED_BODY}</p>
			</div>
		);
	} else {
		body = (
			<div className="overflow-x-auto rounded-md border border-stone-200 dark:border-stone-800">
				<Table className="text-sm">
					<TableHeader>
						<TableRow>
							<TableHead>{m.BEHAVIOR_COL_SEVERITY}</TableHead>
							<TableHead>{m.BEHAVIOR_COL_FINDING}</TableHead>
							<TableHead>{m.BEHAVIOR_COL_APP}</TableHead>
							<TableHead>{m.BEHAVIOR_COL_SIGNAL}</TableHead>
							<TableHead>{m.BEHAVIOR_COL_RECENT}</TableHead>
							<TableHead>{m.BEHAVIOR_COL_LAST_SEEN}</TableHead>
							<TableHead>{m.BEHAVIOR_COL_STATUS}</TableHead>
							<TableHead>
								<span className="sr-only">{m.BEHAVIOR_COL_ACTIONS}</span>
							</TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{data.findings.map((f) => (
							<FindingRow key={f.id} finding={f} canManage={data.canManage} onChange={changeStatus} highlighted={f.id === highlighted} onOpen={setOpenId} />
						))}
					</TableBody>
				</Table>
			</div>
		);
	}

	const openFinding = data?.findings.find((f) => f.id === openId) ?? null;

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FindingDetail
				finding={openFinding}
				onClose={() => setOpenId(null)}
				severityBadge={openFinding ? <BehaviorSeverityBadge severity={openFinding.severity} /> : null}
				actions={openFinding && data?.canManage ? <FindingActions finding={openFinding} onChange={changeStatus} /> : null}
			/>
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_TELEMETRY}
				title={m.BEHAVIOR_TITLE}
				description={m.BEHAVIOR_DESCRIPTION}
				icon={<ScanEye className="h-4 w-4" />}
				actions={
					<div className="flex items-center gap-2">
						{/* SHIELD: behavior learning — what the engine learned per app, route, client and agent. */}
						<Button size="sm" variant="outline" asChild>
							<Link href="/telemetry/behavior/learned">{m.LB_OPEN}</Link>
						</Button>
						<select aria-label={m.BEHAVIOR_FILTER_STATUS} className={cn(SELECT_CLASSES, "w-40")} value={status} onChange={(e) => setStatus(e.target.value as StatusFilter)}>
							{STATUS_FILTERS.map((s) => (
								<option key={s} value={s}>
									{m.BEHAVIOR_STATUS_FILTER_LABELS[s]}
								</option>
							))}
						</select>
						<Button size="sm" variant="outline" onClick={findings.reload} disabled={findings.status === "loading"}>
							<RefreshCw className="mr-1 h-3.5 w-3.5" aria-hidden />
							{m.BEHAVIOR_REFRESH}
						</Button>
					</div>
				}
			/>
			<section className="min-h-0 flex-1 space-y-4 overflow-auto bg-white p-4 dark:bg-stone-950">
				<Panel title={m.BEHAVIOR_SETTINGS_TITLE}>
					<SettingsPanel load={settings} />
				</Panel>
				<Panel title={m.BEHAVIOR_FINDINGS_TITLE}>
					<div className="flex flex-col gap-2">
						{actionError ? <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{actionError}</p> : null}
						{findings.status === "error" && data ? <p className="text-xs text-rose-700 dark:text-rose-300">{findings.error}</p> : null}
						{body}
						{data && !data.securityVisible ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.BEHAVIOR_SECURITY_HIDDEN}</p> : null}
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.BEHAVIOR_METHOD_NOTE}</p>
					</div>
				</Panel>
				{/* SHIELD: seasonal forecasting. */}
				<Panel title={m.FORECAST_TITLE}>
					<ForecastPanel scopeKey={scopeKey} initialApp={params?.get("app") ?? ""} initialSignal={params?.get("signal") ?? undefined} />
				</Panel>
			</section>
		</div>
	);
}
