"use client";

/**
 * SHIELD: an AI inventory asset's impact assessment — its current approved
 * version and next review, the version being worked on, and "Start
 * assessment" for someone who may manage assessments. The server checks the
 * permission when one is started.
 */

import Link from "next/link";
import { useCallback, useEffect } from "react";
import { useRouter } from "next/navigation";
import { Lock, Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/(playground)/compliance/parts";
import { AssessmentStatusBadge, OVERDUE_BADGE, ResidualBadge, reviewDay } from "@/components/(playground)/compliance/impact-assessment-parts";
import DemoReadOnly from "@/components/(playground)/demo/demo-read-only";
import getMessage from "@/constants/messages";
import { assessmentHref, type AssetAssessmentRow } from "@/lib/platform/governance/impact/types";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type ListData = { assets: AssetAssessmentRow[]; canManage: boolean };

export default function ImpactAssessmentCard({ assetKey, reloadKey }: { assetKey: string; reloadKey: string }) {
	const m = getMessage();
	const router = useRouter();
	const { data, error, fireRequest, isFetched, isLoading } = useFetchWrapper<ListData>();
	const starter = useFetchWrapper<{ assessment: { id: string } }>();

	const load = useCallback(() => {
		fireRequest({ requestType: "GET", url: `/api/governance/impact-assessments?asset=${encodeURIComponent(assetKey)}`, responseDataKey: "data" });
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [assetKey]);
	useEffect(() => {
		load();
	}, [load, reloadKey]);

	const start = () =>
		starter.fireRequest({
			requestType: "POST",
			url: "/api/governance/impact-assessments",
			responseDataKey: "data",
			body: JSON.stringify({ assetKey }),
			successCb: (res) => {
				toast.success(m.IMPACT_STARTED, { id: "impact-card" });
				const id = (res as { assessment?: { id: string } } | undefined)?.assessment?.id;
				if (id) router.push(assessmentHref(id));
			},
			failureCb: (message?: string) => toast.error(message || m.IMPACT_SAVE_FAILED, { id: "impact-card" }),
		});

	const list = data as ListData | null;
	const row = list?.assets.find((a) => a.assetKey === assetKey) ?? null;

	return (
		<Panel title={m.IMPACT_CARD_TITLE}>
			<div className="flex flex-col gap-2" data-testid="impact-card">
				{!isFetched && isLoading ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.IMPACT_LOADING}</p>
				) : error && !list ? (
					<p className="text-sm text-red-600 dark:text-red-400">{typeof error === "string" ? error : m.IMPACT_LOAD_FAILED}</p>
				) : (
					<>
						{row?.current ? (
							<div className="flex flex-wrap items-center gap-2 text-sm">
								<Link href={assessmentHref(row.current.id)} className="font-medium text-sky-700 hover:underline dark:text-sky-400">
									{m.IMPACT_CURRENT_VERSION(row.current.version)}
								</Link>
								<ResidualBadge level={row.current.residualRisk} />
								{row.current.overdue ? (
									<span className={OVERDUE_BADGE}>{m.IMPACT_OVERDUE_SINCE(reviewDay(row.current.nextReviewDate))}</span>
								) : (
									<span className="text-xs text-stone-500 dark:text-stone-400">{m.IMPACT_NEXT_REVIEW_ON(reviewDay(row.current.nextReviewDate))}</span>
								)}
							</div>
						) : (
							<p className="text-sm text-stone-600 dark:text-stone-300">{row?.inScope ? m.IMPACT_CARD_NEEDED : m.IMPACT_CARD_NONE}</p>
						)}
						{row?.open ? (
							<div className="flex flex-wrap items-center gap-2 text-sm">
								<Link href={assessmentHref(row.open.id)} className="text-sky-700 hover:underline dark:text-sky-400">
									{m.IMPACT_VERSION_LABEL(row.open.version)}
								</Link>
								<AssessmentStatusBadge status={row.open.status} />
							</div>
						) : list?.canManage ? (
							<DemoReadOnly>
								<Button size="sm" className="w-fit" disabled={starter.isLoading} onClick={start}>
									<Plus className="mr-1.5 h-3.5 w-3.5" />
									{row?.current ? m.IMPACT_START_NEW_VERSION : m.IMPACT_START}
								</Button>
							</DemoReadOnly>
						) : (
							<Button size="sm" variant="outline" className="w-fit" disabled title={m.IMPACT_READ_ONLY}>
								<Lock className="mr-1.5 h-3.5 w-3.5" />
								{m.IMPACT_START}
							</Button>
						)}
					</>
				)}
			</div>
		</Panel>
	);
}
