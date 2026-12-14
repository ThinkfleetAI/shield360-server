"use client";

/**
 * SHIELD: the rule engine's list — every rule, match rules (per request) and
 * detection rules (over time) together, with their kind, status, last run,
 * last match and errors — and the template library beside it.
 *
 * What the screen offers is presentation; every change is authorised on the
 * server. A read-only caller sees everything and changes nothing.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Plus, TrashIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import ConfirmationModal from "@/components/common/confirmation-modal";
import { Empty, Failed, Forbidden, Loading, SeverityBadge, useScopeKey } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import { DETECTION_KINDS, type DetectionRuleView } from "@/lib/platform/detections/types";
import type { Rule } from "@/types/rule-engine";
import { getRequestHeaders } from "@/utils/api";
import {
	KindBadge,
	ROW_CLASSES,
	StatusDot,
	TABLE_CLASSES,
	TD_CLASSES,
	TH_CLASSES,
	// SHIELD: change control — changes may wait for approval.
	detectionChange,
	useDetectionData,
	when,
	type DetectionList,
	type RuleKindKey,
} from "./parts";
import DetectionTemplates from "./templates";

/** The rule engine's own match rules; the route answers with the list itself, not { data }. */
function useMatchRules(): [Rule[] | null, boolean, () => void] {
	const scopeKey = useScopeKey();
	const [rules, setRules] = useState<Rule[] | null>(null);
	const [failed, setFailed] = useState(false);
	const fetchNow = useCallback(() => {
		if (scopeKey === null) return;
		fetch("/api/rule-engine/rules", { cache: "no-store", headers: getRequestHeaders() })
			.then(async (response) => {
				const body = await response.json().catch(() => null);
				if (!response.ok || !Array.isArray(body)) throw new Error();
				setRules(body as Rule[]);
				setFailed(false);
			})
			.catch(() => {
				setRules([]);
				setFailed(true);
			});
	}, [scopeKey]);
	useEffect(() => {
		fetchNow();
	}, [fetchNow]);
	return [rules, failed, fetchNow];
}

type Row =
	| { type: "match"; id: string; name: string; description: string; kind: RuleKindKey; on: boolean; createdAt: string; rule: Rule }
	| { type: "detection"; id: string; name: string; description: string; kind: RuleKindKey; on: boolean; createdAt: string; rule: DetectionRuleView };

export default function RuleEngineWorkspace({ refreshKey }: { refreshKey?: number }) {
	const m = getMessage();
	const router = useRouter();
	const [tab, setTab] = useState("rules");
	const [kindFilter, setKindFilter] = useState<"all" | RuleKindKey>("all");
	const [detections, reloadDetections] = useDetectionData<DetectionList>("/api/rule-engine/detections");
	const [matchRules, matchFailed, reloadMatch] = useMatchRules();
	const [busy, setBusy] = useState<string | null>(null);

	useEffect(() => {
		if (refreshKey) reloadMatch();
	}, [refreshKey, reloadMatch]);

	const canManage = detections.state === "ready" && detections.data.canManage;

	const rows: Row[] = useMemo(() => {
		const out: Row[] = [];
		for (const rule of matchRules || []) {
			out.push({ type: "match", id: rule.id, name: rule.name, description: rule.description, kind: "match", on: rule.status === "ACTIVE", createdAt: rule.created_at, rule });
		}
		if (detections.state === "ready") {
			for (const rule of detections.data.rules) {
				out.push({ type: "detection", id: rule.id, name: rule.name, description: rule.description, kind: rule.kind, on: rule.enabled, createdAt: rule.createdAt, rule });
			}
		}
		return out.filter((r) => kindFilter === "all" || r.kind === kindFilter);
	}, [matchRules, detections, kindFilter]);

	const toggle = async (rule: DetectionRuleView, enabled: boolean) => {
		setBusy(rule.id);
		try {
			// SHIELD: change control — with approval required this waits for it.
			const { submitted } = await detectionChange(`/api/rule-engine/detections/${encodeURIComponent(rule.id)}`, { method: "PATCH", body: JSON.stringify({ enabled }) });
			toast.success(submitted ? m.CHANGE_SUBMITTED_TOAST : enabled ? m.DETECTION_ENABLED_TOAST : m.DETECTION_DISABLED_TOAST, { id: "detections" });
			reloadDetections();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.DETECTION_SAVE_FAILED, { id: "detections" });
		} finally {
			setBusy(null);
		}
	};

	const remove = async ({ id, type }: { id: string; type: Row["type"] }) => {
		setBusy(id);
		try {
			let submitted = false;
			if (type === "detection") {
				// SHIELD: change control — with approval required the delete waits for it.
				({ submitted } = await detectionChange(`/api/rule-engine/detections/${encodeURIComponent(id)}`, { method: "DELETE" }));
				reloadDetections();
			} else {
				const response = await fetch(`/api/rule-engine/rules/${encodeURIComponent(id)}`, { method: "DELETE", headers: getRequestHeaders() });
				if (!response.ok) throw new Error(m.DETECTION_DELETE_FAILED);
				reloadMatch();
			}
			toast.success(submitted ? m.CHANGE_SUBMITTED_TOAST : m.DETECTION_DELETED_TOAST, { id: "detections" });
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.DETECTION_DELETE_FAILED, { id: "detections" });
		} finally {
			setBusy(null);
		}
	};

	const newDetection = (kind: string) => router.push(`/rule-engine/detections/new?kind=${encodeURIComponent(kind)}`);

	const list = () => {
		if (detections.state === "loading" || matchRules === null) return <Loading />;
		if (detections.state === "error") return <Failed message={detections.message} onRetry={reloadDetections} />;
		return (
			<div className="space-y-3">
				{detections.state === "forbidden" ? <Forbidden message={detections.message} /> : null}
				{matchFailed ? <Failed message={m.DETECTION_MATCH_RULES_FAILED} onRetry={reloadMatch} /> : null}
				{rows.length === 0 ? (
					<Empty
						action={
							canManage ? (
								<Button size="sm" variant="outline" onClick={() => setTab("templates")}>
									{m.DETECTION_BROWSE_TEMPLATES}
								</Button>
							) : undefined
						}
					>
						{kindFilter === "all" ? m.DETECTION_EMPTY : m.DETECTION_EMPTY_FILTERED}
					</Empty>
				) : (
					<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
						<table className={TABLE_CLASSES}>
							<thead>
								<tr>
									<th className={TH_CLASSES}>{m.RULE_ENGINE_NAME}</th>
									<th className={TH_CLASSES}>{m.DETECTION_COLUMN_KIND}</th>
									<th className={TH_CLASSES}>{m.RULE_ENGINE_STATUS}</th>
									<th className={TH_CLASSES}>{m.DETECTION_COLUMN_SEVERITY}</th>
									<th className={TH_CLASSES}>{m.DETECTION_COLUMN_LAST_RUN}</th>
									<th className={TH_CLASSES}>{m.DETECTION_COLUMN_LAST_MATCH}</th>
									<th className={TH_CLASSES}>
										<span className="sr-only">{m.ACTIONS}</span>
									</th>
								</tr>
							</thead>
							<tbody>
								{rows.map((row) => {
									const href = row.type === "match" ? `/rule-engine/${row.id}` : `/rule-engine/detections/${row.id}`;
									return (
										<tr key={`${row.type}:${row.id}`} className={`${ROW_CLASSES} cursor-pointer hover:bg-stone-50 dark:hover:bg-stone-800/50`} onClick={() => router.push(href)}>
											<td className={TD_CLASSES}>
												<div className="font-medium text-stone-900 dark:text-stone-100">{row.name}</div>
												{row.description ? <div className="max-w-md truncate text-xs text-stone-500 dark:text-stone-400">{row.description}</div> : null}
												{row.type === "detection" && row.rule.lastError ? (
													<div className="mt-1 max-w-md truncate text-xs text-red-700 dark:text-red-400" title={row.rule.lastError}>
														{m.DETECTION_LAST_ERROR(row.rule.lastError)}
													</div>
												) : null}
											</td>
											<td className={TD_CLASSES}>
												<KindBadge kind={row.kind} />
											</td>
											<td className={TD_CLASSES} onClick={(e) => e.stopPropagation()}>
												{row.type === "detection" ? (
													<label className="inline-flex items-center gap-2">
														<Switch
															checked={row.on}
															disabled={!canManage || busy === row.id}
															onCheckedChange={(checked) => toggle(row.rule, checked)}
															aria-label={m.DETECTION_TOGGLE_LABEL(row.name)}
														/>
														<span className="text-xs text-stone-600 dark:text-stone-300">{row.on ? m.DETECTION_STATUS_ON : m.DETECTION_STATUS_OFF}</span>
													</label>
												) : (
													<StatusDot on={row.on} label={row.on ? m.DETECTION_STATUS_ACTIVE : m.DETECTION_STATUS_INACTIVE} />
												)}
											</td>
											<td className={TD_CLASSES}>{row.type === "detection" ? <SeverityBadge severity={row.rule.severity} /> : <span className="text-stone-400">—</span>}</td>
											<td className={`${TD_CLASSES} whitespace-nowrap text-xs`}>{row.type === "detection" ? when(row.rule.lastRunAt) : m.DETECTION_PER_REQUEST}</td>
											<td className={`${TD_CLASSES} whitespace-nowrap text-xs`}>
												{row.type === "detection" ? (row.rule.lastMatchAt ? `${when(row.rule.lastMatchAt)} · ${m.DETECTION_MATCH_COUNT(row.rule.lastMatchCount)}` : m.DETECTION_NEVER) : "—"}
											</td>
											<td className={TD_CLASSES} onClick={(e) => e.stopPropagation()}>
												{canManage || row.type === "match" ? (
													<ConfirmationModal handleYes={remove} title={m.DETECTION_DELETE_CONFIRM} subtitle={row.type === "match" ? m.RULE_ENGINE_DELETE_WARNING : m.DETECTION_DELETE_WARNING} params={{ id: row.id, type: row.type }}>
														<TrashIcon aria-label={m.DETECTION_DELETE_LABEL} className="w-4 cursor-pointer text-stone-400 transition-colors hover:text-red-500 dark:text-stone-500 dark:hover:text-red-400" />
													</ConfirmationModal>
												) : null}
											</td>
										</tr>
									);
								})}
							</tbody>
						</table>
					</div>
				)}
			</div>
		);
	};

	return (
		<Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col overflow-hidden">
			<div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 px-4 py-2 dark:border-stone-800">
				<TabsList className="h-auto flex-wrap justify-start">
					<TabsTrigger value="rules">{m.DETECTION_TAB_RULES}</TabsTrigger>
					<TabsTrigger value="templates">{m.DETECTION_TAB_TEMPLATES}</TabsTrigger>
				</TabsList>
				<div className="flex items-center gap-2">
					{tab === "rules" ? (
						<select
							aria-label={m.DETECTION_FILTER_KIND}
							className="h-8 rounded-md border border-stone-200 bg-white px-2 text-xs text-stone-900 dark:border-stone-800 dark:bg-stone-950 dark:text-stone-100"
							value={kindFilter}
							onChange={(e) => setKindFilter(e.target.value as typeof kindFilter)}
						>
							<option value="all">{m.DETECTION_FILTER_ALL}</option>
							<option value="match">{m.DETECTION_KIND_MATCH}</option>
							{DETECTION_KINDS.map((k) => (
								<option key={k} value={k}>
									{m.DETECTION_KIND_LABELS[k]}
								</option>
							))}
						</select>
					) : null}
					{canManage ? (
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button size="sm" variant="outline" className="h-8">
									<Plus className="mr-1 h-3.5 w-3.5" aria-hidden />
									{m.DETECTION_NEW}
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end">
								{DETECTION_KINDS.map((k) => (
									<DropdownMenuItem key={k} onSelect={() => newDetection(k)}>
										<div>
											<div className="text-sm">{m.DETECTION_KIND_LABELS[k]}</div>
											<div className="text-xs text-stone-500 dark:text-stone-400">{m.DETECTION_KIND_HELP[k]}</div>
										</div>
									</DropdownMenuItem>
								))}
							</DropdownMenuContent>
						</DropdownMenu>
					) : null}
				</div>
			</div>
			<TabsContent value="rules" className="mt-0 min-h-0 flex-1 overflow-y-auto p-4">
				{list()}
			</TabsContent>
			<TabsContent value="templates" className="mt-0 min-h-0 flex-1 overflow-y-auto p-4">
				<DetectionTemplates onChanged={reloadDetections} />
			</TabsContent>
		</Tabs>
	);
}
