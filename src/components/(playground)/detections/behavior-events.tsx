"use client";

// SHIELD: behavior drill-down — in the detection panel, the events behind a
// behavior finding on runtime protection events: that attack type in that app
// over the finding's window, by route, each route opening its events and its
// latest event opening the request and its trace. Reads the RASP attacks route
// (it authorizes and scopes to the current environment); never an input or a
// snippet, which that route never returns.

import Link from "next/link";
import { useEffect, useState } from "react";
import { MUTED } from "@/components/(playground)/command/command-parts";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";
import type { BehaviorDrill } from "@/lib/detections/unified";
import { securityEventHref, isSecurityEventId } from "@/lib/security/event-replay/shared";
import { raspGroupEventsHref, type RaspAttacks } from "@/lib/security/rasp/attacks-shared";
import { isRaspAttackType } from "@/lib/security/rasp/types";
import { windowCovering } from "@/lib/security/runtime-events/shared";
import { getPingStatus } from "@/selectors/database-config";
import { useRootStore } from "@/store";

/** Routes listed in the panel; the rest are one link away. */
export const BEHAVIOR_EVENT_ROUTES = 8;

type Load = { state: "loading" } | { state: "ready"; data: RaspAttacks } | { state: "failed" } | { state: "denied" };

export default function BehaviorEvents({ app, drill, inWorkspace }: { app: string; drill: BehaviorDrill; inWorkspace: (href: string) => string | null }) {
	const m = getMessage();
	const ping = useRootStore(getPingStatus);
	const attack = isRaspAttackType(drill.dimension) ? drill.dimension : "";
	const applies = drill.signal === "rasp_events" && Boolean(app) && Boolean(attack);
	const [load, setLoad] = useState<Load>({ state: "loading" });

	useEffect(() => {
		if (!applies || ping !== "success") return;
		const controller = new AbortController();
		setLoad({ state: "loading" });
		fetch("/api/app-security/rasp/attacks", {
			method: "POST",
			headers: getRequestHeaders({ "Content-Type": "application/json" }),
			cache: "no-store",
			signal: controller.signal,
			body: JSON.stringify({ timeLimit: { start: drill.start, end: new Date().toISOString() }, app, attack }),
		})
			.then(async (response) => {
				if (response.status === 401 || response.status === 403) return setLoad({ state: "denied" });
				if (!response.ok) throw new Error(String(response.status));
				const body = (await response.json()) as { data?: RaspAttacks };
				if (!body.data || body.data.unavailable) throw new Error("unavailable");
				setLoad({ state: "ready", data: body.data });
			})
			.catch(() => {
				if (!controller.signal.aborted) setLoad({ state: "failed" });
			});
		return () => controller.abort();
	}, [applies, ping, app, attack, drill.start]);

	if (!applies) return null;
	const attackLabel = m.RASP_ATTACK_LABELS[attack] ?? attack;
	const window = windowCovering(drill.start);
	const href = (raw: string) => inWorkspace(raw);

	let body: React.ReactNode;
	if (load.state === "loading") body = <p className={MUTED}>{m.DETECTIONS_BEHAVIOR_EVENTS_LOADING}</p>;
	else if (load.state === "denied") body = <p className={MUTED}>{m.DETECTIONS_BEHAVIOR_EVENTS_DENIED}</p>;
	else if (load.state === "failed") body = <p className="text-sm text-rose-700 dark:text-rose-300">{m.DETECTIONS_BEHAVIOR_EVENTS_FAILED}</p>;
	else if (!load.data.groups.length) body = <p className={MUTED}>{m.DETECTIONS_BEHAVIOR_EVENTS_EMPTY}</p>;
	else {
		const { totals, groups } = load.data;
		const shown = groups.slice(0, BEHAVIOR_EVENT_ROUTES);
		const more = groups.length - shown.length;
		const all = href(`/security/rasp?${new URLSearchParams({ app, attack, window }).toString()}`);
		body = (
			<>
				<p className="text-sm text-stone-700 dark:text-stone-200">{m.DETECTIONS_BEHAVIOR_EVENTS_TOTALS(totals.events, totals.blocked, totals.monitored)}</p>
				<table className="w-full text-sm" data-testid="behavior-events">
					<thead>
						<tr className="text-left text-xs text-stone-500 dark:text-stone-400">
							<th className="py-1 pr-2 font-medium">{m.DETECTIONS_BEHAVIOR_COL_ROUTE}</th>
							<th className="py-1 pr-2 text-right font-medium">{m.DETECTIONS_BEHAVIOR_COL_EVENTS}</th>
							<th className="py-1 text-right font-medium">{m.DETECTIONS_BEHAVIOR_COL_LATEST}</th>
						</tr>
					</thead>
					<tbody className="divide-y divide-stone-200 dark:divide-stone-800">
						{shown.map((g) => {
							const route = href(raspGroupEventsHref(g, window));
							const latest = isSecurityEventId(g.latestEventId) ? href(securityEventHref("rasp", g.latestEventId, { app: g.app, at: g.lastSeen })) : null;
							const label = `${g.method ? `${g.method} ` : ""}${g.route || m.DETECTIONS_BEHAVIOR_NO_ROUTE}`;
							return (
								<tr key={`${g.route}|${g.attack}`}>
									<td className="break-all py-1 pr-2 font-mono text-xs">
										{route ? (
											<Link className="text-sky-700 hover:underline dark:text-sky-300" href={route}>
												{label}
											</Link>
										) : (
											label
										)}
									</td>
									<td className="whitespace-nowrap py-1 pr-2 text-right tabular-nums">
										{g.events.toLocaleString()}
										<span className={`block text-xs ${MUTED}`}>{m.DETECTIONS_BEHAVIOR_ROUTE_SPLIT(g.blocked, g.monitored)}</span>
									</td>
									<td className="whitespace-nowrap py-1 text-right">
										{latest ? (
											<Link className="text-sky-700 hover:underline dark:text-sky-300" href={latest}>
												{m.DETECTIONS_BEHAVIOR_OPEN_LATEST}
											</Link>
										) : null}
									</td>
								</tr>
							);
						})}
					</tbody>
				</table>
				{more > 0 && all ? (
					<Link className="text-sm text-sky-700 hover:underline dark:text-sky-300" href={all}>
						{m.DETECTIONS_BEHAVIOR_MORE(more)}
					</Link>
				) : null}
			</>
		);
	}

	return (
		<section className="flex flex-col gap-2 border-t border-stone-200 pt-3 dark:border-stone-800" aria-label={m.DETECTIONS_BEHAVIOR_EVENTS_TITLE}>
			<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.DETECTIONS_BEHAVIOR_EVENTS_TITLE}</h3>
			<p className={MUTED}>{m.DETECTIONS_BEHAVIOR_EVENTS_HELP(attackLabel, app)}</p>
			{body}
		</section>
	);
}
