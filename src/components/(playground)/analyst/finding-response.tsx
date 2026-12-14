"use client";

/**
 * SHIELD: on a finding about a runtime attack, what the viewer may do about it:
 * block the clients Edge saw, or turn on the rule for the attack. Nothing shows
 * for a finding with no action, or for a role that could not take one; what
 * the role may do is decided by /api/analyst/findings/<id>/response, and each
 * action's route checks it again.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import EdgeBlockButton, { EDGE_FIREWALL_HREF } from "@/components/(playground)/detections/edge-block-button";
import { AttackBlockButton } from "@/components/(playground)/detections/edge-rule-actions";
import getMessage from "@/constants/messages";
import type { FindingResponseView } from "@/lib/platform/analyst/response";
import type { FindingView } from "@/lib/platform/analyst/types";
import { formatDateTime } from "@/utils/date";
import { alertsApi } from "../alerts/parts";

const TH = "py-1 pr-3 font-medium text-stone-500 dark:text-stone-400";
const TD = "py-1 pr-3 align-middle";

function Addresses({ addresses }: { addresses: NonNullable<FindingResponseView["addresses"]> }) {
	const m = getMessage();
	const columns = m.ANALYST_RESPONSE_ACTOR_COLUMNS;
	return (
		<div className="space-y-2">
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<p className="text-xs font-medium text-stone-800 dark:text-stone-200">{m.ANALYST_RESPONSE_ACTORS}</p>
				<Link href={EDGE_FIREWALL_HREF} className="text-xs text-sky-700 hover:underline dark:text-sky-400">
					{m.EDGE_BLOCK_MANAGE}
				</Link>
			</div>
			{!addresses.enrolledEdge ? <p className="text-xs text-amber-800 dark:text-amber-300">{m.ANALYST_RESPONSE_NOT_ENROLLED}</p> : null}
			{addresses.actors.length ? (
				<div className="overflow-x-auto">
					<table className="w-full text-left text-xs text-stone-700 dark:text-stone-300">
						<thead>
							<tr className="border-b border-stone-200 dark:border-stone-800">
								<th scope="col" className={TH}>{columns.address}</th>
								<th scope="col" className={TH}>{columns.kind}</th>
								<th scope="col" className={TH}>{columns.events}</th>
								<th scope="col" className={TH}>{columns.last}</th>
								<th scope="col" className={TH} aria-label={m.EDGE_BLOCK_IP} />
							</tr>
						</thead>
						<tbody className="divide-y divide-stone-100 dark:divide-stone-800">
							{addresses.actors.map((actor) => (
								<tr key={actor.address}>
									<td className={`${TD} font-mono`}>{actor.address}</td>
									<td className={TD}>{m.EDGE_REPORT_KIND_LABELS[actor.kind] ?? (actor.kind || "—")}</td>
									<td className={TD}>{actor.events.toLocaleString()}</td>
									<td className={TD}>{actor.lastSeen ? formatDateTime(`${actor.lastSeen.slice(0, 19).replace(" ", "T")}Z`) : "—"}</td>
									<td className={TD}>
										<EdgeBlockButton address={actor.address} blocked={actor.blocked} compact />
									</td>
								</tr>
							))}
						</tbody>
					</table>
				</div>
			) : (
				<p className="text-xs text-stone-500 dark:text-stone-400">{addresses.failed ? m.ANALYST_RESPONSE_ACTORS_FAILED : m.ANALYST_RESPONSE_NO_ACTORS}</p>
			)}
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.ANALYST_RESPONSE_ACTORS_WINDOW(formatDateTime(addresses.from), formatDateTime(addresses.to))}</p>
		</div>
	);
}

export default function FindingResponse({ finding }: { finding: FindingView }) {
	const m = getMessage();
	const [load, setLoad] = useState<{ id: string; view: FindingResponseView | null; failed: boolean } | null>(null);
	const asked = finding.alertEventId ? finding.id : null;

	useEffect(() => {
		if (!asked) return;
		let live = true;
		alertsApi<FindingResponseView>(`/api/analyst/findings/${encodeURIComponent(asked)}/response`)
			.then((view) => live && setLoad({ id: asked, view, failed: false }))
			.catch(() => live && setLoad({ id: asked, view: null, failed: true }));
		return () => {
			live = false;
		};
	}, [asked]);

	if (!asked || load?.id !== asked) return null;
	if (load.failed) return <p className="text-xs text-stone-500 dark:text-stone-400">{m.ANALYST_RESPONSE_LOAD_FAILED}</p>;
	const { addresses, attack } = load.view ?? { addresses: null, attack: null };
	if (!addresses && !attack) return null;
	return (
		<section aria-label={m.ANALYST_RESPONSE_HEADING} className="space-y-3 rounded-md border border-rose-200 bg-rose-50/40 p-3 dark:border-rose-900 dark:bg-rose-950/20">
			<h3 className="text-xs font-semibold uppercase tracking-wide text-rose-900 dark:text-rose-200">{m.ANALYST_RESPONSE_HEADING}</h3>
			{addresses ? <Addresses addresses={addresses} /> : null}
			{attack ? (
				<div className="space-y-1">
					<p className="text-xs font-medium text-stone-800 dark:text-stone-200">{m.ANALYST_RESPONSE_ATTACK}</p>
					<AttackBlockButton app={attack.app} attack={attack.attack} rule={attack.rule} route={attack.route} source={attack.source} decisionId={attack.decisionId} />
				</div>
			) : null}
		</section>
	);
}
