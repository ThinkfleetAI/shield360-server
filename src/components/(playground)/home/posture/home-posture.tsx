"use client";

// SHIELD: home posture — Home's security section: the score tiles, the
// "work done for you" funnel over a chosen range and telemetry health, from
// one read of /api/home/security for the current environment. Shown to an
// organization that holds Security; a role the route refuses sees nothing
// here (the server decides; this only presents its answer).

import { useCallback, useEffect, useRef, useState } from "react";
import { Lock, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { useModuleAccess } from "@/features/module-access";
import { POSTURE_RANGES, type PostureRange, type SecurityScores, type TelemetryHealth, type WorkFunnel } from "@/lib/security/home-posture/shared";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject, getCurrentProjectEnvironment } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { CardSkeleton, POSTURE_CARD } from "./posture-ui";
import ScoreTiles from "./score-tiles";
import TelemetryHealthCard from "./telemetry-health-card";
import WorkFunnelCard from "./work-funnel-card";

type Answer = { range: PostureRange; funnel?: WorkFunnel; scores?: SecurityScores; health?: TelemetryHealth };
type Load = { state: "loading" } | { state: "ready"; data: Answer } | { state: "error" } | { state: "forbidden" };

export const postureUrl = (range: PostureRange) => `/api/home/security?range=${range}`;

export function HomePostureView({ load, range, onRange, onRetry }: { load: Load; range: PostureRange; onRange: (r: PostureRange) => void; onRetry: () => void }) {
	const m = getMessage();
	if (load.state === "forbidden") {
		return (
			<p className="flex items-start gap-2 text-sm text-stone-500 dark:text-stone-400" data-testid="home-posture-forbidden">
				<Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
				{m.HOME_POSTURE_FORBIDDEN}
			</p>
		);
	}
	return (
		<section aria-labelledby="home-posture-title" className="flex flex-col gap-3" data-testid="home-posture" data-state={load.state}>
			<div className="flex flex-wrap items-end justify-between gap-2">
				<div>
					<h2 id="home-posture-title" className="text-base font-semibold text-stone-900 dark:text-stone-100">
						{m.HOME_POSTURE_TITLE}
					</h2>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.HOME_POSTURE_DESCRIPTION}</p>
				</div>
				<div role="radiogroup" aria-label={m.HOME_POSTURE_RANGE_LABEL} className="inline-flex overflow-hidden rounded-md border border-stone-200 dark:border-stone-700">
					{POSTURE_RANGES.map((r) => (
						<button
							key={r}
							type="button"
							role="radio"
							aria-checked={range === r}
							disabled={load.state === "loading"}
							onClick={() => onRange(r)}
							className={`px-2.5 py-1 text-xs font-medium outline-hidden focus-visible:ring-2 focus-visible:ring-sky-500 disabled:opacity-60 ${
								range === r ? "bg-stone-900 text-white dark:bg-stone-100 dark:text-stone-900" : "bg-white text-stone-600 hover:bg-stone-50 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"
							}`}
						>
							{m.HOME_POSTURE_RANGE[r]}
						</button>
					))}
				</div>
			</div>
			{load.state === "loading" ? (
				<div className="grid grid-cols-1 gap-4 md:grid-cols-3">
					{[0, 1, 2].map((i) => (
						<div key={i} className={`${POSTURE_CARD} p-4`}>
							<CardSkeleton label={m.HOME_POSTURE_LOADING} />
						</div>
					))}
				</div>
			) : load.state === "error" ? (
				<div className={`${POSTURE_CARD} items-start gap-2 p-4`} role="alert">
					<p className="text-sm text-red-600 dark:text-red-400">{m.HOME_POSTURE_LOAD_FAILED}</p>
					<Button size="sm" variant="outline" onClick={onRetry}>
						<RotateCw className="mr-1.5 h-3.5 w-3.5" aria-hidden />
						{m.HOME_OVERVIEW_RETRY}
					</Button>
				</div>
			) : (
				<>
					{load.data.scores ? <ScoreTiles scores={load.data.scores} /> : null}
					<div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
						<div className="xl:col-span-2">{load.data.funnel ? <WorkFunnelCard funnel={load.data.funnel} /> : null}</div>
						<div>{load.data.health ? <TelemetryHealthCard health={load.data.health} /> : null}</div>
					</div>
				</>
			)}
		</section>
	);
}

export default function HomePosture() {
	const holdsSecurity = useModuleAccess().holds("security");
	const pingStatus = useRootStore(getPingStatus);
	const project = useRootStore(getCurrentProject);
	const environment = useRootStore(getCurrentProjectEnvironment);
	const projectId = (project as { id?: string } | undefined)?.id;
	const [range, setRange] = useState<PostureRange>("7d");
	const [load, setLoad] = useState<Load>({ state: "loading" });
	const [attempt, setAttempt] = useState(0);
	const latest = useRef(0);

	useEffect(() => {
		if (!holdsSecurity || pingStatus !== "success") return;
		const id = ++latest.current;
		const controller = new AbortController();
		setLoad({ state: "loading" });
		fetch(postureUrl(range), { method: "GET", headers: getRequestHeaders(), cache: "no-store", signal: controller.signal })
			.then(async (response): Promise<Load> => {
				if (response.status === 401 || response.status === 403) return { state: "forbidden" };
				if (!response.ok) return { state: "error" };
				const body = (await response.json()) as { data?: Answer };
				return body?.data ? { state: "ready", data: body.data } : { state: "error" };
			})
			.catch((): Load => ({ state: "error" }))
			.then((next) => {
				if (id === latest.current && !controller.signal.aborted) setLoad(next);
			});
		return () => controller.abort();
	}, [holdsSecurity, pingStatus, projectId, environment, range, attempt]);

	const retry = useCallback(() => setAttempt((a) => a + 1), []);
	if (!holdsSecurity) return null;
	return <HomePostureView load={load} range={range} onRange={setRange} onRetry={retry} />;
}
