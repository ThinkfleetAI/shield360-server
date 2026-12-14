"use client";

/**
 * SHIELD: Govern → Impact assessments.
 *
 * Every AI system that needs an impact assessment (ISO/IEC 42001 A.5.2–A.5.5)
 * and every asset that has one, in the current environment: its current
 * approved version and when it is next due for review, and the version being
 * worked on. Opening one shows the facts Shield360 observed, the judgements
 * and the sign-off (impact-assessment-detail.tsx). ?assessment=<id> (the link
 * alerts carry) opens that version; ?asset=<key> opens the asset's latest.
 */

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronRight, Lock, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import IntermediateState from "@/components/(playground)/intermediate-state";
import { Panel, Tile } from "@/components/(playground)/compliance/parts";
import { AssessmentStatusBadge, BADGE, OVERDUE_BADGE, ResidualBadge, reviewDay } from "@/components/(playground)/compliance/impact-assessment-parts";
import ImpactAssessmentDetail from "@/components/(playground)/compliance/impact-assessment-detail";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import type { AssessmentSummary, AssetAssessmentRow } from "@/lib/platform/governance/impact/types";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type ListData = { assets: AssetAssessmentRow[]; summary: AssessmentSummary; scopeUnavailable: boolean; canManage: boolean };

const TOAST = "impact-assessments";
const ROUTE = "/compliance/impact-assessments";

/** The version a row opens: the one being worked on, else the current one. */
const openTarget = (row: AssetAssessmentRow) => row.open?.id ?? row.current?.id ?? null;

export default function ImpactAssessments() {
	const m = getMessage();
	const router = useRouter();
	const searchParams = useSearchParams();
	const pingStatus = useRootStore(getPingStatus);
	const projectId = useRootStore(getCurrentProject)?.id;
	const environment = useRootStore(getCurrentProjectEnvironment);
	const { data, error, fireRequest, isFetched, isLoading, reset } = useFetchWrapper<ListData>();
	const starter = useFetchWrapper<{ assessment: { id: string } }>();
	const [selected, setSelected] = useState(() => searchParams.get("assessment") || "");
	const [assetParam] = useState(() => searchParams.get("asset") || "");
	const [version, setVersion] = useState(0);
	const [starting, setStarting] = useState("");

	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: "/api/governance/impact-assessments", responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, []);

	// Another project or environment never shows the previous one's assessments.
	useEffect(() => {
		reset();
		setSelected((s) => (s && searchParams.get("assessment") === s ? s : ""));
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [reset, projectId, environment]);
	useEffect(() => {
		if (pingStatus !== "success") return;
		load();
	}, [load, pingStatus, projectId, environment, version]);

	const select = useCallback(
		(id: string) => {
			setSelected(id);
			router.replace(id ? `${ROUTE}?assessment=${encodeURIComponent(id)}` : ROUTE, { scroll: false });
		},
		[router]
	);

	const list = data as ListData | null;
	// ?asset= opens that asset's version once the list is in.
	useEffect(() => {
		if (!assetParam || selected || !list) return;
		const row = list.assets.find((a) => a.assetKey === assetParam);
		const target = row ? openTarget(row) : null;
		if (target) select(target);
	}, [assetParam, list, selected, select]);

	const start = (assetKey: string) => {
		setStarting(assetKey);
		starter.fireRequest({
			requestType: "POST",
			url: "/api/governance/impact-assessments",
			responseDataKey: "data",
			body: JSON.stringify({ assetKey }),
			successCb: (res) => {
				setStarting("");
				toast.success(m.IMPACT_STARTED, { id: TOAST });
				setVersion((v) => v + 1);
				const id = (res as { assessment?: { id: string } } | undefined)?.assessment?.id;
				if (id) select(id);
			},
			failureCb: (message?: string) => {
				setStarting("");
				toast.error(message || m.IMPACT_SAVE_FAILED, { id: TOAST });
			},
		});
	};

	if (pingStatus !== "success" || (!isFetched && isLoading)) return <IntermediateState type="loading" />;
	if (error && !list) {
		return (
			<div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-300">
				<p>{typeof error === "string" ? error : m.IMPACT_LOAD_FAILED}</p>
				<Button size="sm" variant="outline" className="mt-2" onClick={load}>
					{m.CONTROLS_RETRY}
				</Button>
			</div>
		);
	}
	if (!list) return <IntermediateState type="loading" />;
	const s = list.summary;

	return (
		<div className="flex flex-col gap-4">
			<p className="text-sm text-stone-600 dark:text-stone-300">{m.IMPACT_INTRO}</p>
			<div className="grid grid-cols-2 gap-3 md:grid-cols-5">
				<Tile label={m.IMPACT_TILE_IN_SCOPE} value={s.inScope} />
				<Tile label={m.IMPACT_TILE_ASSESSED} value={s.assessed} tone={s.inScope && s.assessed === s.inScope ? "text-emerald-600 dark:text-emerald-400" : undefined} />
				<Tile label={m.IMPACT_TILE_OVERDUE} value={s.overdue} tone={s.overdue ? "text-red-600 dark:text-red-400" : undefined} />
				<Tile label={m.IMPACT_TILE_MISSING} value={s.missing} tone={s.missing ? "text-amber-600 dark:text-amber-400" : undefined} />
				<Tile label={m.IMPACT_TILE_IN_REVIEW} value={s.inReview} />
			</div>
			{list.scopeUnavailable ? (
				<p className="rounded-sm border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">{m.IMPACT_SCOPE_UNAVAILABLE}</p>
			) : null}
			{isLoading ? <span className="text-xs text-stone-500 dark:text-stone-400">{m.CONTROLS_REFRESHING}</span> : null}

			<Panel title={m.IMPACT_PANEL_TITLE(list.assets.length)}>
				{!list.assets.length ? (
					<div className="flex flex-col gap-1 text-sm text-stone-500 dark:text-stone-400" data-testid="impact-empty">
						<p>{m.IMPACT_EMPTY}</p>
						<Link href="/compliance/ai-inventory" className="w-fit text-sky-700 hover:underline dark:text-sky-400">
							{m.IMPACT_EMPTY_LINK}
						</Link>
					</div>
				) : (
					<ul data-testid="impact-list">
						{list.assets.map((row) => {
							const target = openTarget(row);
							const active = !!target && target === selected;
							return (
								<li key={row.assetKey} className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-stone-100 py-2.5 last:border-0 dark:border-stone-800/60">
									<button
										type="button"
										disabled={!target}
										onClick={() => target && select(active ? "" : target)}
										aria-expanded={active}
										className={`flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1 text-left ${target ? "hover:bg-stone-50 dark:hover:bg-stone-800/40" : "cursor-default"} ${active ? "bg-stone-50 dark:bg-stone-800/40" : ""}`}
									>
										<ChevronRight className={`h-4 w-4 shrink-0 ${target ? "text-stone-400 dark:text-stone-500" : "text-transparent"}`} />
										<span className="min-w-0 flex-1">
											<span className="block truncate text-sm font-medium text-stone-900 dark:text-stone-100">{row.assetName}</span>
											<span className="block text-xs text-stone-500 dark:text-stone-400">
												{m.INVENTORY_TYPE_LABELS[row.assetType] || row.assetType}
												{/* SHIELD: "needs an assessment" only while it has no approved one. */}
												{row.inScope && !row.current ? ` · ${m.IMPACT_IN_SCOPE}` : ""}
												{row.versions ? ` · ${m.IMPACT_VERSIONS_COUNT(row.versions)}` : ""}
											</span>
										</span>
										{row.current ? (
											<span className="flex items-center gap-2">
												<span className={`${BADGE} bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300`}>{m.IMPACT_CURRENT_VERSION(row.current.version)}</span>
												<ResidualBadge level={row.current.residualRisk} />
												{row.current.overdue ? (
													<span className={OVERDUE_BADGE}>{m.IMPACT_OVERDUE_SINCE(reviewDay(row.current.nextReviewDate))}</span>
												) : (
													<span className="text-xs text-stone-500 dark:text-stone-400">{m.IMPACT_NEXT_REVIEW_ON(reviewDay(row.current.nextReviewDate))}</span>
												)}
											</span>
										) : (
											<span className={`text-xs ${row.inScope ? "font-medium text-amber-700 dark:text-amber-400" : "text-stone-500 dark:text-stone-400"}`}>{m.IMPACT_NOT_APPROVED_YET}</span>
										)}
										{row.open ? (
											<span className="flex items-center gap-1.5 text-xs text-stone-500 dark:text-stone-400">
												{m.IMPACT_VERSION_LABEL(row.open.version)}
												<AssessmentStatusBadge status={row.open.status} />
											</span>
										) : null}
									</button>
									{!row.open ? (
										list.canManage ? (
											<DemoReadOnly>
												<Button size="sm" variant={row.current ? "outline" : "default"} disabled={starting === row.assetKey} onClick={() => start(row.assetKey)}>
													<Plus className="mr-1.5 h-3.5 w-3.5" />
													{row.current ? m.IMPACT_START_NEW_VERSION : m.IMPACT_START}
												</Button>
											</DemoReadOnly>
										) : (
											<Button size="sm" variant="outline" disabled title={m.IMPACT_READ_ONLY}>
												<Lock className="mr-1.5 h-3.5 w-3.5" />
												{row.current ? m.IMPACT_START_NEW_VERSION : m.IMPACT_START}
											</Button>
										)
									) : null}
								</li>
							);
						})}
					</ul>
				)}
			</Panel>

			{selected ? (
				<ImpactAssessmentDetail
					id={selected}
					reloadKey={`${projectId || ""}:${environment || ""}`}
					onChanged={() => setVersion((v) => v + 1)}
					onSelect={select}
					liveTypes={Object.fromEntries(list.assets.map((r) => [r.assetKey, r.assetType]))}
				/>
			) : null}
		</div>
	);
}
