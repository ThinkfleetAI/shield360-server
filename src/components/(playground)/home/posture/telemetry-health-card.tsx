"use client";

// SHIELD: home posture — telemetry health: each kind of sensor as healthy,
// needing attention or disconnected by its last report, each count opening
// that kind's fleet list.

import { HeartPulse } from "lucide-react";
import getMessage from "@/constants/messages";
import { HEALTH_KINDS, HEALTH_STATES, healthHref, type HealthState, type TelemetryHealth } from "@/lib/security/home-posture/shared";
import { CountLink, Notes, PostureCard } from "./posture-ui";

const STATE_TONE: Record<HealthState, string> = {
	healthy: "text-emerald-700 dark:text-emerald-400",
	attention: "text-amber-700 dark:text-amber-400",
	disconnected: "text-red-700 dark:text-red-400",
};
const STATE_DOT: Record<HealthState, string> = { healthy: "bg-emerald-500", attention: "bg-amber-500", disconnected: "bg-red-500" };

export default function TelemetryHealthCard({ health }: { health: TelemetryHealth }) {
	const m = getMessage();
	const shown = HEALTH_KINDS.filter((k) => !(health.restricted.includes("fleet") && (k === "edge" || k === "host" || k === "collectors")) && !(health.restricted.includes("connectors") && k === "connectors"));
	const none = shown.every((k) => {
		const c = health.kinds[k];
		return !c || c.healthy + c.attention + c.disconnected === 0;
	});
	return (
		<PostureCard id="health" title={m.HOME_POSTURE_HEALTH_TITLE} icon={<HeartPulse className="h-3.5 w-3.5" />}>
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.HOME_POSTURE_HEALTH_DESCRIPTION}</p>
			{none ? <p className="text-sm text-stone-600 dark:text-stone-300">{m.HOME_POSTURE_HEALTH_EMPTY}</p> : null}
			<table className="w-full text-xs">
				<thead>
					<tr className="text-left text-stone-500 dark:text-stone-400">
						<th className="py-1 font-medium">{m.HOME_POSTURE_HEALTH_COL_KIND}</th>
						{HEALTH_STATES.map((s) => (
							<th key={s} className="py-1 text-right font-medium">
								<span className="inline-flex items-center gap-1">
									<span className={`h-1.5 w-1.5 rounded-full ${STATE_DOT[s]}`} aria-hidden />
									{m.HOME_POSTURE_HEALTH_STATE[s]}
								</span>
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{shown.map((kind) => {
						const counts = health.kinds[kind];
						return (
							<tr key={kind} className="border-t border-stone-100 dark:border-stone-800" data-testid={`health-${kind}`}>
								<td className="py-1.5 text-stone-700 dark:text-stone-200">{m.HOME_POSTURE_HEALTH_KIND[kind]}</td>
								{HEALTH_STATES.map((s) => (
									<td key={s} className="py-1.5 text-right text-sm font-semibold">
										<CountLink
											value={counts ? counts[s] : null}
											href={healthHref(kind, s)}
											label={`${m.HOME_POSTURE_HEALTH_KIND[kind]} ${m.HOME_POSTURE_HEALTH_STATE[s]}`}
											tone={counts && counts[s] > 0 && s !== "healthy" ? STATE_TONE[s] : undefined}
										/>
									</td>
								))}
							</tr>
						);
					})}
				</tbody>
			</table>
			<p className="text-[11px] text-stone-500 dark:text-stone-400">{m.HOME_POSTURE_HEALTH_FOOTNOTE}</p>
			<Notes unavailable={health.unavailable} restricted={health.restricted} />
		</PostureCard>
	);
}
