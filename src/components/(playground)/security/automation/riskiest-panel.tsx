"use client";

/**
 * SHIELD: risk scoring — the Security command center's "Who is riskiest?":
 * the five highest scores, each with its strongest factor, opening the Risk
 * page (a Security page). One read when the command center opens.
 */

import Link from "next/link";
import getMessage from "@/constants/messages";
import { RISK_API, RISK_PATH, type RiskView } from "@/lib/security/risk/score";
import { useJson } from "./api";
import { Loading, Note, Panel } from "./parts";
import { ScoreBar } from "./score-bar";

export default function RiskiestPanel() {
	const m = getMessage();
	const view = useJson<RiskView>(RISK_API);
	const top = Array.isArray(view.data?.entities) ? view.data.entities.slice(0, 5) : [];
	return (
		<Panel
			title={m.RISK_RISKIEST}
			actions={
				<Link className="text-xs font-medium text-brand-secondary hover:underline" href={RISK_PATH}>
					{m.RISK_SEE_ALL}
				</Link>
			}
		>
			{view.loading && !view.data ? (
				<Loading label={m.PB_LOADING} />
			) : view.denied ? (
				<Note>{m.RISK_NO_ACCESS}</Note>
			) : view.error && !view.data ? (
				<Note tone="error">{view.error}</Note>
			) : !top.length ? (
				<Note>{m.RISK_EMPTY}</Note>
			) : (
				<ul className="flex flex-col gap-2">
					{top.map((e) => (
						<li key={`${e.entityType}|${e.entityKey}`} className="flex flex-wrap items-center justify-between gap-2">
							<span className="flex min-w-0 flex-col">
								{/* SHIELD: risk drill-down — each entity opens its breakdown on the Risk page. */}
								<Link href={`${RISK_PATH}?et=${e.entityType}&ek=${encodeURIComponent(e.entityKey)}`} className="truncate text-sm font-medium text-brand-secondary hover:underline">
									{e.label}
								</Link>
								<span className="text-xs text-tertiary">
									{m.RISK_ENTITY_LABELS[e.entityType]}
									{e.factors[0] ? ` · ${m.ENTITY_RISK_CATEGORY_LABELS[e.factors[0].category] ?? e.factors[0].category}` : ""}
								</span>
							</span>
							<ScoreBar score={e.score} />
						</li>
					))}
				</ul>
			)}
		</Panel>
	);
}
