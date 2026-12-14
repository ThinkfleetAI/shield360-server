"use client";

/**
 * SHIELD: virtual patching — effectiveness. Under a protected row of Known
 * CVEs: the attempts its protections saw over the last 7 and 30 days, blocked
 * and monitored, per layer (effectiveness.ts; counted by the scheduled run),
 * and a link to the events themselves: Edge's WAF events for the app and the
 * pack's rule, or the app's runtime decisions. SDK class counts are every
 * attack of the class on the app, so they are labeled "class".
 */

import getMessage from "@/constants/messages";
import { attemptsFor, type AttemptRow, type AttemptsView } from "@/lib/security/patch-feed/effectiveness";
import type { Exposure, ExposureAsset } from "@/lib/security/patch-feed/exposure";
import { RASP_DECISIONS_PATH } from "@/lib/security/rasp/group-links";
import { runtimeEventsHref } from "@/lib/security/runtime-events/shared";

const MUTED = "text-stone-500 dark:text-stone-400";
const LINK = "text-sky-700 underline dark:text-sky-400";

/** Where an attempt row's events are: Edge's WAF events for the app and the first pack rule, else the app's runtime decisions. */
export function attemptsHref(row: Pick<AttemptRow, "layer" | "asset">, exposure: Pick<Exposure, "protections">): string {
	if (row.layer === "edge") {
		const rule = exposure.protections.edge.flatMap((p) => p.ruleIds)[0];
		return runtimeEventsHref("waf", { app: row.asset, rule: rule === undefined ? "" : String(rule), window: "30d" });
	}
	return `${RASP_DECISIONS_PATH}?${new URLSearchParams({ app: row.asset }).toString()}`;
}

/** Whether this screen switched a protection on for the app (only those are counted). */
export const isProtectedRow = (asset: Pick<ExposureAsset, "edge" | "sdk" | "generic">) => !!(asset.edge?.viaFlow || asset.sdk?.viaFlow || asset.generic?.sdk?.viaFlow);

export default function AttemptsCell({ attempts, exposure, asset }: { attempts: AttemptsView | null | undefined; exposure: Exposure; asset: ExposureAsset }) {
	const m = getMessage();
	if (!isProtectedRow(asset)) return null;
	const rows = attemptsFor(attempts, exposure.advisory, asset.name);
	return (
		<div className="mt-2 space-y-1 text-xs" data-testid="kcve-attempts">
			<div className="font-medium">{m.KCVE_ATTEMPTS_TITLE}</div>
			{attempts === null ? (
				<div className={MUTED}>{m.KCVE_ATTEMPTS_UNAVAILABLE}</div>
			) : !rows.length || rows.every((r) => !r.d30.blocked && !r.d30.monitored) ? (
				<div className={MUTED}>{m.KCVE_ATTEMPTS_NONE}</div>
			) : (
				rows.map((r) => (
					<div key={r.layer} onClick={(event) => event.stopPropagation()}>
						<div>
							<span className="font-medium">{m.KCVE_ATTEMPTS_LAYER[r.layer]}</span>
							{r.basis === "class" ? (
								<span className={`ml-1 rounded-sm px-1 ring-1 ring-inset ring-stone-300 dark:ring-stone-700 ${MUTED}`} title={m.KCVE_ATTEMPTS_CLASS_HINT}>
									{m.KCVE_ATTEMPTS_CLASS}
								</span>
							) : null}
						</div>
						<div>{m.KCVE_ATTEMPTS_COUNTS(7, r.d7.blocked, r.d7.monitored)}</div>
						<div className={MUTED}>{m.KCVE_ATTEMPTS_COUNTS(30, r.d30.blocked, r.d30.monitored)}</div>
						{r.d30.peakClients ? <div className={MUTED}>{m.KCVE_ATTEMPTS_CLIENTS(r.d30.peakClients)}</div> : null}
						{r.lastDay ? <div className={MUTED}>{m.KCVE_ATTEMPTS_LAST(r.lastDay)}</div> : null}
						<a href={attemptsHref(r, exposure)} className={LINK}>
							{m.KCVE_ATTEMPTS_EVENTS}
						</a>
					</div>
				))
			)}
		</div>
	);
}
