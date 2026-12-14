"use client";

/**
 * SHIELD: NAIC AI system register — AI inventory → Risk tiering: the
 * organisation's materiality threshold and risk criteria (organisation-wide),
 * how the inherent tier is worked out, and the environment's AI systems
 * tiered high.
 */

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Lock } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel } from "@/components/(playground)/compliance/parts";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import { TierBadge } from "@/components/(playground)/compliance/ai-system-profile";
import getMessage from "@/constants/messages";
import type { RiskMethodology, SystemProfile, TierResult } from "@/lib/platform/governance/ai-systems/types";
import { assetDisplayName } from "@/lib/platform/governance/inventory/display";
import { assetHref } from "@/lib/platform/governance/inventory/links";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type SystemRow = SystemProfile & { inherent: TierResult; effectiveRisk: string | null; asset: { type: string; name: string } | null };

type Form = { materialityAmount: string; materialityCurrency: string; materialityBasis: string; materialitySetBy: string; materialitySetOn: string; riskCriteria: string };

const formOf = (m: RiskMethodology): Form => ({
	materialityAmount: m.materialityAmount === null ? "" : String(m.materialityAmount),
	materialityCurrency: m.materialityCurrency || "USD",
	materialityBasis: m.materialityBasis,
	materialitySetBy: m.materialitySetBy,
	materialitySetOn: m.materialitySetOn ?? "",
	riskCriteria: m.riskCriteria,
});

function MethodologyForm() {
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const projectId = useRootStore(getCurrentProject)?.id;
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<{ methodology: RiskMethodology; canManage: boolean }>();
	const { fireRequest: save, isLoading: saving } = useFetchWrapper<{ methodology: RiskMethodology }>();
	const [form, setForm] = useState<Form | null>(null);
	const [updatedAt, setUpdatedAt] = useState<string | null>(null);

	useEffect(() => {
		if (pingStatus !== "success") return;
		fireRequest({ requestType: "GET", url: "/api/governance/ai-systems/methodology", responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [pingStatus, projectId]);
	useEffect(() => {
		if (data?.methodology) {
			setForm(formOf(data.methodology));
			setUpdatedAt(data.methodology.updatedAt);
		}
	}, [data]);

	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error || !form || !data) {
		return (
			<Panel title={m.RISK_TIERING_METHODOLOGY_TITLE}>
				<p className="text-sm text-red-600 dark:text-red-400">{typeof error === "string" ? error : m.RISK_TIERING_LOAD_FAILED}</p>
			</Panel>
		);
	}
	const canManage = data.canManage;
	const disabled = !canManage || saving;
	const set = (key: keyof Form, value: string) => setForm((f) => (f ? { ...f, [key]: value } : f));
	const submit = () => {
		toast.loading(m.SAVING, { id: "risk-tiering" });
		const amount = form.materialityAmount.trim() === "" ? null : form.materialityAmount.replace(/[,\s]/g, "");
		save({
			requestType: "PUT",
			url: "/api/governance/ai-systems/methodology",
			responseDataKey: "data",
			body: JSON.stringify({ ...form, materialityAmount: amount === null ? null : Number(amount), materialitySetOn: form.materialitySetOn || null }),
			successCb: (res?: { methodology: RiskMethodology }) => {
				if (res?.methodology) {
					setForm(formOf(res.methodology));
					setUpdatedAt(res.methodology.updatedAt);
				}
				toast.success(m.RISK_TIERING_SAVED, { id: "risk-tiering" });
			},
			failureCb: (err?: string) => toast.error(err || m.OPERATION_FAILED, { id: "risk-tiering" }),
		});
	};

	return (
		<Panel title={m.RISK_TIERING_METHODOLOGY_TITLE}>
			<p className="mb-3 text-xs text-stone-500 dark:text-stone-400">{m.RISK_TIERING_METHODOLOGY_HINT}</p>
			{!canManage ? (
				<p className="mb-3 flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
					<Lock className="h-3.5 w-3.5" />
					{m.RISK_TIERING_READ_ONLY}
				</p>
			) : null}
			<div className="grid gap-4 md:grid-cols-[1fr_8rem_1fr]">
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="materiality-amount">{m.RISK_TIERING_FIELD_AMOUNT}</Label>
					<Input id="materiality-amount" inputMode="decimal" value={form.materialityAmount} onChange={(e) => set("materialityAmount", e.target.value)} disabled={disabled} />
				</div>
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="materiality-currency">{m.RISK_TIERING_FIELD_CURRENCY}</Label>
					<Input id="materiality-currency" value={form.materialityCurrency} onChange={(e) => set("materialityCurrency", e.target.value.toUpperCase())} disabled={disabled} maxLength={3} />
				</div>
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="materiality-set-on">{m.RISK_TIERING_FIELD_SET_ON}</Label>
					<Input id="materiality-set-on" type="date" value={form.materialitySetOn} onChange={(e) => set("materialitySetOn", e.target.value)} disabled={disabled} />
				</div>
				<div className="flex flex-col gap-1.5 md:col-span-3">
					<Label htmlFor="materiality-set-by">{m.RISK_TIERING_FIELD_SET_BY}</Label>
					<Input id="materiality-set-by" value={form.materialitySetBy} onChange={(e) => set("materialitySetBy", e.target.value)} disabled={disabled} maxLength={200} />
				</div>
				<div className="flex flex-col gap-1.5 md:col-span-3">
					<Label htmlFor="materiality-basis">{m.RISK_TIERING_FIELD_BASIS}</Label>
					<Textarea id="materiality-basis" rows={3} value={form.materialityBasis} onChange={(e) => set("materialityBasis", e.target.value)} disabled={disabled} maxLength={4000} />
				</div>
				<div className="flex flex-col gap-1.5 md:col-span-3">
					<Label htmlFor="risk-criteria">{m.RISK_TIERING_FIELD_CRITERIA}</Label>
					<Textarea id="risk-criteria" rows={4} value={form.riskCriteria} onChange={(e) => set("riskCriteria", e.target.value)} disabled={disabled} maxLength={4000} />
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.RISK_TIERING_FIELD_CRITERIA_HINT}</p>
				</div>
			</div>
			<div className="mt-4 flex items-center justify-between gap-2">
				<p className="text-xs text-stone-500 dark:text-stone-400">{updatedAt ? m.RISK_TIERING_LAST_UPDATED(formatDateTime(updatedAt)) : m.INVENTORY_NEVER_UPDATED}</p>
				{canManage ? (
					<DemoReadOnly>
						<Button size="sm" onClick={submit} disabled={disabled}>
							{saving ? m.SAVING : m.RISK_TIERING_SAVE}
						</Button>
					</DemoReadOnly>
				) : null}
			</div>
		</Panel>
	);
}

function HighRiskSystems() {
	const m = getMessage();
	const pingStatus = useRootStore(getPingStatus);
	const projectId = useRootStore(getCurrentProject)?.id;
	const environment = useRootStore(getCurrentProjectEnvironment);
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<{ systems: SystemRow[] }>();
	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: "/api/governance/ai-systems?tier=high", responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);
	useEffect(() => {
		if (pingStatus === "success") load();
	}, [load, pingStatus, projectId, environment]);

	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	const systems = data?.systems ?? [];
	return (
		<Panel title={m.RISK_TIERING_HIGH_TITLE(systems.length)}>
			{error ? (
				<p className="text-sm text-red-600 dark:text-red-400">{typeof error === "string" ? error : m.OPERATION_FAILED}</p>
			) : !systems.length ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.RISK_TIERING_HIGH_EMPTY}</p>
			) : (
				<div className="overflow-x-auto">
					<table className="w-full text-left text-sm">
						<thead className="text-xs text-stone-500 dark:text-stone-400">
							<tr className="border-b border-stone-200 dark:border-stone-800">
								<th className="py-2 pr-3 font-medium">{m.RISK_TIERING_COL_SYSTEM}</th>
								<th className="py-2 pr-3 font-medium">{m.RISK_TIERING_COL_AREAS}</th>
								<th className="py-2 pr-3 font-medium">{m.RISK_TIERING_COL_INHERENT}</th>
								<th className="py-2 pr-3 font-medium">{m.RISK_TIERING_COL_REPORTED}</th>
								<th className="py-2 pr-3 font-medium">{m.RISK_TIERING_COL_RESIDUAL}</th>
							</tr>
						</thead>
						<tbody className="text-stone-800 dark:text-stone-200">
							{systems.map((s) => (
								<tr key={s.assetKey} className="border-b border-stone-100 align-top last:border-0 dark:border-stone-800/60">
									<td className="py-2 pr-3">
										<Link href={assetHref(s.assetKey)} className="font-medium hover:underline">
											{s.asset ? assetDisplayName(s.asset) : s.name || s.assetKey}
										</Link>
										<div className="text-xs text-stone-500 dark:text-stone-400">{m.NAIC_KIND_LABELS[s.kind]}</div>
									</td>
									<td className="py-2 pr-3 text-xs">{s.operationAreas.map((a) => m.NAIC_OPERATION_AREA_LABELS[a] || a).join("; ") || "—"}</td>
									<td className="py-2 pr-3">
										<TierBadge tier={s.inherent.tier} />
									</td>
									<td className="py-2 pr-3">
										<TierBadge tier={s.effectiveRisk} />
									</td>
									<td className="py-2 pr-3">{s.residualRisk ? <TierBadge tier={s.residualRisk} /> : <span className="text-xs text-stone-400 dark:text-stone-500">{m.RISK_TIERING_NOT_SET}</span>}</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			)}
		</Panel>
	);
}

export default function RiskTiering() {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-4">
			<MethodologyForm />
			<Panel title={m.RISK_TIERING_METHOD_TITLE}>
				<div className="flex flex-col gap-2 text-sm text-stone-700 dark:text-stone-300">
					{m.RISK_TIERING_METHOD_BODY.map((p) => (
						<p key={p}>{p}</p>
					))}
				</div>
			</Panel>
			<HighRiskSystems />
		</div>
	);
}
