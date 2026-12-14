"use client";

// SHIELD: home posture — "work done for you": what Shield360 observed, what
// the protection layers recorded, what became a detection, what was triaged
// and what was left for a person, with what was stopped outright beside it.
// Every count opens the list behind it.

import { ArrowDown, Filter as FunnelIcon, ShieldBan } from "lucide-react";
import getMessage from "@/constants/messages";
import { FUNNEL_STAGES, POSTURE_LINKS, stageShare, stageValue, type FunnelStageId, type WorkFunnel } from "@/lib/security/home-posture/shared";
import { CountLink, Notes, PostureCard } from "./posture-ui";

const STAGE_HREF: Record<FunnelStageId, string> = {
	observed: POSTURE_LINKS.observed,
	events: POSTURE_LINKS.events,
	detections: POSTURE_LINKS.detections,
	triaged: POSTURE_LINKS.triaged,
	escalated: POSTURE_LINKS.escalatedAlerts,
};

/** Bar widths shrink by stage so the funnel reads as one, whatever the counts. */
const STAGE_WIDTH = ["w-full", "w-[88%]", "w-[76%]", "w-[64%]", "w-[52%]"];

function StageDetail({ funnel, stage }: { funnel: WorkFunnel; stage: FunnelStageId }) {
	const m = getMessage();
	if (stage === "events" && funnel.events) {
		const e = funnel.events;
		return (
			<span className="flex flex-wrap gap-x-2 text-[11px] text-stone-500 dark:text-stone-400">
				<span>
					{m.HOME_POSTURE_EVENTS_RASP} <CountLink value={e.rasp} href={POSTURE_LINKS.eventsRasp} label={m.HOME_POSTURE_EVENTS_RASP} className="text-[11px]" tone="text-sky-700 dark:text-sky-400" />
				</span>
				<span>
					{m.HOME_POSTURE_EVENTS_HOST} <CountLink value={e.host} href={POSTURE_LINKS.eventsHost} label={m.HOME_POSTURE_EVENTS_HOST} className="text-[11px]" tone="text-sky-700 dark:text-sky-400" />
				</span>
				<span>
					{m.HOME_POSTURE_EVENTS_EDGE} <CountLink value={e.edge} href={POSTURE_LINKS.responses} label={m.HOME_POSTURE_EVENTS_EDGE} className="text-[11px]" tone="text-sky-700 dark:text-sky-400" />
				</span>
			</span>
		);
	}
	if (stage === "escalated" && funnel.escalated) {
		const e = funnel.escalated;
		return (
			<span className="flex flex-wrap gap-x-2 text-[11px] text-stone-500 dark:text-stone-400">
				<span>
					{m.HOME_POSTURE_ESCALATED_ALERTS} <CountLink value={e.alerts} href={POSTURE_LINKS.escalatedAlerts} label={m.HOME_POSTURE_ESCALATED_ALERTS} className="text-[11px]" tone="text-sky-700 dark:text-sky-400" />
				</span>
				{e.findings === null ? null : (
					<span>
						{m.HOME_POSTURE_ESCALATED_FINDINGS} <CountLink value={e.findings} href={POSTURE_LINKS.findings} label={m.HOME_POSTURE_ESCALATED_FINDINGS} className="text-[11px]" tone="text-sky-700 dark:text-sky-400" />
					</span>
				)}
			</span>
		);
	}
	return null;
}

export default function WorkFunnelCard({ funnel }: { funnel: WorkFunnel }) {
	const m = getMessage();
	const prevented = [
		{ id: "edge", label: m.HOME_POSTURE_PREVENTED_EDGE, value: funnel.prevented.edge, href: POSTURE_LINKS.responses },
		{ id: "sdk", label: m.HOME_POSTURE_PREVENTED_SDK, value: funnel.prevented.sdk, href: POSTURE_LINKS.eventsRasp },
		{ id: "vp", label: m.HOME_POSTURE_PREVENTED_VP, value: funnel.prevented.virtualPatches, href: POSTURE_LINKS.knownCves },
	];
	const nothing = FUNNEL_STAGES.every((s) => !stageValue(funnel, s)) && prevented.every((p) => !p.value);
	return (
		<PostureCard id="funnel" title={m.HOME_POSTURE_FUNNEL_TITLE} icon={<FunnelIcon className="h-3.5 w-3.5" />}>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.HOME_POSTURE_FUNNEL_DESCRIPTION}</p>
			{nothing ? <p className="text-sm text-stone-600 dark:text-stone-300">{m.HOME_POSTURE_FUNNEL_EMPTY}</p> : null}
			<div className="flex flex-col gap-4 lg:flex-row">
				<ol className="flex flex-1 flex-col items-center gap-1" aria-label={m.HOME_POSTURE_FUNNEL_TITLE}>
					{FUNNEL_STAGES.map((stage, i) => {
						const share = stageShare(funnel, stage);
						return (
							<li key={stage} className={`flex flex-col items-center ${STAGE_WIDTH[i]}`} data-testid={`funnel-stage-${stage}`}>
								{i > 0 ? <ArrowDown className="mb-1 h-3 w-3 text-stone-400" aria-hidden /> : null}
								<div className="w-full rounded-md border border-stone-200 bg-stone-50 px-3 py-2 dark:border-stone-700 dark:bg-stone-800/60">
									<div className="flex items-baseline justify-between gap-2">
										<span className="text-xs font-medium text-stone-600 dark:text-stone-300">{m.HOME_POSTURE_STAGE[stage]}</span>
										<span className="text-lg font-semibold">
											<CountLink value={stageValue(funnel, stage)} href={STAGE_HREF[stage]} label={m.HOME_POSTURE_STAGE[stage]} />
										</span>
									</div>
									<div className="flex flex-wrap items-baseline justify-between gap-x-2">
										<StageDetail funnel={funnel} stage={stage} />
										{share === null ? null : <span className="text-[11px] text-stone-500 dark:text-stone-400">{m.HOME_POSTURE_STAGE_SHARE(share)}</span>}
									</div>
								</div>
							</li>
						);
					})}
				</ol>
				<section aria-labelledby="home-posture-prevented" className="rounded-md border border-emerald-200 bg-emerald-50/60 p-3 lg:w-56 dark:border-emerald-900/60 dark:bg-emerald-950/20">
					<h4 id="home-posture-prevented" className="flex items-center gap-1.5 text-xs font-semibold text-emerald-800 dark:text-emerald-300">
						<ShieldBan className="h-3.5 w-3.5" aria-hidden />
						{m.HOME_POSTURE_PREVENTED_TITLE}
					</h4>
					<dl className="mt-2 space-y-2">
						{prevented.map((p) => (
							<div key={p.id} className="flex items-baseline justify-between gap-2" data-testid={`prevented-${p.id}`}>
								<dt className="text-xs text-stone-600 dark:text-stone-300">{p.label}</dt>
								<dd className="text-base font-semibold">
									<CountLink value={p.value} href={p.href} label={p.label} />
								</dd>
							</div>
						))}
					</dl>
				</section>
			</div>
			<p className="text-[11px] text-stone-500 dark:text-stone-400">{m.HOME_POSTURE_FUNNEL_FOOTNOTE}</p>
			<Notes unavailable={funnel.unavailable} restricted={funnel.restricted} />
		</PostureCard>
	);
}
