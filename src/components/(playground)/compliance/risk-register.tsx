"use client";

/**
 * SHIELD: Compliance → Risk register.
 *
 * The organisation's AI risks, most of them raised by the risk scan from what
 * Shield360 observed — sensitive data sent anyway, rejected tools still in
 * use, unapproved models, prompt injection, agents holding access they do not
 * use — and the rest entered by hand. Each risk carries its likelihood and
 * impact (score = likelihood × impact), owner, treatment and the evidence it
 * was raised on, and moves as the behaviour behind it does.
 */

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ArrowUpRight, Download, Grid3x3, Lock, Plus, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import { RiskLevelBadge } from "@/components/(playground)/compliance/risk-score";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import { assetHref } from "@/lib/platform/governance/inventory/links";
import { assetDisplayName } from "@/lib/platform/governance/inventory/display";
import { describeKey } from "@/lib/platform/governance/inventory/keys";
import {
	RISK_CATEGORIES,
	RISK_SCALE,
	RISK_STATUSES,
	RISK_TREATMENTS,
	riskLevel,
	riskScore,
	type AiRiskView,
	type RiskHeatMap,
	type RiskLevel,
	type RiskSummary,
} from "@/lib/platform/governance/risk/types";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime, formatDay } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

type Register = {
	generatedAt: string;
	summary: RiskSummary;
	heatMap: RiskHeatMap;
	risks: AiRiskView[];
	owners: string[];
	scoreThreshold: number;
	canManage: boolean;
	/** SHIELD: linked assets' display names by key. */
	assetNames?: Record<string, string>;
};

const ALL = "__all__";

/** SHIELD: a linked asset as people read it: its name, else its kind; the key is on hover. */
function linkedAssetLabel(key: string, names: Record<string, string> | undefined): string {
	const m = getMessage();
	const named = names?.[key] || (["tool", "model", "vendor"].includes(describeKey(key).type) ? assetDisplayName({ key }) : "");
	const type = m.INVENTORY_TYPE_LABELS[describeKey(key).type] || "";
	return named ? `${named}${type ? ` · ${type}` : ""}` : type || key;
}

function LinkedAssets({ keys, names }: { keys: string[]; names?: Record<string, string> }) {
	return (
		<div className="flex flex-wrap gap-2 text-xs" data-testid="risk-linked-assets">
			{keys.map((key) => (
				<Link key={key} href={assetHref(key)} title={key} className="rounded-sm border border-stone-200 px-1.5 py-0.5 text-stone-700 hover:underline dark:border-stone-700 dark:text-stone-300">
					{linkedAssetLabel(key, names)}
				</Link>
			))}
		</div>
	);
}
const NONE = "__none__";
const TOAST_ID = "risk-register";
const FILTER_KEYS = ["status", "category", "level", "source", "owner", "asset", "q", "review"] as const;
type FilterKey = (typeof FILTER_KEYS)[number];
type Filters = Partial<Record<FilterKey, string>>;
const LEVELS: RiskLevel[] = ["critical", "high", "medium", "low"];

const CELL_TONE: Record<RiskLevel, string> = {
	critical: "bg-red-500/80 text-white dark:bg-red-700/80",
	high: "bg-red-200 text-red-900 dark:bg-red-900/60 dark:text-red-100",
	medium: "bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-100",
	low: "bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200",
};

function query(filters: Filters, extra: Record<string, string> = {}) {
	const params = new URLSearchParams();
	for (const key of FILTER_KEYS) if (filters[key]) params.set(key, filters[key]!);
	for (const [k, v] of Object.entries(extra)) params.set(k, v);
	return params.toString();
}

async function download(format: "csv" | "json", filters: Filters) {
	const m = getMessage();
	try {
		const response = await fetch(`/api/governance/risks/export?${query(filters, { format })}`, { headers: getRequestHeaders() });
		if (!response.ok) throw new Error(String(response.status));
		const blob = await response.blob();
		const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || `shield360-ai-risks.${format}`;
		const href = URL.createObjectURL(blob);
		const anchor = document.createElement("a");
		anchor.href = href;
		anchor.download = name;
		anchor.click();
		URL.revokeObjectURL(href);
	} catch {
		toast.error(m.RISK_EXPORT_FAILED, { id: TOAST_ID });
	}
}

function FilterSelect({ label, value, options, onChange }: { label: string; value?: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
	const m = getMessage();
	return (
		<Select value={value || ALL} onValueChange={(v) => onChange(v === ALL ? "" : v)}>
			<SelectTrigger className="h-8 w-[150px] text-xs" aria-label={label}>
				<SelectValue placeholder={label} />
			</SelectTrigger>
			<SelectContent>
				<SelectItem value={ALL}>{m.INVENTORY_FILTER_ALL(label)}</SelectItem>
				{options.map((o) => (
					<SelectItem key={o.value} value={o.value}>
						{o.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

// ---------------------------------------------------------------- heat map

type Cell = { likelihood: number; impact: number };

function HeatMap({ grid, selected, onSelect }: { grid: RiskHeatMap; selected: Cell | null; onSelect: (cell: Cell | null) => void }) {
	const m = getMessage();
	const rows = [...RISK_SCALE].reverse();
	return (
		<div className="flex gap-2">
			<div className="flex w-5 items-center justify-center">
				<span className="-rotate-90 whitespace-nowrap text-xs text-stone-500 dark:text-stone-400">{m.RISK_HEAT_LIKELIHOOD}</span>
			</div>
			<div className="flex-1">
				<div role="grid" aria-label={m.RISK_HEAT_TITLE} className="grid grid-cols-[1.5rem_repeat(5,minmax(0,1fr))] gap-1">
					{rows.map((likelihood) => (
						<div role="row" key={likelihood} className="contents">
							<div className="flex items-center justify-center text-xs tabular-nums text-stone-500 dark:text-stone-400">{likelihood}</div>
							{RISK_SCALE.map((impact) => {
								const count = grid[likelihood - 1]?.[impact - 1] ?? 0;
								const level = riskLevel(riskScore(likelihood, impact));
								const active = selected?.likelihood === likelihood && selected?.impact === impact;
								return (
									<button
										key={impact}
										type="button"
										role="gridcell"
										aria-selected={active}
										aria-label={m.RISK_HEAT_CELL(likelihood, impact, count)}
										onClick={() => onSelect(active ? null : { likelihood, impact })}
										className={`flex h-10 items-center justify-center rounded-sm text-sm font-semibold tabular-nums transition ${CELL_TONE[level]} ${count ? "" : "opacity-40"} ${active ? "ring-2 ring-stone-900 ring-offset-1 dark:ring-stone-100 dark:ring-offset-stone-900" : "hover:ring-1 hover:ring-stone-400"}`}
									>
										{count || ""}
									</button>
								);
							})}
						</div>
					))}
					<div />
					{RISK_SCALE.map((impact) => (
						<div key={impact} className="text-center text-xs tabular-nums text-stone-500 dark:text-stone-400">
							{impact}
						</div>
					))}
				</div>
				<div className="mt-1 text-center text-xs text-stone-500 dark:text-stone-400">{m.RISK_HEAT_IMPACT}</div>
			</div>
		</div>
	);
}

// ---------------------------------------------------------------- table

function RiskTable({ rows, onOpen }: { rows: AiRiskView[]; onOpen: (risk: AiRiskView) => void }) {
	const m = getMessage();
	if (!rows.length) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.RISK_NO_MATCHES}</p>;
	return (
		<div className="overflow-x-auto">
			<table className="w-full text-left text-sm">
				<thead className="text-xs text-stone-500 dark:text-stone-400">
					<tr className="border-b border-stone-200 dark:border-stone-800">
						<th className="py-2 pr-3 font-medium">{m.RISK_COL_RISK}</th>
						<th className="py-2 pr-3 font-medium">{m.RISK_COL_LEVEL}</th>
						<th className="py-2 pr-3 text-right font-medium">{m.RISK_COL_LI}</th>
						<th className="py-2 pr-3 font-medium">{m.RISK_COL_STATUS}</th>
						<th className="py-2 pr-3 font-medium">{m.RISK_COL_TREATMENT}</th>
						<th className="py-2 pr-3 font-medium">{m.RISK_COL_OWNER}</th>
						<th className="py-2 pr-3 font-medium">{m.RISK_COL_REVIEW}</th>
						<th className="hidden py-2 pr-3 font-medium 2xl:table-cell">{m.RISK_COL_LAST_SEEN}</th>
					</tr>
				</thead>
				<tbody className="text-stone-800 dark:text-stone-200">
					{rows.map((r) => {
						const overdue = r.reviewDate && Date.parse(r.reviewDate) < Date.now() && (r.status === "open" || r.status === "treating");
						return (
							<tr
								key={r.id}
								onClick={() => onOpen(r)}
								className="cursor-pointer border-b border-stone-100 align-top last:border-0 hover:bg-stone-50 dark:border-stone-800/60 dark:hover:bg-stone-800/40"
							>
								<td className="min-w-56 max-w-md py-2 pr-3">
									<button type="button" onClick={(e) => (e.stopPropagation(), onOpen(r))} className="text-left font-medium hover:underline">
										{r.title}
									</button>
									<div className="text-xs text-stone-500 dark:text-stone-400">
										{m.RISK_CATEGORY_LABELS[r.category]} · {r.source === "manual" ? m.RISK_SOURCE_MANUAL : m.RISK_SOURCE_OBSERVED}
										{r.acceptanceLapsed ? <span className="ml-1 text-amber-700 dark:text-amber-400">· {m.RISK_ACCEPTANCE_LAPSED_SHORT}</span> : null}
									</div>
								</td>
								<td className="py-2 pr-3">
									<RiskLevelBadge level={r.level} score={r.score} />
								</td>
								<td className="whitespace-nowrap py-2 pr-3 text-right tabular-nums">
									{r.likelihood} × {r.impact}
								</td>
								<td className="whitespace-nowrap py-2 pr-3">{m.RISK_STATUS_LABELS[r.status]}</td>
								<td className="whitespace-nowrap py-2 pr-3">{r.treatment ? m.RISK_TREATMENT_LABELS[r.treatment] : <span className="text-stone-400 dark:text-stone-500">—</span>}</td>
								<td className="max-w-40 truncate py-2 pr-3">{r.owner || <span className="text-stone-400 dark:text-stone-500">{m.INVENTORY_UNASSIGNED}</span>}</td>
								<td className={`whitespace-nowrap py-2 pr-3 tabular-nums ${overdue ? "text-amber-700 dark:text-amber-400" : ""}`}>
									{r.reviewDate ? formatDay(r.reviewDate) : "—"}
								</td>
								<td className="hidden whitespace-nowrap py-2 pr-3 tabular-nums 2xl:table-cell">{r.evidence?.last ? formatDateTime(r.evidence.last, { dateStyle: "medium" }) : "—"}</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}

// ---------------------------------------------------------------- drawer

type Form = {
	title: string;
	description: string;
	category: string;
	likelihood: string;
	impact: string;
	status: string;
	treatment: string;
	treatmentPlan: string;
	owner: string;
	reviewDate: string;
	assetKeys: string;
	acceptanceRationale: string;
	acceptanceExpiresAt: string;
};

const day = (value: string | null | undefined) => (value ? value.slice(0, 10) : "");
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

const formOf = (risk: AiRiskView | null): Form => ({
	title: risk?.title || "",
	description: risk?.description || "",
	category: risk?.category || "other",
	likelihood: String(risk?.likelihood || 3),
	impact: String(risk?.impact || 3),
	status: risk?.status || "open",
	treatment: risk?.treatment || "",
	treatmentPlan: risk?.treatmentPlan || "",
	owner: risk?.owner || "",
	reviewDate: day(risk?.reviewDate),
	assetKeys: (risk?.assetKeys || []).join(", "),
	acceptanceRationale: risk?.status === "accepted" ? risk.acceptanceRationale : "",
	acceptanceExpiresAt: risk?.status === "accepted" ? day(risk.acceptanceExpiresAt) : "",
});

const keysOf = (text: string) =>
	text
		.split(/[\s,]+/)
		.map((k) => k.trim())
		.filter(Boolean);

/** The body to send: everything for a new risk, only what changed for an existing one. */
function bodyOf(form: Form, risk: AiRiskView | null): Record<string, unknown> {
	const full: Record<string, unknown> = {
		title: form.title,
		description: form.description,
		category: form.category,
		likelihood: Number(form.likelihood),
		impact: Number(form.impact),
		status: form.status,
		treatment: form.treatment || null,
		treatmentPlan: form.treatmentPlan,
		owner: form.owner,
		reviewDate: form.reviewDate || null,
		assetKeys: keysOf(form.assetKeys),
	};
	if (!risk) return full;
	const before = formOf(risk);
	const out: Record<string, unknown> = {};
	for (const key of Object.keys(full) as (keyof Form)[]) if (form[key] !== before[key]) out[key] = full[key];
	if (form.status === "accepted") {
		if (form.acceptanceRationale !== before.acceptanceRationale) out.acceptanceRationale = form.acceptanceRationale;
		if (form.acceptanceExpiresAt !== before.acceptanceExpiresAt) out.acceptanceExpiresAt = form.acceptanceExpiresAt || null;
	}
	return out;
}

function Field({ id, label, children, wide }: { id?: string; label: string; children: React.ReactNode; wide?: boolean }) {
	return (
		<div className={`flex flex-col gap-1.5 ${wide ? "md:col-span-2" : ""}`}>
			<Label htmlFor={id} className="text-xs">
				{label}
			</Label>
			{children}
		</div>
	);
}

function Choice({ label, value, options, onChange, disabled, allowNone }: { label: string; value: string; options: { value: string; label: string }[]; onChange: (v: string) => void; disabled: boolean; allowNone?: string }) {
	return (
		<Select value={value || NONE} onValueChange={(v) => onChange(v === NONE ? "" : v)} disabled={disabled}>
			<SelectTrigger className="h-8 text-xs" aria-label={label}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{allowNone ? <SelectItem value={NONE}>{allowNone}</SelectItem> : null}
				{options.map((o) => (
					<SelectItem key={o.value} value={o.value}>
						{o.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function EvidenceBlock({ risk }: { risk: AiRiskView }) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	const e = risk.evidence;
	if (!e) return <p className="text-sm text-stone-500 dark:text-stone-400">{risk.source === "manual" ? m.RISK_EVIDENCE_MANUAL : m.RISK_EVIDENCE_NONE}</p>;
	const facts = Object.entries(e.facts || {});
	return (
		<div className="space-y-2 text-sm">
			<dl className="grid grid-cols-2 gap-3">
				<div>
					<dt className="text-xs text-stone-500 dark:text-stone-400">{m.RISK_EVIDENCE_OBSERVED}</dt>
					<dd className="tabular-nums text-stone-900 dark:text-stone-100">{m.RISK_EVIDENCE_COUNT(e.count, e.unit, e.windowDays)}</dd>
				</div>
				{e.people !== undefined ? (
					<div>
						<dt className="text-xs text-stone-500 dark:text-stone-400">{m.RISK_EVIDENCE_PEOPLE}</dt>
						<dd className="tabular-nums text-stone-900 dark:text-stone-100">
							{e.people.toLocaleString()}
							{e.machines ? ` · ${m.RISK_EVIDENCE_MACHINES(e.machines)}` : ""}
						</dd>
					</div>
				) : null}
				<div>
					<dt className="text-xs text-stone-500 dark:text-stone-400">{m.RISK_EVIDENCE_FIRST}</dt>
					<dd className="tabular-nums text-stone-900 dark:text-stone-100">{formatDateTime(e.first)}</dd>
				</div>
				<div>
					<dt className="text-xs text-stone-500 dark:text-stone-400">{m.RISK_EVIDENCE_LAST}</dt>
					<dd className="tabular-nums text-stone-900 dark:text-stone-100">{formatDateTime(e.last)}</dd>
				</div>
			</dl>
			{facts.length ? (
				<ul className="flex flex-wrap gap-1.5">
					{facts.map(([k, v]) => (
						<li key={k} className="rounded-sm bg-stone-100 px-1.5 py-0.5 text-xs text-stone-700 dark:bg-stone-800 dark:text-stone-300">
							{m.RISK_EVIDENCE_FACT_LABELS[k] || k}: {String(v)}
						</li>
					))}
				</ul>
			) : null}
			{/* SHIELD: workspace isolation — evidence on another workspace's page is not linked from Compliance. */}
			{e.link && inWorkspace(e.link) ? (
				<Link href={inWorkspace(e.link)!} className="inline-flex items-center gap-1 text-stone-700 hover:underline dark:text-stone-300">
					{m.RISK_EVIDENCE_LINK}
					<ArrowUpRight className="h-3.5 w-3.5" />
				</Link>
			) : e.link ? (
				<span className="text-xs text-stone-500 dark:text-stone-400">{m.CONTROLS_EVIDENCE_ELSEWHERE}</span>
			) : null}
		</div>
	);
}

function RiskDrawer({
	risk,
	creating,
	canManage,
	assetNames,
	onClose,
	onSaved,
}: {
	risk: AiRiskView | null;
	creating: boolean;
	canManage: boolean;
	assetNames?: Record<string, string>;
	onClose: () => void;
	onSaved: (risk: AiRiskView) => void;
}) {
	const m = getMessage();
	const open = creating || !!risk;
	const [form, setForm] = useState<Form>(() => formOf(risk));
	const { fireRequest: save, isLoading: saving } = useFetchWrapper<{ risk: AiRiskView }>();

	useEffect(() => setForm(formOf(creating ? null : risk)), [risk, creating]);

	const set = (key: keyof Form, value: string) => setForm((f) => ({ ...f, [key]: value }));
	const disabled = !canManage || saving;
	const accepting = form.status === "accepted";
	const missing = !form.title.trim() ? m.RISK_TITLE_REQUIRED : accepting && (!form.acceptanceRationale.trim() || !form.acceptanceExpiresAt) ? m.RISK_ACCEPT_NEEDS_BOTH : "";
	const body = bodyOf(form, creating ? null : risk);
	const unchanged = !creating && !Object.keys(body).length;

	const submit = () => {
		toast.loading(m.SAVING, { id: TOAST_ID });
		save({
			requestType: creating ? "POST" : "PATCH",
			url: creating ? "/api/governance/risks" : `/api/governance/risks/${encodeURIComponent(risk!.id)}`,
			responseDataKey: "data",
			body: JSON.stringify(body),
			successCb: (response?: { risk: AiRiskView }) => {
				toast.success(creating ? m.RISK_CREATED : m.RISK_SAVED, { id: TOAST_ID });
				if (response?.risk) onSaved(response.risk);
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID }),
		});
	};

	const statusOptions = (creating ? (["open", "treating"] as const) : RISK_STATUSES).map((s) => ({ value: s, label: m.RISK_STATUS_LABELS[s] }));
	const scale = RISK_SCALE.map((n) => ({ value: String(n), label: String(n) }));
	const preview = riskScore(Number(form.likelihood), Number(form.impact));

	return (
		<Sheet open={open} onOpenChange={(next) => !next && onClose()}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
				<SheetHeader>
					<SheetTitle>{creating ? m.RISK_NEW_TITLE : risk?.title}</SheetTitle>
					<SheetDescription>
						{creating ? m.RISK_NEW_DESCRIPTION : risk ? `${m.RISK_CATEGORY_LABELS[risk.category]} · ${risk.source === "manual" ? m.RISK_SOURCE_MANUAL : m.RISK_SOURCE_OBSERVED}` : ""}
					</SheetDescription>
				</SheetHeader>
				<div className="mt-4 flex flex-col gap-4">
					{!canManage ? (
						<p className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
							<Lock className="h-3.5 w-3.5" />
							{m.RISK_READ_ONLY}
						</p>
					) : null}
					{risk?.acceptanceLapsed ? (
						<p className="rounded-sm border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">
							{m.RISK_ACCEPTANCE_LAPSED(formatDateTime(risk.acceptanceExpiresAt, { dateStyle: "medium" }))}
						</p>
					) : null}
					{risk && !creating ? (
						<section className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
							<h3 className="mb-2 text-xs font-semibold text-stone-900 dark:text-stone-100">{m.RISK_EVIDENCE_TITLE}</h3>
							<EvidenceBlock risk={risk} />
							{risk.assetKeys.length ? (
								<div className="mt-3">
									<LinkedAssets keys={risk.assetKeys} names={assetNames} />
								</div>
							) : null}
						</section>
					) : null}

					<div className="grid gap-3 md:grid-cols-2">
						<Field id="risk-title" label={m.RISK_FIELD_TITLE} wide>
							<Input id="risk-title" className="h-8 text-sm" value={form.title} onChange={(e) => set("title", e.target.value)} disabled={disabled} maxLength={200} />
						</Field>
						<Field label={m.RISK_FIELD_CATEGORY}>
							<Choice label={m.RISK_FIELD_CATEGORY} value={form.category} options={RISK_CATEGORIES.map((c) => ({ value: c, label: m.RISK_CATEGORY_LABELS[c] }))} onChange={(v) => set("category", v)} disabled={disabled} />
						</Field>
						<Field label={m.RISK_FIELD_STATUS}>
							<Choice label={m.RISK_FIELD_STATUS} value={form.status} options={statusOptions} onChange={(v) => set("status", v)} disabled={disabled} />
						</Field>
						<Field label={m.RISK_FIELD_LIKELIHOOD}>
							<Choice label={m.RISK_FIELD_LIKELIHOOD} value={form.likelihood} options={scale.map((o) => ({ ...o, label: `${o.label} · ${m.RISK_LIKELIHOOD_LABELS[o.value]}` }))} onChange={(v) => set("likelihood", v)} disabled={disabled} />
						</Field>
						<Field label={m.RISK_FIELD_IMPACT}>
							<Choice label={m.RISK_FIELD_IMPACT} value={form.impact} options={scale.map((o) => ({ ...o, label: `${o.label} · ${m.RISK_IMPACT_LABELS[o.value]}` }))} onChange={(v) => set("impact", v)} disabled={disabled} />
						</Field>
						<div className="md:col-span-2 flex items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
							{m.RISK_SCORE_PREVIEW}
							<RiskLevelBadge level={riskLevel(preview)} score={preview} />
							{risk && risk.source !== "manual" ? <span>{m.RISK_LIKELIHOOD_AUTO_NOTE}</span> : null}
						</div>
						<Field label={m.RISK_FIELD_TREATMENT}>
							<Choice
								label={m.RISK_FIELD_TREATMENT}
								value={form.treatment}
								options={RISK_TREATMENTS.map((t) => ({ value: t, label: m.RISK_TREATMENT_LABELS[t] }))}
								onChange={(v) => set("treatment", v)}
								disabled={disabled}
								allowNone={m.RISK_TREATMENT_NONE}
							/>
						</Field>
						<Field id="risk-owner" label={m.RISK_FIELD_OWNER}>
							<Input id="risk-owner" className="h-8 text-sm" value={form.owner} onChange={(e) => set("owner", e.target.value)} disabled={disabled} maxLength={200} placeholder={m.INVENTORY_FIELD_OWNER_PLACEHOLDER} />
						</Field>
						<Field id="risk-review" label={m.RISK_FIELD_REVIEW}>
							<Input id="risk-review" type="date" className="h-8 text-sm" value={form.reviewDate} onChange={(e) => set("reviewDate", e.target.value)} disabled={disabled} />
						</Field>
						<Field id="risk-assets" label={m.RISK_FIELD_ASSETS}>
							{/* SHIELD: someone who cannot edit reads the assets by name, never a raw key or the example keys. */}
							{canManage ? (
								<Input id="risk-assets" className="h-8 font-mono text-xs" value={form.assetKeys} onChange={(e) => set("assetKeys", e.target.value)} disabled={disabled} placeholder="tool:cursor, model:gpt-4o" />
							) : risk?.assetKeys.length ? (
								<LinkedAssets keys={risk.assetKeys} names={assetNames} />
							) : (
								<span className="text-xs text-stone-500 dark:text-stone-400">{m.RISK_NO_LINKED_ASSETS}</span>
							)}
						</Field>
						<Field id="risk-plan" label={m.RISK_FIELD_PLAN} wide>
							<Textarea id="risk-plan" rows={2} value={form.treatmentPlan} onChange={(e) => set("treatmentPlan", e.target.value)} disabled={disabled} maxLength={4000} placeholder={m.RISK_FIELD_PLAN_PLACEHOLDER} />
						</Field>
						{accepting ? (
							<>
								<Field id="risk-rationale" label={m.RISK_FIELD_ACCEPT_RATIONALE} wide>
									<Textarea id="risk-rationale" rows={2} value={form.acceptanceRationale} onChange={(e) => set("acceptanceRationale", e.target.value)} disabled={disabled} maxLength={2000} />
								</Field>
								<Field id="risk-accept-expiry" label={m.RISK_FIELD_ACCEPT_EXPIRES}>
									<Input id="risk-accept-expiry" type="date" min={tomorrow()} className="h-8 text-sm" value={form.acceptanceExpiresAt} onChange={(e) => set("acceptanceExpiresAt", e.target.value)} disabled={disabled} />
								</Field>
								<p className="self-end text-xs text-stone-500 dark:text-stone-400">{m.RISK_ACCEPT_HINT}</p>
							</>
						) : null}
						<Field id="risk-description" label={m.RISK_FIELD_DESCRIPTION} wide>
							<Textarea id="risk-description" rows={3} value={form.description} onChange={(e) => set("description", e.target.value)} disabled={disabled} maxLength={4000} />
						</Field>
					</div>

					<div className="flex items-center justify-between gap-2">
						<p className="text-xs text-stone-500 dark:text-stone-400">
							{risk && !creating ? m.RISK_LAST_UPDATED(formatDateTime(risk.updatedAt)) : ""}
							{risk?.acceptedAt && risk.status === "accepted" ? ` · ${m.RISK_ACCEPTED_ON(formatDateTime(risk.acceptedAt, { dateStyle: "medium" }))}` : ""}
						</p>
						{canManage ? (
							<div className="flex items-center gap-2">
								{missing ? <span className="text-xs text-amber-700 dark:text-amber-400">{missing}</span> : null}
								<DemoReadOnly>
									<Button size="sm" onClick={submit} disabled={disabled || !!missing || unchanged}>
										{saving ? m.SAVING : creating ? m.RISK_CREATE : m.RISK_SAVE}
									</Button>
								</DemoReadOnly>
							</div>
						) : null}
					</div>
				</div>
			</SheetContent>
		</Sheet>
	);
}

// ---------------------------------------------------------------- threshold

function ThresholdControl({ value, canManage, onSaved }: { value: number; canManage: boolean; onSaved: (n: number) => void }) {
	const m = getMessage();
	const [draft, setDraft] = useState(String(value));
	const { fireRequest, isLoading } = useFetchWrapper<{ scoreThreshold: number }>();
	useEffect(() => setDraft(String(value)), [value]);
	const n = Number(draft);
	const valid = Number.isInteger(n) && n >= 1 && n <= 100;
	if (!canManage) return <span className="text-xs text-stone-500 dark:text-stone-400">{m.RISK_THRESHOLD_READ(value)}</span>;
	return (
		<div className="flex items-center gap-1.5">
			<Label htmlFor="risk-threshold" className="text-xs text-stone-500 dark:text-stone-400">
				{m.RISK_THRESHOLD_LABEL}
			</Label>
			<Input id="risk-threshold" type="number" min={1} max={100} value={draft} onChange={(e) => setDraft(e.target.value)} className="h-7 w-16 text-xs" />
			<DemoReadOnly>
				<Button
					size="sm"
					variant="outline"
					className="h-7 px-2 text-xs"
					disabled={!valid || n === value || isLoading}
					onClick={() =>
						fireRequest({
							requestType: "PUT",
							url: "/api/governance/risks/settings",
							responseDataKey: "data",
							body: JSON.stringify({ scoreThreshold: n }),
							successCb: (r?: { scoreThreshold: number }) => {
								toast.success(m.RISK_THRESHOLD_SAVED, { id: TOAST_ID });
								onSaved(r?.scoreThreshold ?? n);
							},
							failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID }),
						})
					}
				>
					{m.RISK_SAVE}
				</Button>
			</DemoReadOnly>
		</div>
	);
}

// ---------------------------------------------------------------- page

export default function RiskRegister() {
	const m = getMessage();
	const router = useRouter();
	const searchParams = useSearchParams();
	const pingStatus = useRootStore(getPingStatus);
	const projectId = useRootStore(getCurrentProject)?.id;
	const environment = useRootStore(getCurrentProjectEnvironment);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<Register>();
	const single = useFetchWrapper<{ risk: AiRiskView }>();
	const [filters, setFilters] = useState<Filters>(() => {
		const initial = Object.fromEntries(FILTER_KEYS.map((k) => [k, searchParams.get(k) || ""]).filter(([, v]) => v));
		return Object.keys(initial).length ? initial : { status: "live" };
	});
	const [search, setSearch] = useState(filters.q || "");
	const [cell, setCell] = useState<Cell | null>(null);
	// SHIELD: page standard — a tile shows exactly the risks it counts (the server's own definitions), every other filter cleared.
	const showOnly = (next: Filters) => () => setFilters(next);
	const isOnly = (next: Filters) => {
		const keys = FILTER_KEYS.filter((k) => filters[k]);
		return keys.length === Object.keys(next).length && keys.every((k) => filters[k] === next[k]);
	};
	const [openId, setOpenId] = useState(searchParams.get("risk") || "");
	const [creating, setCreating] = useState(false);
	const [exporting, setExporting] = useState<"" | "csv" | "json">("");

	useEffect(() => {
		const timer = setTimeout(() => setFilters((f) => (f.q === search ? f : { ...f, q: search })), 300);
		return () => clearTimeout(timer);
	}, [search]);

	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: `/api/governance/risks?${query(filters)}`, responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filters]);

	// Loads again when the project or environment changes, as the register is theirs.
	useEffect(() => {
		if (pingStatus !== "success") return;
		load();
	}, [load, pingStatus, projectId, environment]);

	const register = data as Register | undefined;
	const rows = useMemo(() => (register?.risks || []).filter((r) => !cell || (r.likelihood === cell.likelihood && r.impact === cell.impact && (r.status === "open" || r.status === "treating"))), [register?.risks, cell]);
	const fromList = register?.risks.find((r) => r.id === openId) || null;

	// A link to one risk (an alert, the asset page) opens it even when the filters hide it.
	useEffect(() => {
		if (!openId || fromList || pingStatus !== "success" || !register) return;
		single.fireRequest({ requestType: "GET", url: `/api/governance/risks/${encodeURIComponent(openId)}`, responseDataKey: "data" });
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [openId, fromList, pingStatus, !!register]);
	const openRisk = fromList || (single.data?.risk?.id === openId ? single.data.risk : null);

	const set = (key: FilterKey, value: string) => setFilters((f) => ({ ...f, [key]: value }));
	const active = FILTER_KEYS.filter((k) => filters[k]);
	const openOne = (risk: AiRiskView | null) => {
		setCreating(false);
		setOpenId(risk?.id || "");
		router.replace(risk ? `/compliance/risk-register?risk=${encodeURIComponent(risk.id)}` : "/compliance/risk-register", { scroll: false });
	};
	const exportAs = async (format: "csv" | "json") => {
		setExporting(format);
		try {
			await download(format, filters);
		} finally {
			setExporting("");
		}
	};
	const ownerOptions = useMemo(
		() => [{ value: "unassigned", label: m.INVENTORY_UNASSIGNED }, ...(register?.owners || []).map((o) => ({ value: o, label: o }))],
		[register?.owners, m.INVENTORY_UNASSIGNED]
	);

	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error && !register) {
		return (
			<div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
				<p>{typeof error === "string" ? error : m.RISK_LOAD_FAILED}</p>
				<Button size="sm" variant="outline" className="mt-2" onClick={load}>
					{m.INVENTORY_RETRY}
				</Button>
			</div>
		);
	}

	const s = register?.summary;
	const canManage = !!register?.canManage;
	const empty = !s?.total;

	return (
		<div className="flex flex-col gap-4">
			<div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
				<Tile onClick={showOnly({ status: "live" })} pressed={isOnly({ status: "live" })} label={m.RISK_TILE_LIVE} value={(s?.open || 0) + (s?.treating || 0)} hint={m.RISK_TILE_LIVE_HINT(s?.open || 0, s?.treating || 0)} />
				<Tile onClick={showOnly({ status: "live", level: "high_plus" })} pressed={isOnly({ status: "live", level: "high_plus" })} label={m.RISK_TILE_HIGH} value={s?.highOrCritical || 0} tone={s?.highOrCritical ? "text-red-600 dark:text-red-400" : undefined} />
				<Tile onClick={showOnly({ status: "live", source: "auto" })} pressed={isOnly({ status: "live", source: "auto" })} label={m.RISK_TILE_OBSERVED} value={s?.observed || 0} hint={m.RISK_TILE_OBSERVED_HINT} />
				<Tile onClick={showOnly({ status: "live", owner: "unassigned" })} pressed={isOnly({ status: "live", owner: "unassigned" })} label={m.RISK_TILE_UNOWNED} value={s?.unowned || 0} tone={s?.unowned ? "text-amber-600 dark:text-amber-400" : undefined} />
				<Tile onClick={showOnly({ status: "live", review: "overdue" })} pressed={isOnly({ status: "live", review: "overdue" })} label={m.RISK_TILE_OVERDUE} value={s?.overdueReview || 0} tone={s?.overdueReview ? "text-amber-600 dark:text-amber-400" : undefined} />
				<Tile onClick={showOnly({ status: "accepted" })} pressed={isOnly({ status: "accepted" })} label={m.RISK_TILE_ACCEPTED} value={s?.accepted || 0} hint={s?.acceptanceExpiringSoon ? m.RISK_TILE_ACCEPTED_HINT(s.acceptanceExpiringSoon) : undefined} />
			</div>

			{empty ? (
				<div className="rounded-lg border border-dashed border-stone-300 p-8 text-center dark:border-stone-700">
					<Grid3x3 className="mx-auto h-8 w-8 text-stone-400 dark:text-stone-500" />
					<p className="mt-2 text-sm font-medium text-stone-900 dark:text-stone-100">{m.RISK_EMPTY_TITLE}</p>
					<p className="mx-auto mt-1 max-w-xl text-sm text-stone-500 dark:text-stone-400">
						{m.RISK_EMPTY_BODY}{" "}
						<Link href="/compliance/ai-inventory" className="underline">
							{m.RISK_EMPTY_LINK}
						</Link>
					</p>
					{canManage ? (
						<DemoReadOnly>
							<Button size="sm" className="mt-3" onClick={() => setCreating(true)}>
								<Plus className="mr-1.5 h-3.5 w-3.5" />
								{m.RISK_NEW}
							</Button>
						</DemoReadOnly>
					) : null}
				</div>
			) : (
				<div className="grid gap-4 xl:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] 2xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
					<Panel title={m.RISK_HEAT_TITLE} actions={<ThresholdControl value={register?.scoreThreshold ?? 70} canManage={canManage} onSaved={() => load()} />}>
						<HeatMap grid={register?.heatMap || []} selected={cell} onSelect={setCell} />
						<p className="mt-3 text-xs text-stone-500 dark:text-stone-400">{cell ? m.RISK_HEAT_FILTERED(cell.likelihood, cell.impact) : m.RISK_HEAT_HINT}</p>
						<ul className="mt-2 flex flex-wrap gap-1.5">
							{LEVELS.map((level) => (
								<li key={level}>
									<RiskLevelBadge level={level} />
								</li>
							))}
						</ul>
					</Panel>

					<Panel
						title={m.RISK_PANEL_RISKS(rows.length)}
						actions={
							<div className="flex gap-2">
								{canManage ? (
									<DemoReadOnly>
										<Button size="sm" onClick={() => setCreating(true)}>
											<Plus className="mr-1.5 h-3.5 w-3.5" />
											{m.RISK_NEW}
										</Button>
									</DemoReadOnly>
								) : null}
								{(["csv", "json"] as const).map((format) => (
									<Button key={format} size="sm" variant="outline" disabled={!!exporting || !rows.length} onClick={() => exportAs(format)}>
										<Download className="mr-1.5 h-3.5 w-3.5" />
										{exporting === format ? m.INVENTORY_EXPORTING : format === "csv" ? m.INVENTORY_EXPORT_CSV : m.INVENTORY_EXPORT_JSON}
									</Button>
								))}
							</div>
						}
					>
						<div className="mb-3 flex flex-wrap items-center gap-2">
							<Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={m.RISK_SEARCH} aria-label={m.RISK_SEARCH} className="h-8 w-[180px] text-xs" />
							<FilterSelect
								label={m.RISK_FILTER_STATUS}
								value={filters.status}
								options={[{ value: "live", label: m.RISK_STATUS_LIVE }, ...RISK_STATUSES.map((st) => ({ value: st, label: m.RISK_STATUS_LABELS[st] }))]}
								onChange={(v) => set("status", v)}
							/>
							<FilterSelect label={m.RISK_FILTER_CATEGORY} value={filters.category} options={RISK_CATEGORIES.map((c) => ({ value: c, label: m.RISK_CATEGORY_LABELS[c] }))} onChange={(v) => set("category", v)} />
							<FilterSelect label={m.RISK_FILTER_LEVEL} value={filters.level} options={LEVELS.map((l) => ({ value: l, label: m.RISK_LEVEL_LABELS[l] }))} onChange={(v) => set("level", v)} />
							<FilterSelect
								label={m.RISK_FILTER_SOURCE}
								value={filters.source}
								options={[
									{ value: "auto", label: m.RISK_SOURCE_OBSERVED },
									{ value: "manual", label: m.RISK_SOURCE_MANUAL },
								]}
								onChange={(v) => set("source", v)}
							/>
							<FilterSelect label={m.RISK_FILTER_OWNER} value={filters.owner} options={ownerOptions} onChange={(v) => set("owner", v)} />
							{filters.asset ? (
								<span className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2.5 py-1 font-mono text-xs text-stone-700 dark:bg-stone-800 dark:text-stone-300">
									{filters.asset}
								</span>
							) : null}
							{active.length || cell ? (
								<button
									type="button"
									onClick={() => {
										setFilters({});
										setSearch("");
										setCell(null);
									}}
									className="inline-flex items-center gap-1 rounded-full border border-stone-300 px-2.5 py-1 text-xs text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
								>
									{m.INVENTORY_CLEAR_FILTERS}
									<X className="h-3 w-3" />
								</button>
							) : null}
							{isLoading ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_REFRESHING}</span> : null}
						</div>
						<RiskTable rows={rows} onOpen={openOne} />
					</Panel>
				</div>
			)}

			<p className="text-xs text-stone-500 dark:text-stone-400">{m.RISK_FOOTNOTE}</p>

			<RiskDrawer
				risk={creating ? null : openRisk}
				creating={creating}
				canManage={canManage}
				assetNames={register?.assetNames}
				onClose={() => {
					setCreating(false);
					openOne(null);
				}}
				onSaved={(risk) => {
					setCreating(false);
					load();
					openOne(risk);
				}}
			/>
		</div>
	);
}
