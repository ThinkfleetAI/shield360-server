"use client";

/**
 * SHIELD: Compliance → Apps — compliance per app.
 *
 * Without an app: the apps in the current environment (applications and
 * agents that send traces). With one (`?asset=`): its inventory record, EU AI
 * Act classification and obligations, impact assessment, approved-model
 * compliance of its calls, evaluation coverage, guard and injection counts,
 * the retention in effect, open findings, and the control status computed for
 * the app, each check labelled App or Organization-wide. The route looks the
 * app up in the environment's own inventory and enforces the permission.
 */

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, FileArchive, Info } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import { ControlStatusBadge } from "@/components/(playground)/compliance/controls";
import getMessage from "@/constants/messages";
import { useModuleAccess } from "@/features/module-access";
import { DEFAULT_PERIOD, PERIODS, type PeriodId } from "@/lib/platform/governance/controls/types";
import { historyRangeForPeriod } from "@/lib/platform/governance/controls/history-model";
import type { AppListRow } from "@/lib/platform/governance/app-compliance/apps";
import type { AppComplianceView } from "@/lib/platform/governance/app-compliance/types";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type AppList = { apps: AppListRow[]; lookbackDays: number; unavailable: string[] };

const day = (value: string | null | undefined) => (value ? formatDateTime(value, { dateStyle: "medium" }) : "—");
const appHref = (key: string) => `/compliance/apps?asset=${encodeURIComponent(key)}`;
const MUTED = "text-xs text-stone-500 dark:text-stone-400";
const CHIP = "inline-flex w-fit whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium";
const CHIP_TONE = {
	ok: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300",
	warn: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
	bad: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300",
	muted: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
} as const;

function Chip({ tone, children }: { tone: keyof typeof CHIP_TONE; children: React.ReactNode }) {
	return <span className={`${CHIP} ${CHIP_TONE[tone]}`}>{children}</span>;
}

function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
	const m = getMessage();
	return (
		<div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
			<p>{message}</p>
			<Button size="sm" variant="outline" className="mt-2" onClick={onRetry}>
				{m.APP_COMPLIANCE_RETRY}
			</Button>
		</div>
	);
}

/** Reloads when the project or environment changes, as the apps are theirs. */
function useEnvironmentLoad(load: () => void) {
	const pingStatus = useRootStore(getPingStatus);
	const projectId = useRootStore(getCurrentProject)?.id;
	const environment = useRootStore(getCurrentProjectEnvironment);
	useEffect(() => {
		if (pingStatus !== "success") return;
		load();
	}, [load, pingStatus, projectId, environment]);
	return pingStatus;
}

// ---------------------------------------------------------------- the list

function AppsList() {
	const m = getMessage();
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<AppList>();
	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: "/api/governance/apps", responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	const pingStatus = useEnvironmentLoad(load);
	const list = data as AppList | undefined;

	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error && !list) return <LoadError message={typeof error === "string" ? error : m.APP_COMPLIANCE_LIST_FAILED} onRetry={load} />;
	if (!list) return <IntermediateState type="loading" />;
	if (!list.apps.length) {
		return (
			<div className="rounded-lg border border-dashed border-stone-300 p-6 text-center dark:border-stone-700">
				<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.APP_COMPLIANCE_EMPTY_TITLE}</h2>
				<p className={`mx-auto mt-1 max-w-xl ${MUTED}`}>{m.APP_COMPLIANCE_EMPTY}</p>
			</div>
		);
	}
	const c = m.APP_COMPLIANCE_COLUMNS;
	return (
		<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
			<table className="w-full text-sm">
				<thead className="border-b border-stone-200 text-left text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
					<tr>
						{[c.name, c.service, c.type, c.status, c.owner, c.risk, c.lastSeen].map((h) => (
							<th key={h} className="px-3 py-2 font-medium">
								{h}
							</th>
						))}
					</tr>
				</thead>
				<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
					{list.apps.map((a) => (
						<tr key={a.key} className="text-stone-800 dark:text-stone-200">
							<td className="px-3 py-2">
								<Link href={appHref(a.key)} className="font-medium hover:underline">
									{a.name}
								</Link>
								{!a.active ? <div className={MUTED}>{m.APP_COMPLIANCE_INACTIVE}</div> : null}
							</td>
							<td className="px-3 py-2 font-mono text-xs">{a.serviceName}</td>
							<td className="px-3 py-2">{m.INVENTORY_TYPE_LABELS[a.type] || a.type}</td>
							<td className="px-3 py-2">{m.INVENTORY_STATUS_LABELS[a.status] || a.status}</td>
							<td className="px-3 py-2">{a.owner || <span className={MUTED}>{m.APP_COMPLIANCE_UNASSIGNED}</span>}</td>
							<td className="px-3 py-2">{a.riskTier ? m.NAIC_TIER_LABELS[a.riskTier] || a.riskTier : "—"}</td>
							<td className="px-3 py-2">{day(a.lastSeen)}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

// ---------------------------------------------------------------- one app

async function downloadAppPackage(asset: string, framework: string): Promise<{ signed: boolean } | { err: string }> {
	const m = getMessage();
	const { from, to } = historyRangeForPeriod("90d");
	const params = new URLSearchParams({ asset, framework, from, to });
	const response = await fetch(`/api/governance/evidence-package?${params.toString()}`, { headers: getRequestHeaders() });
	if (!response.ok) {
		const body = (await response.json().catch(() => null)) as { err?: string } | null;
		return { err: body?.err || m.EVIDENCE_FAILED };
	}
	const blob = await response.blob();
	const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || "shield360-evidence.zip";
	const href = URL.createObjectURL(blob);
	const anchor = document.createElement("a");
	anchor.href = href;
	anchor.download = name;
	anchor.click();
	URL.revokeObjectURL(href);
	return { signed: response.headers.get("X-Shield360-Evidence-Signed") === "true" };
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<div>
			<dt className={MUTED}>{label}</dt>
			<dd className="mt-0.5 text-sm text-stone-900 dark:text-stone-100">{children}</dd>
		</div>
	);
}

function RecordPanel({ view }: { view: AppComplianceView }) {
	const m = getMessage();
	const a = view.app;
	const f = m.APP_COMPLIANCE_RECORD_FIELDS;
	const tier = a.aiSystem?.effectiveRisk;
	return (
		<Panel
			title={m.APP_COMPLIANCE_RECORD_TITLE}
			actions={
				<Link href={`/compliance/ai-inventory/asset?key=${encodeURIComponent(a.key)}`} className="text-xs text-sky-700 hover:underline dark:text-sky-300">
					{m.APP_COMPLIANCE_OPEN_IN_INVENTORY}
				</Link>
			}
		>
			<dl className="grid grid-cols-2 gap-3 md:grid-cols-3">
				<Field label={f.owner}>{a.owner || m.APP_COMPLIANCE_UNASSIGNED}</Field>
				<Field label={f.businessOwner}>{a.businessOwner || "—"}</Field>
				<Field label={f.status}>{m.INVENTORY_STATUS_LABELS[a.status] || a.status}</Field>
				<Field label={f.decisionExpires}>{a.decisionExpired ? m.APP_COMPLIANCE_DECISION_EXPIRED : day(a.decisionExpiresAt)}</Field>
				<Field label={f.riskRating}>{a.riskRating ? m.INVENTORY_RISK_LABELS[a.riskRating] || a.riskRating : "—"}</Field>
				<Field label={f.riskTier}>{tier ? m.NAIC_TIER_LABELS[tier] || tier : "—"}</Field>
				<Field label={f.reviewed}>{day(a.reviewedAt)}</Field>
				<Field label={f.lastSeen}>{day(a.lastSeen)}</Field>
				<Field label={f.purpose}>{a.purpose || "—"}</Field>
			</dl>
		</Panel>
	);
}

function EuPanel({ view }: { view: AppComplianceView }) {
	const m = getMessage();
	const eu = view.euAiAct;
	if (!eu) return null;
	return (
		<Panel
			title={m.APP_COMPLIANCE_EU_TITLE}
			actions={
				<Link href="/compliance/eu-ai-act" className="text-xs text-sky-700 hover:underline dark:text-sky-300">
					{m.APP_COMPLIANCE_EU_OPEN}
				</Link>
			}
		>
			<div className="flex flex-col gap-3 text-sm">
				{!eu.profileConfigured ? <p className={MUTED}>{m.APP_COMPLIANCE_EU_NO_PROFILE}</p> : null}
				{!eu.classified ? (
					<p className={MUTED}>{m.APP_COMPLIANCE_EU_UNCLASSIFIED}</p>
				) : (
					<dl className="grid grid-cols-2 gap-3 md:grid-cols-3">
						<Field label={m.APP_COMPLIANCE_EU_CLASS}>{m.EU_RISK_CLASS_LABELS[eu.riskClass] || eu.riskClass}</Field>
						<Field label={m.APP_COMPLIANCE_EU_ROLE}>{m.EU_SYSTEM_ROLE_LABELS[eu.systemRole] || eu.systemRole}</Field>
						<Field label={m.APP_COMPLIANCE_EU_AREA}>{eu.annexIiiArea ? m.EU_ANNEX_III_LABELS[eu.annexIiiArea] || eu.annexIiiArea : "—"}</Field>
					</dl>
				)}
				{eu.obligations.length ? (
					<div>
						<p className="font-medium text-stone-900 dark:text-stone-100">{m.APP_COMPLIANCE_EU_OBLIGATIONS(eu.obligations.length)}</p>
						<ul className="mt-1 flex flex-col gap-1">
							{eu.obligations.map((o) => (
								<li key={o.id} className="text-stone-700 dark:text-stone-300">
									<span className="font-mono text-xs">{o.id}</span> {o.title}
									<span className={`ml-1 ${MUTED}`}>{o.reason}</span>
								</li>
							))}
						</ul>
					</div>
				) : null}
				{eu.undecided ? <p className={MUTED}>{m.APP_COMPLIANCE_EU_UNDECIDED(eu.undecided)}</p> : null}
			</div>
		</Panel>
	);
}

function ImpactPanel({ view }: { view: AppComplianceView }) {
	const m = getMessage();
	const impact = view.impact;
	if (!impact) return null;
	const tone = impact.coverage === "assessed" ? "ok" : impact.coverage === "overdue" ? "warn" : impact.coverage === "missing" ? "bad" : "muted";
	return (
		<Panel
			title={m.APP_COMPLIANCE_IMPACT_TITLE}
			actions={
				<Link href="/compliance/impact-assessments" className="text-xs text-sky-700 hover:underline dark:text-sky-300">
					{m.APP_COMPLIANCE_IMPACT_OPEN}
				</Link>
			}
		>
			<div className="flex flex-col gap-2 text-sm">
				{impact.coverage ? <Chip tone={tone}>{m.APP_COMPLIANCE_IMPACT_LABELS[impact.coverage]}</Chip> : <p className={MUTED}>{m.APP_COMPLIANCE_IMPACT_OUT_OF_SCOPE}</p>}
				{impact.row?.current ? (
					<p className="text-stone-700 dark:text-stone-300">
						{m.APP_COMPLIANCE_IMPACT_VERSION(impact.row.current.version, m.IMPACT_STATUS_LABELS.approved)}
						{impact.row.current.nextReviewDate ? <span className={`ml-2 ${MUTED}`}>{m.APP_COMPLIANCE_IMPACT_NEXT_REVIEW(day(impact.row.current.nextReviewDate))}</span> : null}
					</p>
				) : null}
				{impact.row?.open ? <p className="text-stone-700 dark:text-stone-300">{m.APP_COMPLIANCE_IMPACT_VERSION(impact.row.open.version, m.IMPACT_STATUS_LABELS[impact.row.open.status] || impact.row.open.status)}</p> : null}
			</div>
		</Panel>
	);
}

function ModelsPanel({ view }: { view: AppComplianceView }) {
	const m = getMessage();
	const models = view.models;
	if (!models) return null;
	const c = m.APP_COMPLIANCE_MODELS_COLUMNS;
	return (
		<Panel title={m.APP_COMPLIANCE_MODELS_TITLE}>
			<div className="flex flex-col gap-2 text-sm">
				{!models.policyEnabled ? <p className={MUTED}>{m.APP_COMPLIANCE_MODELS_POLICY_OFF}</p> : null}
				{models.calls ? <p className="text-stone-700 dark:text-stone-300">{m.APP_COMPLIANCE_MODELS_SUMMARY(models.calls, models.outsideCalls)}</p> : <p className={MUTED}>{m.APP_COMPLIANCE_MODELS_NONE}</p>}
				{models.models.length ? (
					<table className="w-full text-sm">
						<thead className="text-left text-xs text-stone-500 dark:text-stone-400">
							<tr>
								<th className="py-1 font-medium">{c.model}</th>
								<th className="py-1 font-medium">{c.provider}</th>
								<th className="py-1 text-right font-medium">{c.calls}</th>
								<th className="py-1 pl-3 font-medium">{c.approved}</th>
							</tr>
						</thead>
						<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
							{models.models.map((r) => (
								<tr key={`${r.provider}/${r.model}`} className="text-stone-800 dark:text-stone-200">
									<td className="py-1 font-mono text-xs">{r.model}</td>
									<td className="py-1">{r.provider || "—"}</td>
									<td className="py-1 text-right tabular-nums">{r.calls.toLocaleString()}</td>
									<td className="py-1 pl-3">{r.approved ? <Chip tone="ok">{m.APP_COMPLIANCE_MODEL_APPROVED}</Chip> : <Chip tone="bad">{m.APP_COMPLIANCE_MODEL_OUTSIDE}</Chip>}</td>
								</tr>
							))}
						</tbody>
					</table>
				) : null}
			</div>
		</Panel>
	);
}

function EvaluationsPanel({ view }: { view: AppComplianceView }) {
	const m = getMessage();
	const e = view.evaluations;
	if (!e) return null;
	return (
		<Panel title={m.APP_COMPLIANCE_EVALS_TITLE}>
			<div className="flex flex-col gap-2 text-sm">
				<p className="font-medium text-stone-900 dark:text-stone-100">{m.APP_COMPLIANCE_EVALS_COVERAGE(e.evaluated, e.spans)}</p>
				{e.runs ? <p className="text-stone-700 dark:text-stone-300">{m.APP_COMPLIANCE_EVALS_RUNS(e.runs, e.flagged)}</p> : <p className={MUTED}>{m.APP_COMPLIANCE_EVALS_NONE}</p>}
				{e.byType.length ? (
					<ul className="flex flex-wrap gap-1">
						{e.byType.map((t) => (
							<li key={t.evaluation}>
								<Chip tone={t.flagged ? "warn" : "muted"}>
									{t.evaluation} · {t.runs.toLocaleString()}
								</Chip>
							</li>
						))}
					</ul>
				) : null}
			</div>
		</Panel>
	);
}

function GuardPanel({ view }: { view: AppComplianceView }) {
	const m = getMessage();
	const g = view.guard;
	if (!g) return null;
	const categories = Object.entries(g.byCategory).filter(([, c]) => !!c && c.total > 0);
	return (
		<Panel
			title={m.APP_COMPLIANCE_GUARD_TITLE}
			// SHIELD: workspace isolation — Data protection is Security's page; the guard's figures show below.
			actions={null}
		>
			<div className="flex flex-col gap-2 text-sm">
				<p className="text-stone-700 dark:text-stone-300">{m.APP_COMPLIANCE_GUARD_SUMMARY(g.total, g.through)}</p>
				{categories.length ? (
					<div className="grid grid-cols-2 gap-2 md:grid-cols-4">
						{categories.map(([category, c]) => (
							<Tile key={category} label={m.UNIFIED_VIOLATIONS_CATEGORY_LABELS[category] || category} value={c!.total} hint={`${m.UNIFIED_VIOLATIONS_OUTCOME_LABELS.blocked}: ${c!.blocked.toLocaleString()}`} />
						))}
					</div>
				) : null}
				<p className={MUTED}>{m.APP_COMPLIANCE_GUARD_NOTE}</p>
			</div>
		</Panel>
	);
}

function RetentionPanel({ view }: { view: AppComplianceView }) {
	const m = getMessage();
	const r = view.retention;
	if (!r) return null;
	const settings = r.settings as Record<string, boolean> | null;
	return (
		<Panel
			title={m.APP_COMPLIANCE_RETENTION_TITLE}
			actions={
				<Link href="/settings/data-retention" className="text-xs text-sky-700 hover:underline dark:text-sky-300">
					{m.APP_COMPLIANCE_RETENTION_OPEN}
				</Link>
			}
		>
			<div className="flex flex-col gap-2 text-sm">
				{settings ? (
					<dl className="grid grid-cols-2 gap-3 md:grid-cols-3">
						{Object.entries(m.APP_COMPLIANCE_RETENTION_FIELDS).map(([key, label]) => (
							<Field key={key} label={label}>
								{key === "maskPii" ? (settings[key] ? m.APP_COMPLIANCE_YES : m.APP_COMPLIANCE_NO) : settings[key] ? m.APP_COMPLIANCE_STORED : m.APP_COMPLIANCE_NOT_STORED}
							</Field>
						))}
					</dl>
				) : null}
				<p className="text-stone-700 dark:text-stone-300">
					{m.APP_COMPLIANCE_LOG_DAYS(r.logRetentionDays)} · {m.APP_COMPLIANCE_TRACE_DAYS(r.traceRetentionDays)}
				</p>
				<p className={MUTED}>{m.APP_COMPLIANCE_RETENTION_NOTE}</p>
			</div>
		</Panel>
	);
}

function FindingsPanel({ view }: { view: AppComplianceView }) {
	const m = getMessage();
	const f = view.findings;
	if (!f) return null;
	return (
		<Panel title={m.APP_COMPLIANCE_FINDINGS_TITLE}>
			{!f.risks.length && !f.findings.length ? (
				<p className={MUTED}>{m.APP_COMPLIANCE_FINDINGS_NONE}</p>
			) : (
				<div className="flex flex-col gap-3 text-sm">
					<div>
						<p className="font-medium text-stone-900 dark:text-stone-100">{m.APP_COMPLIANCE_RISKS(f.risks.length)}</p>
						<ul className="mt-1 flex flex-col gap-1">
							{f.risks.map((r) => (
								<li key={r.id} className="flex flex-wrap items-center gap-2 text-stone-700 dark:text-stone-300">
									<Link href="/compliance/risk-register" className="hover:underline">
										{r.title}
									</Link>
									<Chip tone={r.level === "critical" || r.level === "high" ? "bad" : "muted"}>{m.RISK_LEVEL_LABELS[r.level] || r.level}</Chip>
									<span className={MUTED}>{m.RISK_STATUS_LABELS[r.status] || r.status}</span>
								</li>
							))}
						</ul>
					</div>
					{f.findings.length ? (
						<div>
							<p className="font-medium text-stone-900 dark:text-stone-100">{m.APP_COMPLIANCE_FINDINGS(f.findings.length)}</p>
							<ul className="mt-1 flex flex-col gap-1">
								{f.findings.map((x) => (
									<li key={x.id} className="flex flex-wrap items-center gap-2 text-stone-700 dark:text-stone-300">
										<Link href="/compliance/findings" className="hover:underline">
											{x.title}
										</Link>
										<Chip tone={x.severity === "critical" || x.severity === "high" ? "bad" : "muted"}>{m.FINDING_SEVERITY_LABELS[x.severity] || x.severity}</Chip>
										<span className={MUTED}>{m.FINDING_STATUS_LABELS[x.status] || x.status}</span>
										{x.overdue ? <Chip tone="warn">{m.APP_COMPLIANCE_OVERDUE}</Chip> : null}
									</li>
								))}
							</ul>
						</div>
					) : null}
				</div>
			)}
		</Panel>
	);
}

function ControlsPanel({ view }: { view: AppComplianceView }) {
	const m = getMessage();
	const report = view.controls;
	if (!report) return null;
	const selected = report.framework;
	const s = selected.summary;
	const shown = selected.controls.filter((c) => c.status !== "not_applicable");
	return (
		<Panel
			title={m.APP_COMPLIANCE_CONTROLS_TITLE}
			actions={
				<Link href={`/compliance/controls?framework=${encodeURIComponent(selected.id)}`} className="text-xs text-sky-700 hover:underline dark:text-sky-300">
					{m.APP_COMPLIANCE_CONTROLS_OPEN}
				</Link>
			}
		>
			<div className="flex flex-col gap-3 text-sm">
				<p className="font-medium text-stone-900 dark:text-stone-100">
					{selected.name}: {m.APP_COMPLIANCE_CONTROLS_SUMMARY(s.met, s.gap, s.no_evidence)}
				</p>
				<p className={MUTED}>{m.APP_COMPLIANCE_CONTROLS_NOTE}</p>
				{report.sdkOnly ? <p className={MUTED}>{m.APP_COMPLIANCE_SDK_ONLY_NOTE}</p> : null}
				<ul className="divide-y divide-stone-100 dark:divide-stone-800">
					{shown.map((c) => (
						<li key={c.id} className="py-2">
							<div className="flex flex-wrap items-center gap-2">
								<ControlStatusBadge status={c.status} />
								<span className="font-mono text-xs text-stone-500 dark:text-stone-400">{c.controlId}</span>
								<span className="text-stone-900 dark:text-stone-100">{c.title}</span>
							</div>
							<ul className="mt-1 flex flex-col gap-1 pl-2">
								{c.checks
									.filter((k) => k.status !== "not_applicable")
									.map((k) => (
										<li key={k.id} className="flex flex-wrap items-start gap-2 text-xs text-stone-600 dark:text-stone-300">
											<ControlStatusBadge status={k.status} />
											{k.scope ? <Chip tone={k.scope === "app" ? "ok" : "muted"}>{m.APP_COMPLIANCE_SCOPE_LABELS[k.scope]}</Chip> : null}
											<span className="min-w-0 flex-1">{k.reason}</span>
										</li>
									))}
							</ul>
						</li>
					))}
				</ul>
			</div>
		</Panel>
	);
}

function AppDetail({ asset }: { asset: string }) {
	const m = getMessage();
	const searchParams = useSearchParams();
	const [period, setPeriod] = useState<PeriodId>(() => {
		const requested = searchParams.get("period") || "";
		return (PERIODS as readonly string[]).includes(requested) ? (requested as PeriodId) : DEFAULT_PERIOD;
	});
	const [framework, setFramework] = useState(() => searchParams.get("framework") || "");
	const [busy, setBusy] = useState(false);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<AppComplianceView>();
	const load = useCallback(() => {
		const params = new URLSearchParams({ asset, period, ...(framework ? { framework } : {}) });
		fireRequest({ requestType: "GET", url: `/api/governance/apps/compliance?${params.toString()}`, responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [asset, period, framework]);
	const pingStatus = useEnvironmentLoad(load);
	const view = data as AppComplianceView | undefined;

	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error && !view) return <LoadError message={typeof error === "string" ? error : m.APP_COMPLIANCE_LOAD_FAILED} onRetry={load} />;
	if (!view) return <IntermediateState type="loading" />;

	const frameworks = view.controls?.frameworks ?? [];
	const selectedFramework = view.controls?.framework.id || framework;
	const download = async () => {
		setBusy(true);
		try {
			const result = await downloadAppPackage(view.app.key, selectedFramework || "iso_42001");
			if ("err" in result) toast.error(result.err, { id: "app-evidence" });
			else toast.success(m.APP_COMPLIANCE_DOWNLOADED(result.signed), { id: "app-evidence" });
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div>
					<Link href="/compliance/apps" className="inline-flex items-center gap-1 text-xs text-sky-700 hover:underline dark:text-sky-300">
						<ArrowLeft className="h-3 w-3" />
						{m.APP_COMPLIANCE_BACK}
					</Link>
					<h2 className="mt-1 text-lg font-semibold text-stone-900 dark:text-stone-100">{view.app.name}</h2>
					<p className={`font-mono ${MUTED}`}>{m.APP_COMPLIANCE_SERVICE(view.app.serviceName)}</p>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					{frameworks.length ? (
						<Select value={selectedFramework} onValueChange={setFramework}>
							<SelectTrigger className="h-8 w-[200px] text-xs" aria-label={m.APP_COMPLIANCE_FRAMEWORK}>
								<SelectValue placeholder={m.APP_COMPLIANCE_FRAMEWORK} />
							</SelectTrigger>
							<SelectContent>
								{frameworks.map((f) => (
									<SelectItem key={f.id} value={f.id}>
										{f.name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					) : null}
					<Select value={period} onValueChange={(v) => setPeriod(v as PeriodId)}>
						<SelectTrigger className="h-8 w-[150px] text-xs" aria-label={m.APP_COMPLIANCE_PERIOD}>
							<SelectValue placeholder={m.APP_COMPLIANCE_PERIOD} />
						</SelectTrigger>
						<SelectContent>
							{PERIODS.map((p) => (
								<SelectItem key={p} value={p}>
									{m.CONTROLS_PERIOD_LABELS[p]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<Button size="sm" variant="outline" onClick={download} disabled={busy} title={m.APP_COMPLIANCE_DOWNLOAD_HINT}>
						<FileArchive className="mr-1.5 h-3.5 w-3.5" />
						{busy ? m.APP_COMPLIANCE_DOWNLOADING : m.APP_COMPLIANCE_DOWNLOAD}
					</Button>
				</div>
			</div>

			{view.unavailable.length ? (
				<div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">
					<Info className="mt-0.5 h-4 w-4 shrink-0" />
					<p>{m.APP_COMPLIANCE_UNAVAILABLE(view.unavailable.map((s) => m.APP_COMPLIANCE_SECTION_LABELS[s] || s).join(", "))}</p>
				</div>
			) : null}

			<RecordPanel view={view} />
			<div className="grid gap-4 lg:grid-cols-2">
				<EuPanel view={view} />
				<ImpactPanel view={view} />
				<ModelsPanel view={view} />
				<EvaluationsPanel view={view} />
				<GuardPanel view={view} />
				<RetentionPanel view={view} />
			</div>
			<FindingsPanel view={view} />
			<ControlsPanel view={view} />
		</div>
	);
}

export default function AppCompliance() {
	const asset = useSearchParams().get("asset") || "";
	const router = useRouter();
	// A malformed key in the address is dropped, as the route would refuse it.
	useEffect(() => {
		if (asset && !asset.startsWith("otel:")) router.replace("/compliance/apps");
	}, [asset, router]);
	return asset.startsWith("otel:") ? <AppDetail key={asset} asset={asset} /> : <AppsList />;
}
