"use client";

/**
 * SHIELD: Compliance → AI inventory.
 *
 * One register of every AI tool, model, agent, vendor and key in use, with
 * its owner, risk rating and approval status: the answer to an auditor's
 * "what AI do we run?". The facts are computed from telemetry on each load;
 * the owner, risk and review are what people recorded on each asset's page.
 */

import Link from "next/link";
import { COLLECTION_LINKS } from "@/lib/platform/collector/collection-links";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, ArrowDownWideNarrow, ClipboardList, Download, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
// SHIELD: each asset's risk score.
import { RiskScoreBadge } from "@/components/(playground)/compliance/risk-score";
// SHIELD: inventory lifecycle — state, review queues and the daily history.
import { LifecycleBadge, LifecycleQueues } from "@/components/(playground)/compliance/inventory-lifecycle/lifecycle-badge";
import InventoryHistory from "@/components/(playground)/compliance/inventory-lifecycle/inventory-history";
import { LIFECYCLE_STATES, type LifecycleCounts, type LifecycleState } from "@/lib/platform/governance/inventory/lifecycle/model";
// SHIELD: AI intake — the "Request approval" link.
import { RequestApprovalLink } from "@/components/(playground)/compliance/ai-request-form";
import getMessage from "@/constants/messages";
import { assetHref } from "@/lib/platform/governance/inventory/links";
import { assetDisplayName, vendorName } from "@/lib/platform/governance/inventory/display";
// SHIELD: AI software inventory — installed versus seen in use.
import { AI_CLASS_FILTERS, PRESENCES, presenceOf } from "@/lib/platform/governance/inventory/installed";
import {
	ASSET_STATUSES,
	ASSET_TYPES,
	RISK_RATINGS,
	type InventoryAsset,
	type InventoryReport,
} from "@/lib/platform/governance/inventory/types";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { AppClassOverrides } from "@/components/(playground)/compliance/ai-inventory-app-class";
// SHIELD: NAIC AI system register — "Add AI system", and each asset's risk tier.
import AiSystemRegisterButton from "@/components/(playground)/compliance/ai-system-register-dialog";
import { TierBadge } from "@/components/(playground)/compliance/ai-system-profile";
import { RISK_TIERS } from "@/lib/platform/governance/ai-systems/types";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
// SHIELD: cost behind everything — each application's, agent's and model's cost, read once for the register after it renders.
import CostCell from "@/components/(playground)/cost/cost-cell";
import { useEntityCosts } from "@/components/(playground)/cost/use-entity-costs";
import { ENTITY_COST_API, entityCostQuery } from "@/lib/platform/cost/entity-cost-shared";

/** The cost id of an asset with model usage of its own (applications, agents, models); null for the rest. */
export function assetCostId(row: Pick<Row, "type" | "name">): string | null {
	if (!row.name) return null;
	if (row.type === "application" || row.type === "agent") return `app:${row.name}`;
	if (row.type === "model") return `model:${row.name}`;
	return null;
}

type Row = Omit<InventoryAsset, "people" | "machines" | "evidence"> & { peopleCount: number; machineCount: number; sources: string[]; riskScore?: number; riskScoreLevel?: string; lifecycle?: LifecycleState | null };
type Report = Omit<InventoryReport, "assets"> & { assets: Row[]; scoreThreshold?: number; lifecycleCounts?: LifecycleCounts; lifecycleUnavailable?: boolean };

const ALL = "__all__";
const FILTER_KEYS = ["type", "status", "risk", "owner", "vendor", "q", "score", "lifecycle", "presence", "aiClass", "tier", "review"] as const;
const SCORE_BANDS = ["high", "medium", "low"] as const;
type FilterKey = (typeof FILTER_KEYS)[number];
type Filters = Partial<Record<FilterKey, string>>;

export function StatusBadge({ status }: { status: string }) {
	const m = getMessage();
	const tone =
		status === "not_approved" || status === "rejected"
			? "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300"
			: status === "approved" || status === "exception"
				? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
				: status === "under_review"
					? "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
					: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300";
	return <span className={`inline-flex w-fit whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium ${tone}`}>{m.INVENTORY_STATUS_LABELS[status] || status}</span>;
}

export function RiskBadge({ risk }: { risk: string | null | undefined }) {
	const m = getMessage();
	if (!risk) return <span className="text-xs text-stone-400 dark:text-stone-500">{m.INVENTORY_RISK_UNRATED}</span>;
	const tone =
		risk === "high"
			? "text-red-700 dark:text-red-300"
			: risk === "medium"
				? "text-amber-700 dark:text-amber-300"
				: "text-stone-700 dark:text-stone-300";
	return <span className={`text-xs font-medium ${tone}`}>{m.INVENTORY_RISK_LABELS[risk] || risk}</span>;
}

/** SHIELD: AI software inventory — whether the asset is installed, seen in use, or both. */
export function PresenceBadge({ sources }: { sources: string[] }) {
	const m = getMessage();
	const { installed, inUse } = presenceOf(sources || []);
	if (!installed && !inUse) return <span className="text-xs text-stone-400 dark:text-stone-500">—</span>;
	const tone = installed && !inUse ? "bg-sky-50 text-sky-700 dark:bg-sky-950/50 dark:text-sky-300" : "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300";
	return <span className={`inline-flex w-fit whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium ${tone}`}>{m.INVENTORY_PRESENCE_BADGE(installed, inUse)}</span>;
}

/** SHIELD: an application with AI built in (Notion, Slack), as distinct from an AI tool. */
// SHIELD: and, when a reviewer in this environment set the class (overriding the catalogue), says so.
export function AiBuiltInBadge({ aiClass, source }: { aiClass?: string; source?: string }) {
	const m = getMessage();
	const admin = source === "admin";
	if (aiClass !== "ai_built_in" && !admin) return null;
	const label = m.INVENTORY_AI_CLASS_LABELS[aiClass === "ai_built_in" ? "ai_built_in" : "ai_tool_one"];
	return (
		<span
			title={admin ? m.INVENTORY_AI_CLASS_ADMIN_HELP : m.INVENTORY_AI_BUILT_IN_HELP}
			className="ml-1 inline-flex w-fit whitespace-nowrap rounded-sm bg-violet-50 px-1.5 py-0.5 text-[11px] font-medium text-violet-700 dark:bg-violet-950/50 dark:text-violet-300"
		>
			{admin ? m.INVENTORY_AI_CLASS_ADMIN_BADGE(label) : label}
		</span>
	);
}

function FilterSelect({ label, value, options, onChange }: { label: string; value?: string; options: { value: string; label: string }[]; onChange: (v: string) => void }) {
	const m = getMessage();
	return (
		<Select value={value || ALL} onValueChange={(v) => onChange(v === ALL ? "" : v)}>
			<SelectTrigger className="h-8 w-[160px] text-xs" aria-label={label}>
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

function query(filters: Filters, extra: Record<string, string> = {}) {
	const params = new URLSearchParams();
	for (const key of FILTER_KEYS) if (filters[key]) params.set(key, filters[key]!);
	for (const [k, v] of Object.entries(extra)) params.set(k, v);
	return params.toString();
}

async function download(format: "csv" | "json", filters: Filters) {
	const m = getMessage();
	try {
		const response = await fetch(`/api/governance/inventory/export?${query(filters, { format })}`, { headers: getRequestHeaders() });
		if (!response.ok) throw new Error(String(response.status));
		const blob = await response.blob();
		const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") || "")?.[1] || `shield360-ai-inventory.${format}`;
		const href = URL.createObjectURL(blob);
		const anchor = document.createElement("a");
		anchor.href = href;
		anchor.download = name;
		anchor.click();
		URL.revokeObjectURL(href);
	} catch {
		toast.error(m.INVENTORY_EXPORT_FAILED, { id: "ai-inventory-export" });
	}
}

function AssetTable({ rows: unsorted }: { rows: Row[] }) {
	const m = getMessage();
	const router = useRouter();
	// SHIELD: the risk score column sorts, highest first.
	const [byScore, setByScore] = useState(false);
	const rows = useMemo(() => (byScore ? [...unsorted].sort((a, b) => (b.riskScore ?? 0) - (a.riskScore ?? 0)) : unsorted), [byScore, unsorted]);
	const costIds = unsorted.map(assetCostId).filter((id): id is string => !!id);
	const costs = useEntityCosts(costIds.length ? `${ENTITY_COST_API.governance}?${entityCostQuery({ kind: "ai_asset", ids: costIds, days: 30 })}` : null);
	if (!rows.length) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.INVENTORY_NO_MATCHES}</p>;
	return (
		<div className="overflow-x-auto">
			<table className="w-full text-left text-sm">
				<thead className="text-xs text-stone-500 dark:text-stone-400">
					<tr className="border-b border-stone-200 dark:border-stone-800">
						<th className="py-2 pr-3 font-medium">{m.INVENTORY_COL_ASSET}</th>
						<th className="py-2 pr-3 font-medium">{m.INVENTORY_COL_VENDOR}</th>
						<th className="py-2 pr-3 font-medium">{m.INVENTORY_COL_STATUS}</th>
						<th className="py-2 pr-3 font-medium">{m.INVENTORY_COL_LIFECYCLE}</th>
						<th className="py-2 pr-3 font-medium" title={m.INVENTORY_COL_PRESENCE_HELP}>
							{m.INVENTORY_COL_PRESENCE}
						</th>
						<th className="py-2 pr-3 font-medium" title={m.INVENTORY_COL_RISK_HELP}>
							{m.INVENTORY_COL_RISK}
						</th>
						<th className="py-2 pr-3 font-medium" aria-sort={byScore ? "descending" : "none"} title={m.INVENTORY_COL_RISK_SCORE_HELP}>
							<button type="button" onClick={() => setByScore((v) => !v)} className="inline-flex items-center gap-1 hover:text-stone-900 dark:hover:text-stone-100" title={m.RISK_SCORE_SORT}>
								{m.INVENTORY_COL_RISK_SCORE}
								<ArrowDownWideNarrow className={`h-3 w-3 ${byScore ? "text-stone-900 dark:text-stone-100" : "opacity-50"}`} />
							</button>
						</th>
						<th className="py-2 pr-3 font-medium" title={m.INVENTORY_COL_TIER_HELP}>
							{m.INVENTORY_COL_TIER}
						</th>
						<th className="py-2 pr-3 font-medium">{m.INVENTORY_COL_OWNER}</th>
						<th className="py-2 pr-3 text-right font-medium">{m.INVENTORY_COL_PEOPLE}</th>
						<th className="py-2 pr-3 text-right font-medium">{m.INVENTORY_COL_MACHINES}</th>
						<th className="py-2 pr-3 font-medium">{m.INVENTORY_COL_LAST_SEEN}</th>
						<th className="py-2 pr-3 font-medium">{m.INVENTORY_COL_REVIEWED}</th>
						<th className="py-2 pr-3 text-right font-medium" title={m.COST_INVENTORY_TITLE}>
							{m.COST_INVENTORY_COLUMN}
						</th>
					</tr>
				</thead>
				<tbody className="text-stone-800 dark:text-stone-200">
					{rows.map((r) => (
						<tr
							key={r.key}
							onClick={() => router.push(assetHref(r.key))}
							className="cursor-pointer border-b border-stone-100 align-top last:border-0 hover:bg-stone-50 dark:border-stone-800/60 dark:hover:bg-stone-800/40"
						>
							<td className="py-2 pr-3">
								<Link href={assetHref(r.key)} onClick={(e) => e.stopPropagation()} className="font-medium hover:underline">
									{assetDisplayName(r)}
								</Link>
								<div className="text-xs text-stone-500 dark:text-stone-400">
									{m.INVENTORY_TYPE_LABELS[r.type]}
									{!r.active ? ` · ${m.INVENTORY_NOT_SEEN}` : ""}
									<AiBuiltInBadge aiClass={r.aiClass} source={r.aiClassSource} />
								</div>
								{/* SHIELD: AI intake — ask for approval of an asset nobody approved. */}
								<RequestApprovalLink asset={r} />
							</td>
							<td className="py-2 pr-3">{vendorName(r.vendor) || "—"}</td>
							<td className="py-2 pr-3">
								<StatusBadge status={r.status} />
							</td>
							<td className="py-2 pr-3">
								<LifecycleBadge state={r.lifecycle} />
							</td>
							<td className="py-2 pr-3">
								<PresenceBadge sources={r.sources} />
							</td>
							<td className="py-2 pr-3">
								<RiskBadge risk={r.record?.riskRating} />
							</td>
							<td className="py-2 pr-3">{r.riskScore !== undefined ? <RiskScoreBadge score={r.riskScore} level={r.riskScoreLevel || "low"} showLevel /> : "—"}</td>
							<td className="py-2 pr-3">
								<TierBadge tier={r.aiSystem?.effectiveRisk} />
							</td>
							<td className="max-w-48 truncate py-2 pr-3">{r.record?.owner || <span className="text-stone-400 dark:text-stone-500">{m.INVENTORY_UNASSIGNED}</span>}</td>
							<td className="py-2 pr-3 text-right tabular-nums">{(r.peopleCount || r.reportedUsers).toLocaleString()}</td>
							<td className="py-2 pr-3 text-right tabular-nums">{r.machineCount.toLocaleString()}</td>
							<td className="whitespace-nowrap py-2 pr-3 tabular-nums">{formatDateTime(r.lastSeen, { dateStyle: "medium" })}</td>
							<td className="whitespace-nowrap py-2 pr-3 tabular-nums">
								{r.record?.reviewedAt ? formatDateTime(r.record.reviewedAt, { dateStyle: "medium" }) : <span className="text-amber-700 dark:text-amber-400">{m.INVENTORY_NOT_REVIEWED}</span>}
							</td>
							<td className="whitespace-nowrap py-2 pr-3 text-right" onClick={(e) => e.stopPropagation()}>
								{(() => {
									const id = assetCostId(r);
									return id ? <CostCell state={costs.state} cost={costs.report?.costs[id]} window={costs.report?.window} /> : <span className="text-xs text-tertiary">{m.COST_NONE}</span>;
								})()}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

export default function AiInventory() {
	const m = getMessage();
	const searchParams = useSearchParams();
	const pingStatus = useRootStore(getPingStatus);
	const projectId = useRootStore(getCurrentProject)?.id;
	const environment = useRootStore(getCurrentProjectEnvironment);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<Report>();
	const [filters, setFilters] = useState<Filters>(() => Object.fromEntries(FILTER_KEYS.map((k) => [k, searchParams.get(k) || ""]).filter(([, v]) => v)));
	const [search, setSearch] = useState(filters.q || "");
	const [exporting, setExporting] = useState<"" | "csv" | "json">("");

	// The name search waits for typing to pause.
	useEffect(() => {
		const timer = setTimeout(() => setFilters((f) => (f.q === search ? f : { ...f, q: search })), 300);
		return () => clearTimeout(timer);
	}, [search]);

	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: `/api/governance/inventory?${query(filters)}`, responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filters]);

	// Loads again when the project or environment changes, as the register is theirs.
	useEffect(() => {
		if (pingStatus !== "success") return;
		load();
	}, [load, pingStatus, projectId, environment]);

	const set = (key: FilterKey, value: string) => setFilters((f) => ({ ...f, [key]: value }));
	// SHIELD: page standard — a tile filters the register to the assets it counts (one filter at a time; Total clears them).
	const only = (key?: FilterKey, value?: string) => () => {
		setSearch("");
		setFilters(key && value ? { [key]: value } : {});
	};
	const isOnly = (key: FilterKey, value: string) => active.length === 1 && filters[key] === value;
	const active = FILTER_KEYS.filter((k) => filters[k]);

	const exportAs = async (format: "csv" | "json") => {
		setExporting(format);
		try {
			await download(format, filters);
		} finally {
			setExporting("");
		}
	};

	const report = data as Report | undefined;
	const vendorOptions = useMemo(() => (report?.vendors || []).map((v) => ({ value: v, label: vendorName(v) })), [report?.vendors]);
	const ownerOptions = useMemo(
		() => [{ value: "unassigned", label: m.INVENTORY_UNASSIGNED }, ...(report?.owners || []).map((o) => ({ value: o, label: o }))],
		[report?.owners, m.INVENTORY_UNASSIGNED]
	);

	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error && !report) {
		return (
			<div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
				<p>{typeof error === "string" ? error : m.INVENTORY_LOAD_FAILED}</p>
				<Button size="sm" variant="outline" className="mt-2" onClick={load}>
					{m.INVENTORY_RETRY}
				</Button>
			</div>
		);
	}

	const s = report?.summary;
	const empty = !s?.total;

	return (
		<div className="flex flex-col gap-4">
			{report && !report.policyEnabled ? (
				<div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">
					<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
					<p>
						{m.INVENTORY_POLICY_OFF}{" "}
						<Link href={COLLECTION_LINKS.approvedModels} className="underline">
							{m.INVENTORY_POLICY_OFF_LINK}
						</Link>
					</p>
				</div>
			) : null}
			{report?.unavailable?.length ? (
				<p className="text-xs text-amber-700 dark:text-amber-400">{m.INVENTORY_SOURCES_UNAVAILABLE(report.unavailable.join(", "))}</p>
			) : null}
			{/* SHIELD: app classifications set in this environment, overriding the catalogue. */}
			<AppClassOverrides />

			<div className="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
				<Tile onClick={only()} pressed={!active.length} label={m.INVENTORY_TILE_TOTAL} value={s?.total || 0} hint={m.INVENTORY_TILE_TOTAL_HINT(s?.active || 0, report?.lookbackDays || 90)} />
				<Tile onClick={only("status", "not_approved")} pressed={isOnly("status", "not_approved")} label={m.INVENTORY_TILE_NOT_APPROVED} value={s?.notApproved || 0} tone={s?.notApproved ? "text-red-600 dark:text-red-400" : undefined} />
				<Tile onClick={only("review", "unreviewed")} pressed={isOnly("review", "unreviewed")} label={m.INVENTORY_TILE_UNREVIEWED} value={s?.unreviewed || 0} tone={s?.unreviewed ? "text-amber-600 dark:text-amber-400" : undefined} />
				<Tile onClick={only("risk", "high")} pressed={isOnly("risk", "high")} label={m.INVENTORY_TILE_HIGH_RISK} value={s?.highRisk || 0} />
				<Tile onClick={only("owner", "unassigned")} pressed={isOnly("owner", "unassigned")} label={m.INVENTORY_TILE_UNOWNED} value={s?.unowned || 0} />
				<Tile onClick={only("status", "rejected")} pressed={isOnly("status", "rejected")} label={m.INVENTORY_TILE_REJECTED_IN_USE} value={s?.rejectedInUse || 0} tone={s?.rejectedInUse ? "text-red-600 dark:text-red-400" : undefined} />
				<Tile onClick={only("review", "expired")} pressed={isOnly("review", "expired")} label={m.INVENTORY_TILE_DECISIONS_EXPIRED} value={s?.decisionsExpired || 0} tone={s?.decisionsExpired ? "text-amber-600 dark:text-amber-400" : undefined} />
				<Tile onClick={only("tier", "high")} pressed={isOnly("tier", "high")} label={m.INVENTORY_TILE_HIGH_RISK_SYSTEMS} value={s?.highRiskSystems || 0} tone={s?.highRiskSystems ? "text-red-600 dark:text-red-400" : undefined} />
			</div>

			{empty ? (
				<div className="rounded-lg border border-dashed border-stone-300 p-8 text-center dark:border-stone-700">
					<ClipboardList className="mx-auto h-8 w-8 text-stone-400 dark:text-stone-500" />
					<p className="mt-2 text-sm font-medium text-stone-900 dark:text-stone-100">{m.INVENTORY_EMPTY_TITLE}</p>
					<p className="mx-auto mt-1 max-w-xl text-sm text-stone-500 dark:text-stone-400">
						{m.INVENTORY_EMPTY_BODY}{" "}
						<Link href={COLLECTION_LINKS.collectors} className="underline">
							{m.INVENTORY_EMPTY_LINK}
						</Link>
					</p>
					<div className="mt-3 flex justify-center">
						<AiSystemRegisterButton onRegistered={load} />
					</div>
				</div>
			) : (
				<Panel
					title={m.INVENTORY_PANEL_ASSETS(report?.assets.length || 0)}
					actions={
						<div className="flex gap-2">
							<AiSystemRegisterButton onRegistered={load} />
							{(["csv", "json"] as const).map((format) => (
								<Button key={format} size="sm" variant="outline" disabled={!!exporting || !report?.assets.length} onClick={() => exportAs(format)}>
									<Download className="mr-1.5 h-3.5 w-3.5" />
									{exporting === format ? m.INVENTORY_EXPORTING : format === "csv" ? m.INVENTORY_EXPORT_CSV : m.INVENTORY_EXPORT_JSON}
								</Button>
							))}
						</div>
					}
				>
					<div className="mb-3 flex flex-wrap items-center gap-2">
						<Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={m.INVENTORY_SEARCH} aria-label={m.INVENTORY_SEARCH} className="h-8 w-[200px] text-xs" />
						<FilterSelect label={m.INVENTORY_FILTER_TYPE} value={filters.type} options={ASSET_TYPES.map((t) => ({ value: t, label: m.INVENTORY_TYPE_LABELS[t] }))} onChange={(v) => set("type", v)} />
						<FilterSelect label={m.INVENTORY_FILTER_STATUS} value={filters.status} options={ASSET_STATUSES.map((st) => ({ value: st, label: m.INVENTORY_STATUS_LABELS[st] }))} onChange={(v) => set("status", v)} />
						<FilterSelect
							label={m.INVENTORY_FILTER_RISK}
							value={filters.risk}
							options={[...RISK_RATINGS.map((r) => ({ value: r, label: m.INVENTORY_RISK_LABELS[r] })), { value: "unrated", label: m.INVENTORY_RISK_UNRATED }]}
							onChange={(v) => set("risk", v)}
						/>
						<FilterSelect
							label={m.INVENTORY_FILTER_SCORE}
							value={filters.score}
							options={SCORE_BANDS.map((b) => ({ value: b, label: m.RISK_SCORE_LEVEL_LABELS[b] }))}
							onChange={(v) => set("score", v)}
						/>
						<FilterSelect label={m.INVENTORY_FILTER_LIFECYCLE} value={filters.lifecycle} options={LIFECYCLE_STATES.map((st) => ({ value: st, label: m.INVENTORY_LIFECYCLE_STATE_LABELS[st] }))} onChange={(v) => set("lifecycle", v)} />
						<FilterSelect
							label={m.INVENTORY_FILTER_PRESENCE}
							value={filters.presence}
							options={PRESENCES.map((p) => ({ value: p, label: m.INVENTORY_PRESENCE_LABELS[p] }))}
							onChange={(v) => set("presence", v)}
						/>
						<FilterSelect
							label={m.INVENTORY_FILTER_AI_CLASS}
							value={filters.aiClass}
							options={AI_CLASS_FILTERS.map((c) => ({ value: c, label: m.INVENTORY_AI_CLASS_LABELS[c] }))}
							onChange={(v) => set("aiClass", v)}
						/>
						<FilterSelect
							label={m.INVENTORY_FILTER_TIER}
							value={filters.tier}
							options={[...RISK_TIERS.map((t) => ({ value: t, label: m.NAIC_TIER_LABELS[t] })), { value: "untiered", label: m.NAIC_UNTIERED }]}
							onChange={(v) => set("tier", v)}
						/>
						<button
							type="button"
							aria-pressed={filters.tier === "high"}
							onClick={() => set("tier", filters.tier === "high" ? "" : "high")}
							className={`rounded-full border px-2.5 py-1 text-xs ${filters.tier === "high" ? "border-red-300 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300" : "border-stone-300 text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"}`}
						>
							{m.INVENTORY_HIGH_RISK_VIEW}
						</button>
						<FilterSelect label={m.INVENTORY_FILTER_OWNER} value={filters.owner} options={ownerOptions} onChange={(v) => set("owner", v)} />
						<FilterSelect label={m.INVENTORY_FILTER_VENDOR} value={filters.vendor} options={vendorOptions} onChange={(v) => set("vendor", v)} />
						{active.length ? (
							<button
								type="button"
								onClick={() => {
									setFilters({});
									setSearch("");
								}}
								className="inline-flex items-center gap-1 rounded-full border border-stone-300 px-2.5 py-1 text-xs text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
							>
								{m.INVENTORY_CLEAR_FILTERS}
								<X className="h-3 w-3" />
							</button>
						) : null}
						{isLoading ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_REFRESHING}</span> : null}
					</div>
					<div className="mb-3">
						<LifecycleQueues counts={report?.lifecycleCounts} active={filters.lifecycle} unavailable={report?.lifecycleUnavailable} onSelect={(v) => set("lifecycle", v)} />
					</div>
					<AssetTable rows={report?.assets || []} />
				</Panel>
			)}

			{!empty ? <InventoryHistory /> : null}

			<p className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_FOOTNOTE(report?.lookbackDays || 90)}</p>
		</div>
	);
}
