"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { EffectiveMatrix } from "@/lib/platform/agent-authorization/simulate";
import { ACTIONS } from "@/lib/platform/agent-authorization/types";
import { Chip, INPUT, MUTED, ROW, SECTION_CLASSES, TABLE, TD, TH, THEAD, day, when } from "./shared";

// SHIELD: agent authorization — "what could this agent do?": every tool and
// action, data scope, model, destination, spend limit and run context, as the
// decision function decides it now; optionally as a person (on-behalf-of).

const usd = (n: number | null) => (n === null ? null : `$${n.toFixed(2)}`);

export default function Matrix({ matrix, onAs }: { matrix: EffectiveMatrix; onAs: (email: string) => void }) {
	const m = getMessage();
	const [as, setAs] = useState("");
	const none = <p className={MUTED}>{m.AGENT_AUTHZ_MATRIX_NONE}</p>;
	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-end gap-2">
				<label className="flex min-w-64 flex-col gap-1 text-xs text-stone-600 dark:text-stone-300">
					{m.AGENT_AUTHZ_MATRIX_AS}
					<input className={INPUT} value={as} onChange={(e) => setAs(e.target.value)} placeholder={m.AGENT_AUTHZ_EMAIL_PLACEHOLDER} />
				</label>
				<Button size="sm" variant="outline" onClick={() => onAs(as.trim())}>
					{m.AGENT_AUTHZ_MATRIX_SHOW}
				</Button>
				<span className={MUTED}>{m.AGENT_AUTHZ_MATRIX_AS_HINT}</span>
			</div>
			{matrix.delegator && (
				<p className="text-xs text-stone-700 dark:text-stone-200">
					{matrix.delegator.known
						? m.AGENT_AUTHZ_MATRIX_DELEGATOR(matrix.delegator.actions.map((a) => m.AGENT_AUTHZ_ACTION_LABELS[a] ?? a).join(", "))
						: m.AGENT_AUTHZ_MATRIX_DELEGATOR_UNKNOWN}
				</p>
			)}
			<p className={MUTED}>{m.AGENT_AUTHZ_POLICY_VERSION(matrix.policyVersion)}</p>

			<section className={SECTION_CLASSES}>
				<h3 className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.AGENT_AUTHZ_MATRIX_TOOLS}</h3>
				{!matrix.tools.length ? (
					<p className={MUTED}>{m.AGENT_AUTHZ_NO_GRANTS}</p>
				) : (
					<div className="overflow-x-auto">
						<table className={TABLE}>
							<thead className={THEAD}>
								<tr>
									<th className={TH}>{m.AGENT_AUTHZ_GRANT_SERVICE}</th>
									<th className={TH}>{m.AGENT_AUTHZ_COL_TARGET}</th>
									{ACTIONS.map((a) => (
										<th key={a} className={TH}>
											{m.AGENT_AUTHZ_ACTION_LABELS[a]}
										</th>
									))}
								</tr>
							</thead>
							<tbody>
								{matrix.tools.flatMap((s) =>
									(s.tools.length ? s.tools : [{ name: "—", action: "read" as const, allowed: false, via: null }]).map((t, i) => (
										<tr key={`${s.grantId}:${t.name}`} className={ROW}>
											<td className={TD}>
												{i === 0 && (
													<>
														{s.name}
														<div className="mt-0.5 flex flex-wrap gap-1">
															{s.expired && <Chip tone="bad">{m.AGENT_AUTHZ_GRANT_EXPIRED}</Chip>}
															{!s.expired && s.expiresAt && <Chip tone="warn">{m.AGENT_AUTHZ_GRANT_EXPIRES_ON(day(s.expiresAt))}</Chip>}
															{s.elevationId && <Chip>{m.AGENT_AUTHZ_GRANT_ELEVATION}</Chip>}
														</div>
													</>
												)}
											</td>
											<td className={`${TD} font-mono`}>{t.name}</td>
											{ACTIONS.map((a) => (
												<td key={a} className={TD}>
													{a !== t.action ? (
														<span className={MUTED}>·</span>
													) : t.allowed ? (
														<Chip tone="ok">{t.via === "elevation" ? m.AGENT_AUTHZ_GRANT_ELEVATION : m.AGENT_AUTHZ_OUTCOME_LABELS.allow}</Chip>
													) : (
														<Chip tone="bad">{m.AGENT_AUTHZ_OUTCOME_LABELS.deny}</Chip>
													)}
												</td>
											))}
										</tr>
									))
								)}
							</tbody>
						</table>
					</div>
				)}
			</section>

			<div className="grid gap-4 md:grid-cols-2">
				<section className={SECTION_CLASSES}>
					<h3 className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.AGENT_AUTHZ_MATRIX_DATA}</h3>
					{!matrix.data.length ? (
						<p className={MUTED}>{m.AGENT_AUTHZ_MATRIX_NO_DATA}</p>
					) : (
						matrix.data.map((d) => (
							<div key={d.id} className="text-xs text-stone-800 dark:text-stone-100">
								<div className="font-medium">
									{d.name} {!d.enabled && <Chip tone="bad">{m.AGENT_AUTHZ_OUTCOME_LABELS.deny}</Chip>}
								</div>
								<div className="font-mono">{d.tables.join(", ")}</div>
								<div className={MUTED}>
									{m.AGENT_AUTHZ_MATRIX_CLEAR}: {d.clearClasses.join(", ") || "—"} · {m.AGENT_AUTHZ_MATRIX_MASKED}: {d.maskedClasses.join(", ") || "—"} · {m.AGENT_AUTHZ_MATRIX_PURPOSES}: {d.purposes.join(", ") || "—"}
								</div>
							</div>
						))
					)}
				</section>
				<section className={SECTION_CLASSES}>
					<h3 className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.AGENT_AUTHZ_MATRIX_MODELS}</h3>
					{matrix.models.length ? <p className="font-mono text-xs text-stone-800 dark:text-stone-100">{matrix.models.join(", ")}</p> : none}
					{matrix.orgModels?.enabled && <p className={MUTED}>{m.AGENT_AUTHZ_MATRIX_ORG_LIST}</p>}
					<h3 className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.AGENT_AUTHZ_MATRIX_SPEND}</h3>
					{matrix.spend.dailyUsd === null && matrix.spend.monthlyUsd === null ? (
						<p className={MUTED}>{m.AGENT_AUTHZ_MATRIX_NO_LIMIT}</p>
					) : (
						<ul className="text-xs text-stone-800 dark:text-stone-100">
							{matrix.spend.dailyUsd !== null && <li>{`${m.AGENT_AUTHZ_FIELD_DAILY}: ${m.AGENT_AUTHZ_MATRIX_SPEND_LINE(usd(matrix.spend.dailyUsd)!, usd(matrix.spend.todayUsd)!)}`}</li>}
							{matrix.spend.monthlyUsd !== null && <li>{`${m.AGENT_AUTHZ_FIELD_MONTHLY}: ${m.AGENT_AUTHZ_MATRIX_SPEND_LINE(usd(matrix.spend.monthlyUsd)!, usd(matrix.spend.monthUsd)!)}`}</li>}
						</ul>
					)}
				</section>
				<section className={SECTION_CLASSES}>
					<h3 className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.AGENT_AUTHZ_MATRIX_DESTINATIONS}</h3>
					{matrix.destinations.length ? <p className="font-mono text-xs text-stone-800 dark:text-stone-100">{matrix.destinations.join(", ")}</p> : none}
					<h3 className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.AGENT_AUTHZ_MATRIX_RUN}</h3>
					{matrix.environments.length ? <p className="font-mono text-xs text-stone-800 dark:text-stone-100">{matrix.environments.join(", ")}</p> : none}
				</section>
				<section className={SECTION_CLASSES}>
					<h3 className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.AGENT_AUTHZ_MATRIX_ELEVATIONS}</h3>
					{matrix.elevations.length
						? matrix.elevations.map((e) => (
								<p key={e.id} className="text-xs text-stone-800 dark:text-stone-100">
									<span className="font-mono">{e.target}</span> {e.action && `(${m.AGENT_AUTHZ_ACTION_LABELS[e.action] ?? e.action})`} — {m.AGENT_AUTHZ_APPROVED_UNTIL(when(e.expiresAt))}
								</p>
							))
						: none}
				</section>
			</div>
		</div>
	);
}
