"use client";

/**
 * SHIELD: Compliance → EU AI Act.
 *
 * Regulation (EU) 2024/1689 in this environment: every Article that binds an
 * organisation building or using AI, grouped by chapter, with its status as
 * Compliance → Controls evaluates it; the organisation's roles; each AI
 * system's classification and Art. 50 checklist; the Art. 73 serious incident
 * register; and the Art. 4 AI literacy records. The server checks every
 * permission; a role without one sees the page and no form. Evidence, not
 * legal advice or a conformity assessment.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { ChevronDown, ChevronRight, Download, ExternalLink, Info, Lock, Pencil } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, Tile, ValueTile } from "@/components/(playground)/compliance/parts";
import { SoaDialog } from "@/components/(playground)/compliance/statement-of-applicability";
import { EuSystems } from "@/components/(playground)/compliance/eu-ai-act-systems";
import { EuIncidents, EuLiteracy } from "@/components/(playground)/compliance/eu-ai-act-registers";
import getMessage from "@/constants/messages";
import { CHAPTERS, type Chapter } from "@/lib/platform/governance/eu-ai-act/obligations";
import type { ObligationRow } from "@/lib/platform/governance/eu-ai-act/statement";
import { EU_AI_ACT_SOURCE, EU_ROLES, OBLIGATION_STATUSES, type EuProfile, type EuRole, type ObligationStatus } from "@/lib/platform/governance/eu-ai-act/types";
import type { EuOverview } from "@/lib/platform/governance/eu-ai-act";
import { DEFAULT_PERIOD, PERIODS, type PeriodId } from "@/lib/platform/governance/controls/types";
// SHIELD: log retention — the EU AI Act logs preset.
import { EU_LOG_RETENTION_CHECK_ID, LOG_RETENTION_PRESET_HREF, suggestsEuLogRetentionPreset } from "@/lib/platform/retention/log-retention";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime, formatDay } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type Overview = EuOverview & { canManage: boolean; canManageIncidents: boolean };

export const EU_TABS = ["obligations", "profile", "systems", "incidents", "literacy"] as const;
export type EuTab = (typeof EU_TABS)[number];
const ALL = "__all__";

const STATUS_TONE: Record<ObligationStatus, string> = {
	met: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300",
	attested: "bg-teal-50 text-teal-700 dark:bg-teal-950/50 dark:text-teal-300",
	partial: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
	gap: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300",
	no_evidence: "bg-orange-50 text-orange-700 dark:bg-orange-950/50 dark:text-orange-300",
	not_applicable: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
};

export function ObligationBadge({ status }: { status: ObligationStatus }) {
	const m = getMessage();
	return (
		<span className={`inline-flex w-fit whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium ${STATUS_TONE[status]}`}>{m.EU_STATUS_LABELS[status] || status}</span>
	);
}

/** A tab strip in the page's own style. */
export function Tabs<T extends string>({ tabs, value, onChange, label, labels }: { tabs: readonly T[]; value: T; onChange: (t: T) => void; label: string; labels: Record<string, string> }) {
	return (
		<div role="tablist" aria-label={label} className="flex flex-wrap gap-1 rounded-lg border border-stone-200 bg-white p-1 dark:border-stone-800 dark:bg-stone-900">
			{tabs.map((t) => (
				<button
					key={t}
					type="button"
					role="tab"
					aria-selected={value === t}
					onClick={() => onChange(t)}
					className={`rounded-md px-2.5 py-1 text-xs font-medium ${
						value === t ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "text-stone-600 hover:bg-stone-100 dark:text-stone-300 dark:hover:bg-stone-800"
					}`}
				>
					{labels[t] || t}
				</button>
			))}
		</div>
	);
}

async function downloadStatement(period: PeriodId) {
	const m = getMessage();
	try {
		const response = await fetch(`/api/governance/eu-ai-act/export?period=${encodeURIComponent(period)}`, { headers: getRequestHeaders() });
		if (!response.ok) throw new Error(String(response.status));
		const blob = await response.blob();
		const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || "shield360-eu-ai-act.json";
		const href = URL.createObjectURL(blob);
		const anchor = document.createElement("a");
		anchor.href = href;
		anchor.download = name;
		anchor.click();
		URL.revokeObjectURL(href);
	} catch {
		toast.error(m.EU_EXPORT_FAILED, { id: "eu-export" });
	}
}

function ObligationItem({ row, onEdit, canManage }: { row: ObligationRow; onEdit: () => void; canManage: boolean }) {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	const Chevron = open ? ChevronDown : ChevronRight;
	return (
		<li className="border-b border-stone-100 last:border-0 dark:border-stone-800/60">
			<div className="flex items-start gap-2 py-2.5">
				<button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={m.EU_TOGGLE_CHECKS(row.controlId)} className="mt-0.5 text-stone-400 dark:text-stone-500">
					<Chevron className="h-4 w-4" />
				</button>
				<span className="w-14 shrink-0 font-mono text-xs leading-5 text-stone-500 dark:text-stone-400">{row.controlId.replace("Art.", "Art. ")}</span>
				<span className="flex min-w-0 flex-1 flex-col gap-0.5">
					<span className="text-sm font-medium text-stone-900 dark:text-stone-100">{row.title}</span>
					<span className="flex flex-wrap gap-x-3 text-xs text-stone-500 dark:text-stone-400">
						<span>{m.EU_ROLES_LINE(row.roles.map((r) => m.EU_ROLE_LABELS[r] || r).join(", "))}</span>
						{row.appliesFrom ? <span>{m.EU_APPLIES_FROM(formatDay(row.appliesFrom))}</span> : null}
						<span>{row.attestedOnly ? m.SOA_EVIDENCE_ATTESTED : m.EU_OBSERVED_CHECKS(row.observedChecks)}</span>
					</span>
					{row.status === "not_applicable" && row.notApplicableReason ? <span className="text-xs text-stone-500 dark:text-stone-400">{row.notApplicableReason}</span> : null}
					{row.status !== "not_applicable" && row.derived?.applicable !== false && row.derived?.reason ? (
						<span className="text-xs text-stone-500 dark:text-stone-400">{row.derived.reason}</span>
					) : null}
				</span>
				<ObligationBadge status={row.status} />
				<Button size="sm" variant="ghost" className="h-7 px-2" onClick={onEdit} aria-label={m.SOA_EDIT_LABEL(row.controlId)}>
					{canManage ? <Pencil className="h-3.5 w-3.5" /> : <Lock className="h-3.5 w-3.5" />}
				</Button>
			</div>
			{open ? (
				<ul className="mb-2 ml-7 rounded-md bg-stone-50 px-3 dark:bg-stone-950/40">
					{row.checks.map((c) => (
						<li key={c.id} className="flex flex-col gap-0.5 border-b border-stone-100 py-2 last:border-0 dark:border-stone-800/60">
							<span className="flex items-center gap-2">
								<span className="text-xs font-medium text-stone-900 dark:text-stone-100">{m.CONTROLS_CHECK_TITLES[c.id] || c.id}</span>
								<span className="text-xs text-stone-500 dark:text-stone-400">{m.CONTROLS_STATUS_LABELS[c.status] || c.status}</span>
							</span>
							<span className="text-xs text-stone-600 dark:text-stone-300">{c.reason}</span>
							{c.id === EU_LOG_RETENTION_CHECK_ID && c.status === "gap" ? (
								<Link href={LOG_RETENTION_PRESET_HREF} className="w-fit text-xs text-sky-700 hover:underline dark:text-sky-400">
									{m.EU_LOG_RETENTION_CHECK_LINK}
								</Link>
							) : null}
						</li>
					))}
				</ul>
			) : null}
		</li>
	);
}

function LogRetentionCallout() {
	const m = getMessage();
	return (
		<div role="note" className="flex flex-col gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">
			<p className="font-medium">{m.EU_LOG_RETENTION_CALLOUT_TITLE}</p>
			<p>{m.EU_LOG_RETENTION_CALLOUT_BODY}</p>
			<Button asChild size="sm" className="w-fit">
				<Link href={LOG_RETENTION_PRESET_HREF}>{m.EU_LOG_RETENTION_CALLOUT_ACTION}</Link>
			</Button>
		</div>
	);
}

function Obligations({ data, onSaved, period }: { data: Overview; onSaved: () => void; period: PeriodId }) {
	const m = getMessage();
	const [chapter, setChapter] = useState<Chapter | "">("");
	const [role, setRole] = useState<EuRole | "">("");
	const [status, setStatus] = useState<ObligationStatus | "">("");
	const [editing, setEditing] = useState<string | null>(null);
	const [exporting, setExporting] = useState(false);
	const s = data.statement.summary;
	const rows = data.statement.obligations.filter((r) => (!chapter || r.chapter === chapter) && (!role || r.roles.includes(role)) && (!status || r.status === status));
	const control = data.controls.find((c) => c.controlId === editing) ?? null;
	// SHIELD: page standard — a status tile shows exactly the obligations it counts: chapter and role cleared.
	const showStatus = (next: ObligationStatus) => () => {
		setStatus(next);
		setChapter("");
		setRole("");
	};
	const onlyStatus = (value: ObligationStatus) => status === value && !chapter && !role;

	return (
		<div className="flex flex-col gap-4">
			{!data.profile.configured ? (
				<p className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">{m.EU_PROFILE_MISSING}</p>
			) : null}
			{suggestsEuLogRetentionPreset(data.profile.roles, data.controls) ? <LogRetentionCallout /> : null}
			<div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-7">
				<ValueTile label={m.EU_TILE_COVERED} value={`${s.coveredPercent}%`} hint={m.EU_TILE_COVERED_HINT(s.covered, s.total)} />
				<Tile onClick={showStatus("met")} pressed={onlyStatus("met")} label={m.EU_STATUS_LABELS.met} value={s.met} tone={s.met ? "text-emerald-600 dark:text-emerald-400" : undefined} />
				<Tile onClick={showStatus("attested")} pressed={onlyStatus("attested")} label={m.EU_STATUS_LABELS.attested} value={s.attested} />
				<Tile onClick={showStatus("partial")} pressed={onlyStatus("partial")} label={m.EU_STATUS_LABELS.partial} value={s.partial} tone={s.partial ? "text-amber-600 dark:text-amber-400" : undefined} />
				<Tile onClick={showStatus("gap")} pressed={onlyStatus("gap")} label={m.EU_STATUS_LABELS.gap} value={s.gap} tone={s.gap ? "text-red-600 dark:text-red-400" : undefined} />
				<Tile onClick={showStatus("no_evidence")} pressed={onlyStatus("no_evidence")} label={m.EU_STATUS_LABELS.no_evidence} value={s.no_evidence} />
				<Tile onClick={showStatus("not_applicable")} pressed={onlyStatus("not_applicable")} label={m.EU_STATUS_LABELS.not_applicable} value={s.not_applicable} />
			</div>
			<Panel
				title={m.EU_OBLIGATIONS_TITLE(s.total)}
				actions={
					<div className="flex flex-wrap items-center gap-2">
						<Select value={chapter || ALL} onValueChange={(v) => setChapter(v === ALL ? "" : (v as Chapter))}>
							<SelectTrigger className="h-8 w-[140px] text-xs" aria-label={m.EU_FILTER_CHAPTER}>
								<SelectValue placeholder={m.EU_FILTER_CHAPTER} />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={ALL}>{m.EU_FILTER_ALL_CHAPTERS}</SelectItem>
								{CHAPTERS.map((c) => (
									<SelectItem key={c} value={c}>
										{m.EU_CHAPTER_LABELS[c]}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Select value={role || ALL} onValueChange={(v) => setRole(v === ALL ? "" : (v as EuRole))}>
							<SelectTrigger className="h-8 w-[140px] text-xs" aria-label={m.EU_FILTER_ROLE}>
								<SelectValue placeholder={m.EU_FILTER_ROLE} />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={ALL}>{m.EU_FILTER_ALL_ROLES}</SelectItem>
								{EU_ROLES.map((r) => (
									<SelectItem key={r} value={r}>
										{m.EU_ROLE_LABELS[r]}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Select value={status || ALL} onValueChange={(v) => setStatus(v === ALL ? "" : (v as ObligationStatus))}>
							<SelectTrigger className="h-8 w-[140px] text-xs" aria-label={m.EU_FILTER_STATUS}>
								<SelectValue placeholder={m.EU_FILTER_STATUS} />
							</SelectTrigger>
							<SelectContent>
								<SelectItem value={ALL}>{m.EU_FILTER_ALL_STATUSES}</SelectItem>
								{OBLIGATION_STATUSES.map((st) => (
									<SelectItem key={st} value={st}>
										{m.EU_STATUS_LABELS[st]}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Button
							size="sm"
							variant="outline"
							disabled={exporting}
							onClick={async () => {
								setExporting(true);
								try {
									await downloadStatement(period);
								} finally {
									setExporting(false);
								}
							}}
						>
							<Download className="mr-1.5 h-3.5 w-3.5" />
							{exporting ? m.CONTROLS_EXPORTING : m.CONTROLS_EXPORT_JSON}
						</Button>
					</div>
				}
			>
				{!rows.length ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.CONTROLS_NO_MATCHES}</p>
				) : (
					<div className="flex flex-col gap-4">
						{CHAPTERS.filter((c) => rows.some((r) => r.chapter === c)).map((c) => (
							<section key={c}>
								<h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-stone-500 dark:text-stone-400">{m.EU_CHAPTER_LABELS[c]}</h3>
								<ul>
									{rows
										.filter((r) => r.chapter === c)
										.map((r) => (
											<ObligationItem key={r.controlId} row={r} canManage={data.canManage} onEdit={() => setEditing(r.controlId)} />
										))}
								</ul>
							</section>
						))}
					</div>
				)}
			</Panel>
			<SoaDialog
				control={control}
				canManage={data.canManage}
				onClose={() => setEditing(null)}
				onSaved={() => {
					setEditing(null);
					onSaved();
				}}
			/>
		</div>
	);
}

function ProfileForm({ profile, canManage, onSaved }: { profile: EuProfile; canManage: boolean; onSaved: () => void }) {
	const m = getMessage();
	const [form, setForm] = useState(profile);
	const { fireRequest, isLoading } = useFetchWrapper<{ profile: EuProfile }>();
	useEffect(() => setForm(profile), [profile]);
	const toggleRole = (r: EuRole, on: boolean) => setForm((f) => ({ ...f, roles: on ? [...f.roles, r] : f.roles.filter((x) => x !== r) }));
	const save = () =>
		fireRequest({
			requestType: "PUT",
			url: "/api/governance/eu-ai-act/profile",
			responseDataKey: "data",
			body: JSON.stringify({ roles: form.roles, publicBody: form.publicBody, outsideEu: form.outsideEu, gpaiSystemicRisk: form.gpaiSystemicRisk }),
			successCb: () => {
				toast.success(m.EU_PROFILE_SAVED, { id: "eu-profile" });
				onSaved();
			},
			failureCb: (err?: string) => toast.error(err || m.EU_SAVE_FAILED, { id: "eu-profile" }),
		});
	const flag = (key: "publicBody" | "outsideEu" | "gpaiSystemicRisk", label: string, hint: string) => (
		<div className="flex items-start gap-2">
			<Checkbox id={`eu-${key}`} checked={form[key]} disabled={!canManage} onCheckedChange={(v) => setForm((f) => ({ ...f, [key]: v === true }))} />
			<div className="flex flex-col">
				<Label htmlFor={`eu-${key}`} className="text-sm text-stone-800 dark:text-stone-200">
					{label}
				</Label>
				<span className="text-xs text-stone-500 dark:text-stone-400">{hint}</span>
			</div>
		</div>
	);
	return (
		<Panel title={m.EU_PROFILE_TITLE}>
			<div className="flex max-w-2xl flex-col gap-4">
				<p className="text-sm text-stone-600 dark:text-stone-300">{m.EU_PROFILE_INTRO}</p>
				{!canManage ? (
					<p className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
						<Lock className="h-3.5 w-3.5" />
						{m.EU_READ_ONLY}
					</p>
				) : null}
				<fieldset className="flex flex-col gap-2">
					<legend className="mb-1 text-xs font-medium text-stone-700 dark:text-stone-300">{m.EU_PROFILE_ROLES}</legend>
					{EU_ROLES.map((r) => (
						<div key={r} className="flex items-start gap-2">
							<Checkbox id={`eu-role-${r}`} checked={form.roles.includes(r)} disabled={!canManage} onCheckedChange={(v) => toggleRole(r, v === true)} />
							<div className="flex flex-col">
								<Label htmlFor={`eu-role-${r}`} className="text-sm text-stone-800 dark:text-stone-200">
									{m.EU_ROLE_LABELS[r]}
								</Label>
								<span className="text-xs text-stone-500 dark:text-stone-400">{m.EU_ROLE_HINTS[r]}</span>
							</div>
						</div>
					))}
				</fieldset>
				{flag("publicBody", m.EU_PROFILE_PUBLIC_BODY, m.EU_PROFILE_PUBLIC_BODY_HINT)}
				{flag("outsideEu", m.EU_PROFILE_OUTSIDE_EU, m.EU_PROFILE_OUTSIDE_EU_HINT)}
				{flag("gpaiSystemicRisk", m.EU_PROFILE_SYSTEMIC, m.EU_PROFILE_SYSTEMIC_HINT)}
				<div>
					<Button size="sm" disabled={!canManage || isLoading} onClick={save}>
						{isLoading ? m.EU_SAVING : m.SOA_SAVE}
					</Button>
				</div>
				{profile.updatedAt ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.EU_PROFILE_UPDATED(formatDateTime(profile.updatedAt))}</p> : null}
			</div>
		</Panel>
	);
}

export default function EuAiAct() {
	const m = getMessage();
	const searchParams = useSearchParams();
	const pingStatus = useRootStore(getPingStatus);
	const projectId = useRootStore(getCurrentProject)?.id;
	const environment = useRootStore(getCurrentProjectEnvironment);
	const { data, error, fireRequest, isFetched, isLoading, reset } = useFetchWrapper<Overview>();
	const [tab, setTab] = useState<EuTab>(() => {
		const t = searchParams.get("tab") || "";
		return (EU_TABS as readonly string[]).includes(t) ? (t as EuTab) : "obligations";
	});
	const [period, setPeriod] = useState<PeriodId>(DEFAULT_PERIOD);

	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: `/api/governance/eu-ai-act?period=${encodeURIComponent(period)}`, responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [period]);

	// A different project or environment never shows the previous one's records, even for a moment.
	useEffect(() => {
		reset();
	}, [reset, projectId, environment]);
	useEffect(() => {
		if (pingStatus !== "success") return;
		load();
	}, [load, pingStatus, projectId, environment]);

	const overview = data as Overview | null;
	const tabLabels = useMemo(() => m.EU_TAB_LABELS, [m]);

	if (pingStatus !== "success" || (!isFetched && isLoading) || (!overview && !error)) return <IntermediateState type="loading" />;
	if (error && !overview) {
		return (
			<div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
				<p>{typeof error === "string" ? error : m.EU_LOAD_FAILED}</p>
				<Button size="sm" variant="outline" className="mt-2" onClick={load}>
					{m.CONTROLS_RETRY}
				</Button>
			</div>
		);
	}
	if (!overview) return <IntermediateState type="loading" />;

	return (
		<div className="flex flex-col gap-4">
			<div className="flex items-start gap-2 rounded-lg border border-stone-200 bg-stone-50 p-3 text-sm text-stone-700 dark:border-stone-800 dark:bg-stone-900/60 dark:text-stone-300">
				<Info className="mt-0.5 h-4 w-4 shrink-0 text-stone-500 dark:text-stone-400" />
				<div className="flex flex-col gap-1">
					<p>{overview.statement.disclaimer}</p>
					<a href={EU_AI_ACT_SOURCE.url} target="_blank" rel="noreferrer noopener" className="inline-flex w-fit items-center gap-1 text-xs text-sky-700 hover:underline dark:text-sky-400">
						{m.EU_SOURCE_LINK(EU_AI_ACT_SOURCE.citation)}
						<ExternalLink className="h-3 w-3" />
					</a>
				</div>
			</div>
			<div className="flex flex-wrap items-center gap-2">
				<Tabs tabs={EU_TABS} value={tab} onChange={setTab} label={m.EU_TABS_LABEL} labels={tabLabels} />
				<Select value={period} onValueChange={(v) => setPeriod(v as PeriodId)}>
					<SelectTrigger className="h-8 w-[150px] text-xs" aria-label={m.CONTROLS_PERIOD_SELECT}>
						<SelectValue placeholder={m.CONTROLS_PERIOD_SELECT} />
					</SelectTrigger>
					<SelectContent>
						{PERIODS.map((p) => (
							<SelectItem key={p} value={p}>
								{m.CONTROLS_PERIOD_LABELS[p]}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
				<Link href="/compliance/controls?framework=eu_ai_act&view=applicability" className="text-xs text-sky-700 hover:underline dark:text-sky-400">
					{m.EU_OPEN_CONTROLS}
				</Link>
				{isLoading ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.CONTROLS_REFRESHING}</span> : null}
			</div>
			{!overview.available ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.EU_RECORDS_UNAVAILABLE}</p> : null}
			{overview.unavailable.length ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.CONTROLS_SOURCES_UNAVAILABLE(overview.unavailable.join(", "))}</p> : null}

			{tab === "obligations" ? <Obligations data={overview} onSaved={load} period={period} /> : null}
			{tab === "profile" ? <ProfileForm profile={overview.profile} canManage={overview.canManage} onSaved={load} /> : null}
			{tab === "systems" ? <EuSystems systems={overview.systems} canManage={overview.canManage} onSaved={load} /> : null}
			{tab === "incidents" ? <EuIncidents systems={overview.systems} canManage={overview.canManageIncidents} reloadKey={`${projectId || ""}:${environment || ""}`} onChanged={load} /> : null}
			{tab === "literacy" ? <EuLiteracy reloadKey={`${projectId || ""}:${environment || ""}`} onChanged={load} /> : null}

			<p className="text-xs text-stone-500 dark:text-stone-400">{m.EU_GENERATED(formatDateTime(overview.statement.generatedAt), overview.statement.packVersion)}</p>
		</div>
	);
}
