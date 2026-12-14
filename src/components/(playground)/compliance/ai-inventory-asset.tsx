"use client";

/**
 * SHIELD: one AI inventory asset — what it is, the evidence behind each fact,
 * who and which machines use it, where else it is reviewed (#220 key
 * hygiene, #222 the approved list, #224 the agent access review), and what
 * people recorded about it. Saving is audited.
 */

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight, Lock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import IntermediateState from "@/components/(playground)/intermediate-state";
import EntityLink from "@/components/(playground)/collector/entity-link";
import { Panel } from "@/components/(playground)/compliance/parts";
import { AiBuiltInBadge, RiskBadge, StatusBadge } from "@/components/(playground)/compliance/ai-inventory";
// SHIELD: AI intake — the "Request approval" link.
import { RequestApprovalLink } from "@/components/(playground)/compliance/ai-request-form";
// SHIELD: the asset's risk score and the risks linked to it.
import { RiskScoreBadge, RiskScoreBreakdown } from "@/components/(playground)/compliance/risk-score";
import type { AssetScore } from "@/lib/platform/governance/risk/score";
// SHIELD: inventory lifecycle — state, diff, accept/retire and history.
import AssetLifecycle from "@/components/(playground)/compliance/inventory-lifecycle/asset-lifecycle";
import type { RiskLevel } from "@/lib/platform/governance/risk/types";
// SHIELD: AI software inventory — the computers and people it is installed for.
import AiInventoryInstalls from "@/components/(playground)/compliance/ai-inventory-installs";
import { AppClassControl } from "@/components/(playground)/compliance/ai-inventory-app-class";
// SHIELD: the asset's impact assessment, and "Start assessment".
import ImpactAssessmentCard from "@/components/(playground)/compliance/impact-assessment-card";
// SHIELD: NAIC AI system register — the asset's NAIC profile and risk tier.
import AiSystemProfilePanel from "@/components/(playground)/compliance/ai-system-profile";
import { CrossModulePanel } from "@/components/module-teaser";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import { assetHref, relatedViews } from "@/lib/platform/governance/inventory/links";
import {
	RISK_RATINGS,
	STATUS_OVERRIDES,
	effectiveStatus,
	type Evidence,
	type HumanFields,
	type InventoryAsset,
} from "@/lib/platform/governance/inventory/types";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";
import { assetDisplayName, vendorName } from "@/lib/platform/governance/inventory/display";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

type Payload = {
	asset: InventoryAsset;
	related: { key: string; type: InventoryAsset["type"]; name: string; status: string }[];
	canManage: boolean;
	policyEnabled: boolean;
	lookbackDays: number;
	riskScore?: AssetScore | null;
	scoreThreshold?: number;
	/** Null when the caller may not read the risk register. */
	risks?: { id: string; title: string; category: string; score: number; level: RiskLevel; status: string; source: string }[] | null;
	/** SHIELD: people's display names, by the name the collector reports. */
	names?: Record<string, string>;
};

const NONE = "__none__";
const TOAST_ID = "ai-inventory-asset";
const MAX_LISTED = 50;

type Form = {
	owner: string;
	businessOwner: string;
	purpose: string;
	useCase: string;
	riskRating: string;
	riskRationale: string;
	notes: string;
	reviewedAt: string;
	statusOverride: string;
	conditions: string;
	decisionExpiresAt: string;
};

const day = (value: string | null | undefined) => (value ? value.slice(0, 10) : "");

const formOf = (record: HumanFields | null): Form => ({
	owner: record?.owner || "",
	businessOwner: record?.businessOwner || "",
	purpose: record?.purpose || "",
	useCase: record?.useCase || "",
	riskRating: record?.riskRating || "",
	riskRationale: record?.riskRationale || "",
	notes: record?.notes || "",
	reviewedAt: record?.reviewedAt ? record.reviewedAt.slice(0, 10) : "",
	statusOverride: record?.statusOverride || "",
	conditions: record?.conditions || "",
	decisionExpiresAt: day(record?.decisionExpiresAt),
});

/** Tomorrow, as the earliest expiry the date picker offers. */
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
	return (
		<div>
			<dt className="text-xs text-stone-500 dark:text-stone-400">{label}</dt>
			<dd className="mt-0.5 text-sm text-stone-900 dark:text-stone-100">{value}</dd>
		</div>
	);
}

function EvidenceTable({ rows }: { rows: Evidence[] }) {
	const m = getMessage();
	if (!rows.length) return <p className="text-sm text-stone-500 dark:text-stone-400">{m.INVENTORY_NO_EVIDENCE}</p>;
	return (
		<div className="overflow-x-auto">
			<table className="w-full text-left text-sm">
				<thead className="text-xs text-stone-500 dark:text-stone-400">
					<tr className="border-b border-stone-200 dark:border-stone-800">
						<th className="py-2 pr-3 font-medium">{m.INVENTORY_EVIDENCE_SOURCE}</th>
						<th className="py-2 pr-3 font-medium">{m.INVENTORY_EVIDENCE_WHAT}</th>
						<th className="py-2 pr-3 text-right font-medium">{m.INVENTORY_EVIDENCE_AMOUNT}</th>
						<th className="py-2 pr-3 font-medium">{m.INVENTORY_EVIDENCE_FIRST}</th>
						<th className="py-2 pr-3 font-medium">{m.INVENTORY_EVIDENCE_LAST}</th>
					</tr>
				</thead>
				<tbody className="text-stone-800 dark:text-stone-200">
					{rows.map((e, i) => (
						<tr key={`${e.source}-${e.name}-${e.unit}-${i}`} className="border-b border-stone-100 last:border-0 dark:border-stone-800/60">
							<td className="py-2 pr-3">{m.INVENTORY_SOURCE_LABELS[e.source] || e.source}</td>
							<td className="py-2 pr-3">
								{/* SHIELD: a website as the product names itself ("Perplexity"). */}
								{assetDisplayName({ type: "tool", name: e.name })}
								{e.detail ? <span className="ml-1 text-xs text-stone-500 dark:text-stone-400">({e.detail})</span> : null}
							</td>
							<td className="py-2 pr-3 text-right tabular-nums">{m.INVENTORY_EVIDENCE_COUNT(e.count, e.unit)}</td>
							<td className="whitespace-nowrap py-2 pr-3 tabular-nums">{formatDateTime(e.first, { dateStyle: "medium" })}</td>
							<td className="whitespace-nowrap py-2 pr-3 tabular-nums">{formatDateTime(e.last, { dateStyle: "medium" })}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

function NameList({ kind, names, reported, labels }: { kind: "person" | "computer"; names: string[]; reported?: number; labels?: Record<string, string> }) {
	const m = getMessage();
	if (!names.length) {
		return <p className="text-sm text-stone-500 dark:text-stone-400">{reported ? m.INVENTORY_REPORTED_USERS(reported) : kind === "person" ? m.INVENTORY_NO_PEOPLE : m.INVENTORY_NO_MACHINES}</p>;
	}
	return (
		<>
			<ul className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
				{names.slice(0, MAX_LISTED).map((name) => (
					<li key={name}>
						<EntityLink kind={kind} name={name} label={labels?.[name]} className="text-stone-800 dark:text-stone-200" />
					</li>
				))}
			</ul>
			{names.length > MAX_LISTED ? <p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_AND_MORE(names.length - MAX_LISTED)}</p> : null}
		</>
	);
}

function RecordForm({ asset, canManage, onSaved }: { asset: InventoryAsset; canManage: boolean; onSaved: (record: HumanFields) => void }) {
	const m = getMessage();
	const [form, setForm] = useState<Form>(() => formOf(asset.record));
	const { fireRequest: save, isLoading: saving } = useFetchWrapper<{ record: HumanFields }>();

	useEffect(() => setForm(formOf(asset.record)), [asset.record]);

	const set = (key: keyof Form, value: string) => setForm((f) => ({ ...f, [key]: value }));
	const needsRationale = !!form.riskRating && !form.riskRationale.trim();
	const disabled = !canManage || saving;

	const submit = () => {
		toast.loading(m.SAVING, { id: TOAST_ID });
		const decided = !!form.statusOverride;
		// The expiry is sent only when it changed: a lapsed one cannot be sent again as it stands.
		const expiry = decided ? form.decisionExpiresAt : "";
		const expiryChanged = expiry !== (asset.record?.statusOverride ? day(asset.record.decisionExpiresAt) : "");
		save({
			requestType: "PUT",
			url: "/api/governance/inventory/asset",
			responseDataKey: "data",
			body: JSON.stringify({
				key: asset.key,
				owner: form.owner,
				businessOwner: form.businessOwner,
				purpose: form.purpose,
				useCase: form.useCase,
				riskRating: form.riskRating || null,
				riskRationale: form.riskRationale,
				notes: form.notes,
				reviewedAt: form.reviewedAt || null,
				statusOverride: form.statusOverride || null,
				conditions: decided ? form.conditions : "",
				...(expiryChanged ? { decisionExpiresAt: expiry || null } : {}),
			}),
			successCb: (response?: { record: HumanFields }) => {
				if (response?.record) onSaved(response.record);
				toast.success(m.INVENTORY_SAVED, { id: TOAST_ID });
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: TOAST_ID }),
		});
	};

	return (
		<Panel title={m.INVENTORY_RECORD_TITLE}>
			{!canManage ? (
				<p className="mb-3 flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
					<Lock className="h-3.5 w-3.5" />
					{m.INVENTORY_READ_ONLY}
				</p>
			) : null}
			{asset.decisionExpired && asset.record?.statusOverride ? (
				<p className="mb-3 rounded-sm border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">
					{m.INVENTORY_DECISION_EXPIRED_NOTICE(m.INVENTORY_STATUS_LABELS[asset.record.statusOverride], formatDateTime(asset.record.decisionExpiresAt, { dateStyle: "medium" }))}
				</p>
			) : null}
			<div className="grid gap-4 md:grid-cols-2">
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="inventory-owner">{m.INVENTORY_FIELD_OWNER}</Label>
					<Input id="inventory-owner" value={form.owner} onChange={(e) => set("owner", e.target.value)} disabled={disabled} maxLength={200} placeholder={m.INVENTORY_FIELD_OWNER_PLACEHOLDER} />
				</div>
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="inventory-business-owner">{m.INVENTORY_FIELD_BUSINESS_OWNER}</Label>
					<Input
						id="inventory-business-owner"
						value={form.businessOwner}
						onChange={(e) => set("businessOwner", e.target.value)}
						disabled={disabled}
						maxLength={200}
						placeholder={m.INVENTORY_FIELD_BUSINESS_OWNER_PLACEHOLDER}
					/>
				</div>
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="inventory-use-case">{m.INVENTORY_FIELD_USE_CASE}</Label>
					<Input id="inventory-use-case" value={form.useCase} onChange={(e) => set("useCase", e.target.value)} disabled={disabled} maxLength={200} placeholder={m.INVENTORY_FIELD_USE_CASE_PLACEHOLDER} />
				</div>
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="inventory-reviewed">{m.INVENTORY_FIELD_REVIEWED}</Label>
					<Input id="inventory-reviewed" type="date" value={form.reviewedAt} onChange={(e) => set("reviewedAt", e.target.value)} disabled={disabled} />
				</div>
				<div className="flex flex-col gap-1.5 md:col-span-2">
					<Label htmlFor="inventory-purpose">{m.INVENTORY_FIELD_PURPOSE}</Label>
					<Textarea id="inventory-purpose" rows={2} value={form.purpose} onChange={(e) => set("purpose", e.target.value)} disabled={disabled} maxLength={1000} placeholder={m.INVENTORY_FIELD_PURPOSE_PLACEHOLDER} />
				</div>
				<div className="flex flex-col gap-1.5">
					<Label>{m.INVENTORY_FIELD_RISK}</Label>
					<Select value={form.riskRating || NONE} onValueChange={(v) => set("riskRating", v === NONE ? "" : v)} disabled={disabled}>
						<SelectTrigger aria-label={m.INVENTORY_FIELD_RISK}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={NONE}>{m.INVENTORY_RISK_UNRATED}</SelectItem>
							{RISK_RATINGS.map((r) => (
								<SelectItem key={r} value={r}>
									{m.INVENTORY_RISK_LABELS[r]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</div>
				<div className="flex flex-col gap-1.5">
					<Label>{m.INVENTORY_FIELD_STATUS}</Label>
					<Select value={form.statusOverride || NONE} onValueChange={(v) => set("statusOverride", v === NONE ? "" : v)} disabled={disabled}>
						<SelectTrigger aria-label={m.INVENTORY_FIELD_STATUS}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value={NONE}>{m.INVENTORY_STATUS_FROM_POLICY(m.INVENTORY_STATUS_LABELS[asset.approval])}</SelectItem>
							{STATUS_OVERRIDES.map((st) => (
								<SelectItem key={st} value={st}>
									{m.INVENTORY_STATUS_LABELS[st]}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					{asset.record?.statusOverride && asset.record.decidedAt ? (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_DECIDED_ON(formatDateTime(asset.record.decidedAt, { dateStyle: "medium" }))}</p>
					) : null}
				</div>
				{form.statusOverride ? (
					<>
						<div className="flex flex-col gap-1.5">
							<Label htmlFor="inventory-conditions">{m.INVENTORY_FIELD_CONDITIONS}</Label>
							<Textarea
								id="inventory-conditions"
								rows={2}
								value={form.conditions}
								onChange={(e) => set("conditions", e.target.value)}
								disabled={disabled}
								maxLength={2000}
								placeholder={m.INVENTORY_FIELD_CONDITIONS_PLACEHOLDER}
							/>
						</div>
						<div className="flex flex-col gap-1.5">
							<Label htmlFor="inventory-expires">{m.INVENTORY_FIELD_EXPIRES}</Label>
							<Input id="inventory-expires" type="date" min={tomorrow()} value={form.decisionExpiresAt} onChange={(e) => set("decisionExpiresAt", e.target.value)} disabled={disabled} />
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_FIELD_EXPIRES_HINT}</p>
						</div>
					</>
				) : null}
				<div className="flex flex-col gap-1.5 md:col-span-2">
					<Label htmlFor="inventory-rationale">{m.INVENTORY_FIELD_RATIONALE}</Label>
					<Textarea id="inventory-rationale" rows={2} value={form.riskRationale} onChange={(e) => set("riskRationale", e.target.value)} disabled={disabled} maxLength={2000} />
					{needsRationale && canManage ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.INVENTORY_RISK_NEEDS_RATIONALE}</p> : null}
				</div>
				<div className="flex flex-col gap-1.5 md:col-span-2">
					<Label htmlFor="inventory-notes">{m.INVENTORY_FIELD_NOTES}</Label>
					<Textarea id="inventory-notes" rows={3} value={form.notes} onChange={(e) => set("notes", e.target.value)} disabled={disabled} maxLength={4000} />
				</div>
			</div>
			<div className="mt-4 flex items-center justify-between gap-2">
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{asset.record?.updatedAt ? m.INVENTORY_LAST_UPDATED(formatDateTime(asset.record.updatedAt)) : m.INVENTORY_NEVER_UPDATED}
				</p>
				{canManage ? (
					<DemoReadOnly>
						<Button size="sm" onClick={submit} disabled={disabled || needsRationale}>
							{saving ? m.SAVING : m.INVENTORY_SAVE}
						</Button>
					</DemoReadOnly>
				) : null}
			</div>
		</Panel>
	);
}

export default function AiInventoryAsset({ assetKey }: { assetKey: string }) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const projectId = useRootStore(getCurrentProject)?.id;
	const environment = useRootStore(getCurrentProjectEnvironment);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<Payload>();
	const [record, setRecord] = useState<HumanFields | null | undefined>(undefined);

	const load = useCallback(() => {
		if (!assetKey) return;
		fireRequest({ requestType: "GET", url: `/api/governance/inventory/asset?key=${encodeURIComponent(assetKey)}`, responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [assetKey]);

	useEffect(() => {
		if (pingStatus !== "success") return;
		setRecord(undefined);
		load();
	}, [load, pingStatus, projectId, environment]);

	const back = (
		<Link href="/compliance/ai-inventory" className="text-sm text-stone-600 hover:underline dark:text-stone-300">
			{m.INVENTORY_BACK}
		</Link>
	);

	if (!assetKey) return <div className="flex flex-col gap-3">{back}<p className="text-sm text-stone-500 dark:text-stone-400">{m.INVENTORY_ASSET_NOT_FOUND}</p></div>;
	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	const payload = data as Payload | undefined;
	if (error || !payload?.asset) {
		return (
			<div className="flex flex-col gap-3">
				{back}
				<p className="text-sm text-red-600 dark:text-red-400">{typeof error === "string" ? error : m.INVENTORY_ASSET_NOT_FOUND}</p>
			</div>
		);
	}

	const asset: InventoryAsset = record === undefined ? payload.asset : { ...payload.asset, record, ...effectiveStatus(record, payload.asset.approval, new Date()) };
	// SHIELD: workspace isolation — only the views this workspace (or Settings) holds.
	const views = relatedViews(asset).flatMap((view) => (inWorkspace(view.href) ? [{ ...view, href: inWorkspace(view.href)! }] : []));

	return (
		<div className="flex flex-col gap-4">
			{back}
			<section className="rounded-lg border border-stone-200 bg-white p-4 dark:border-stone-800 dark:bg-stone-900">
				<div className="flex flex-wrap items-start justify-between gap-3">
					<div>
						<div className="text-xs text-stone-500 dark:text-stone-400">{m.INVENTORY_TYPE_LABELS[asset.type]}<AiBuiltInBadge aiClass={asset.aiClass} source={asset.aiClassSource} /></div>
						<h2 className="text-lg font-semibold text-stone-900 dark:text-stone-100" title={asset.key}>
							{assetDisplayName(asset)}
						</h2>
					</div>
					<div className="flex items-center gap-2">
						<StatusBadge status={asset.status} />
						<RiskBadge risk={asset.record?.riskRating} />
						{payload.riskScore ? <RiskScoreBadge score={payload.riskScore.score} level={payload.riskScore.level} /> : null}
						{/* SHIELD: AI intake — ask for approval of an asset nobody approved. */}
						<RequestApprovalLink asset={asset} />
					</div>
				</div>
				<dl className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-4">
					<Fact label={m.INVENTORY_COL_VENDOR} value={vendorName(asset.vendor) || "—"} />
					<Fact label={m.INVENTORY_FACT_FIRST_SEEN} value={formatDateTime(asset.firstSeen)} />
					<Fact label={m.INVENTORY_FACT_LAST_SEEN} value={asset.active ? formatDateTime(asset.lastSeen) : m.INVENTORY_NOT_SEEN_FOR(payload.lookbackDays)} />
					<Fact label={m.INVENTORY_FACT_DETECTED} value={formatDateTime(asset.record?.detectedAt)} />
					<Fact label={m.INVENTORY_COL_PEOPLE} value={(asset.people.length || asset.reportedUsers).toLocaleString()} />
					<Fact label={m.INVENTORY_COL_MACHINES} value={asset.machines.length.toLocaleString()} />
					<Fact label={m.INVENTORY_FACT_USAGE} value={m.INVENTORY_USAGE_SUMMARY(asset.usage)} />
					<Fact label={m.INVENTORY_FACT_APPROVAL} value={m.INVENTORY_APPROVAL_REASON[asset.approvalReason]} />
				</dl>
				{asset.outside.length ? (
					<div className="mt-4 rounded-sm border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
						<p className="font-medium">{m.INVENTORY_OUTSIDE_TITLE}</p>
						<ul className="mt-1 list-disc pl-5">
							{asset.outside.map((o) => (
								<li key={`${o.vendor}|${o.model}`}>{m.INVENTORY_OUTSIDE_ITEM(vendorName(o.vendor), o.model, o.reason)}</li>
							))}
						</ul>
					</div>
				) : null}
				{asset.findings.keyIssues?.length || asset.findings.accessFindings ? (
					<div className="mt-3 rounded-sm border border-amber-200 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">
						{asset.findings.keyIssues?.length ? <p>{m.INVENTORY_KEY_ISSUES(asset.findings.keyIssues.map((i) => m.INVENTORY_KEY_ISSUE_LABELS[i] || i).join(", "))}</p> : null}
						{asset.findings.accessFindings ? <p>{m.INVENTORY_ACCESS_FINDINGS(asset.findings.accessFindings)}</p> : null}
					</div>
				) : null}
				{views.length ? (
					<div className="mt-3 flex flex-wrap gap-3 text-sm">
						{views.map((v) => (
							<Link key={v.id} href={v.href} className="inline-flex items-center gap-1 text-stone-700 hover:underline dark:text-stone-300">
								{m.INVENTORY_VIEW_LABELS[v.id]}
								<ArrowUpRight className="h-3.5 w-3.5" />
							</Link>
						))}
					</div>
				) : null}
			</section>

			<RiskScoreBreakdown score={payload.riskScore ?? null} threshold={payload.scoreThreshold ?? 70} risks={payload.risks ?? null} assetKey={asset.key} />

			<AssetLifecycle assetKey={asset.key} />
			{/* SHIELD: the asset's impact assessment (Compliance's; a teaser without it). */}
			<CrossModulePanel api="/api/governance/impact-assessments" method="GET" what="impact">
				<ImpactAssessmentCard assetKey={asset.key} reloadKey={`${projectId || ""}:${environment || ""}`} />
			</CrossModulePanel>

			{/* SHIELD: NAIC AI system register — the NAIC profile and risk tier (Compliance's; a teaser without it). */}
			{asset.type !== "api_key" && asset.type !== "vendor" ? (
				<CrossModulePanel api="/api/governance/ai-systems/profile" method="GET" what="ai_system">
					<AiSystemProfilePanel assetKey={asset.key} reloadKey={`${projectId || ""}:${environment || ""}`} />
				</CrossModulePanel>
			) : null}

			{/* SHIELD: AI tool, AI built in or not AI, as this environment classifies the app. */}
			<AppClassControl asset={asset} canManage={payload.canManage} onChanged={load} />

			<RecordForm asset={asset} canManage={payload.canManage} onSaved={setRecord} />

			<Panel title={m.INVENTORY_EVIDENCE_TITLE}>
				<EvidenceTable rows={asset.evidence} />
			</Panel>

			<div className="grid gap-4 lg:grid-cols-2">
				<Panel title={m.INVENTORY_PEOPLE_TITLE(asset.people.length)}>
					<NameList kind="person" names={asset.people} reported={asset.reportedUsers} labels={payload.names} />
				</Panel>
				<Panel title={m.INVENTORY_MACHINES_TITLE(asset.machines.length)}>
					<NameList kind="computer" names={asset.machines} />
				</Panel>
			</div>

			{/* SHIELD: AI software inventory — software, models and MCP servers can be installed. */}
			{asset.type === "tool" || asset.type === "mcp_server" || asset.type === "model" ? (
				<Panel title={m.INVENTORY_INSTALLS_TITLE(asset.installs?.length ?? 0)}>
					<AiInventoryInstalls installs={asset.installs} names={payload.names} />
				</Panel>
			) : null}

			{payload.related.length ? (
				<Panel title={m.INVENTORY_RELATED_TITLE}>
					<ul className="space-y-1.5 text-sm">
						{payload.related.map((r) => (
							<li key={r.key} className="flex items-center justify-between gap-2">
								<Link href={assetHref(r.key)} className="truncate text-stone-800 hover:underline dark:text-stone-200">
									{assetDisplayName(r)} <span className="text-xs text-stone-500 dark:text-stone-400">· {m.INVENTORY_TYPE_LABELS[r.type]}</span>
								</Link>
								<StatusBadge status={r.status} />
							</li>
						))}
					</ul>
				</Panel>
			) : null}
		</div>
	);
}
