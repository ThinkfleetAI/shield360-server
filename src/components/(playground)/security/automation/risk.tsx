"use client";

/**
 * SHIELD: risk scoring — Security → Respond → Risk: the riskiest entities
 * (client networks, people by pseudonym, agents, apps), each with its 0-100
 * score and what it is made of. Scores are computed by the server from the
 * last two weeks of signals and decay over time; nothing here changes them.
 * SHIELD: risk drill-down — every row, factor, count and trend day opens the
 * next level (risk-drill.tsx), down to the raw record.
 */

import getMessage from "@/constants/messages";
import { useState } from "react";
import { ENTITY_TYPES, HALF_LIFE_HOURS, LOOKBACK_DAYS, RISK_API, riskBand, type RiskView } from "@/lib/security/risk/score";
import { useJson } from "./api";
import { Loading, Note, Panel, Stat, Tabs, TD, TH, when } from "./parts";
import { DrillLevel, isDrilled, RiskTrend, useDrill, type Drill } from "./risk-drill";
import { ScoreBar } from "./score-bar";

export { ScoreBar };

const ROW_BUTTON = "text-left text-sm font-medium text-brand-secondary hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-border-brand rounded";

function RiskList({ drill, go }: { drill: Drill; go: (d: Drill) => void }) {
	const m = getMessage();
	const type = drill.type;
	const view = useJson<RiskView>(`${RISK_API}${type === "all" ? "" : `?type=${type}`}`);
	// SHIELD: drill-down — the high and medium tiles narrow the list to that band.
	const [band, setBand] = useState<"high" | "medium" | null>(null);
	const toggle = (b: "high" | "medium" | null) => setBand((cur) => (cur === b ? null : b));
	return (
		<div className="flex flex-col gap-4">
			<Tabs label={m.RISK_NAV} value={type} onChange={(t) => go({ type: t })} options={[{ id: "all", label: m.RISK_ALL }, ...ENTITY_TYPES.map((t) => ({ id: t, label: m.RISK_ENTITY_LABELS[t] }))]} />
			{view.loading && !view.data ? (
				<Loading label={m.PB_LOADING} />
			) : view.denied ? (
				<Note>{view.error ?? m.PB_DENIED}</Note>
			) : view.error && !view.data ? (
				<Note tone="error">{view.error}</Note>
			) : view.data && Array.isArray(view.data.entities) ? (
				<>
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
						<Stat label={m.RISK_STAT_HIGH} value={view.data.counts.high} tone={view.data.counts.high ? "danger" : "neutral"} onClick={() => toggle("high")} active={band === "high"} />
						<Stat label={m.RISK_STAT_MEDIUM} value={view.data.counts.medium} tone={view.data.counts.medium ? "warning" : "neutral"} onClick={() => toggle("medium")} active={band === "medium"} />
						<Stat label={m.RISK_STAT_TOTAL} value={view.data.counts.total} onClick={() => setBand(null)} active={band === null} />
					</div>
					<RiskTrend go={go} drill={drill} />
					<Panel title={m.RISK_TOP} actions={view.data.computedAt ? <span className="text-xs text-tertiary">{m.RISK_COMPUTED(when(view.data.computedAt))}</span> : null}>
						{!view.data.entities.length ? (
							<Note>{m.RISK_EMPTY}</Note>
						) : (
							<div className="overflow-x-auto">
								<table className="w-full min-w-[640px]">
									<thead>
										<tr>
											<th className={TH}>{m.RISK_COL_ENTITY}</th>
											<th className={TH}>{m.RISK_COL_TYPE}</th>
											<th className={TH}>{m.RISK_COL_SCORE}</th>
											<th className={TH}>{m.RISK_COL_FACTORS}</th>
										</tr>
									</thead>
									<tbody>
										{view.data.entities.filter((e) => !band || riskBand(e.score) === band).map((e) => {
											const open = { type, et: e.entityType, ek: e.entityKey };
											return (
												<tr key={`${e.entityType}|${e.entityKey}`} className="border-t border-border-secondary">
													<td className={TD}>
														<button type="button" className={`${ROW_BUTTON} break-all`} onClick={() => go(open)} aria-label={m.RISKD_OPEN_ENTITY(e.label)}>
															{e.label}
														</button>
													</td>
													<td className={TD}>{m.RISK_ENTITY_LABELS[e.entityType]}</td>
													<td className={TD}>
														<button type="button" onClick={() => go(open)} aria-label={m.RISKD_OPEN_SCORE(e.label, e.score)}>
															<ScoreBar score={e.score} />
														</button>
													</td>
													<td className={TD}>
														<ul className="flex flex-col gap-0.5 text-xs">
															{e.factors.map((f) => (
																<li key={f.category}>
																	<button type="button" className="text-left hover:underline" onClick={() => go({ ...open, factor: f.category })}>
																		{m.RISK_FACTOR(m.ENTITY_RISK_CATEGORY_LABELS[f.category] ?? f.category, f.points, f.signals, when(f.latestAt))}
																	</button>
																</li>
															))}
														</ul>
													</td>
												</tr>
											);
										})}
									</tbody>
								</table>
							</div>
						)}
						<p className="mt-3 text-xs text-tertiary">{m.RISK_METHOD(LOOKBACK_DAYS, HALF_LIFE_HOURS / 24)}</p>
					</Panel>
				</>
			) : null}
		</div>
	);
}

export default function Risk() {
	const [drill, go] = useDrill();
	return isDrilled(drill) ? <DrillLevel drill={drill} go={go} /> : <RiskList drill={drill} go={go} />;
}
