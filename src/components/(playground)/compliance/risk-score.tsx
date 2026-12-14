"use client";

/**
 * SHIELD: an AI asset's risk score (0–100) — the badge the inventory list
 * shows, and the breakdown on the asset's page that says where each point
 * came from, with the risks linked to it.
 */

import Link from "next/link";
import { Panel } from "@/components/(playground)/compliance/parts";
import getMessage from "@/constants/messages";
import type { AssetScore, ScoreFactor } from "@/lib/platform/governance/risk/score";
import type { RiskLevel } from "@/lib/platform/governance/risk/types";

export const SCORE_TONE: Record<string, string> = {
	high: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300",
	medium: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
	low: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
};

export const LEVEL_TONE: Record<RiskLevel, string> = {
	critical: "bg-red-600 text-white dark:bg-red-700 dark:text-red-50",
	high: "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300",
	medium: "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300",
	low: "bg-stone-100 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
};

/** `showLevel`: write the band beside the number ("47 · Medium"), where a rating people set sits next to it. */
export function RiskScoreBadge({ score, level, showLevel = false }: { score: number; level: string; showLevel?: boolean }) {
	const m = getMessage();
	return (
		<span
			className={`inline-flex w-fit min-w-9 justify-center whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-semibold tabular-nums ${SCORE_TONE[level] || SCORE_TONE.low}`}
			title={m.RISK_SCORE_LEVEL_LABELS[level] || level}
		>
			{score}
			{showLevel ? <span className="ml-1 font-medium">· {m.RISK_LEVEL_LABELS[level] || level}</span> : null}
		</span>
	);
}

export function RiskLevelBadge({ level, score }: { level: RiskLevel; score?: number }) {
	const m = getMessage();
	return (
		<span className={`inline-flex w-fit whitespace-nowrap rounded-sm px-1.5 py-0.5 text-xs font-medium ${LEVEL_TONE[level]}`}>
			{m.RISK_LEVEL_LABELS[level]}
			{score !== undefined ? <span className="ml-1 tabular-nums opacity-80">{score}</span> : null}
		</span>
	);
}

function factorText(f: ScoreFactor) {
	const m = getMessage();
	return m.RISK_SCORE_FACTOR_DETAIL(f.id, f.detail);
}

type LinkedRisk = { id: string; title: string; category: string; score: number; level: RiskLevel; status: string; source: string };

export function RiskScoreBreakdown({ score, threshold, risks, assetKey }: { score: AssetScore | null; threshold: number; risks: LinkedRisk[] | null; assetKey: string }) {
	const m = getMessage();
	if (!score) return null;
	return (
		<Panel
			title={m.RISK_SCORE_PANEL_TITLE}
			actions={
				risks ? (
					<Link href={`/compliance/risk-register?asset=${encodeURIComponent(assetKey)}`} className="text-xs text-stone-600 hover:underline dark:text-stone-300">
						{m.RISK_SCORE_OPEN_REGISTER}
					</Link>
				) : null
			}
		>
			<div className="flex flex-wrap items-baseline gap-3">
				<span className="text-3xl font-semibold tabular-nums text-stone-900 dark:text-stone-100">{score.score}</span>
				<span className="text-sm text-stone-500 dark:text-stone-400">/ 100</span>
				<RiskScoreBadge score={score.score} level={score.level} />
				<span className="text-xs text-stone-500 dark:text-stone-400">{m.RISK_SCORE_THRESHOLD_NOTE(threshold)}</span>
			</div>
			{score.factors.length ? (
				<table className="mt-3 w-full text-left text-sm">
					<thead className="text-xs text-stone-500 dark:text-stone-400">
						<tr className="border-b border-stone-200 dark:border-stone-800">
							<th className="py-1.5 pr-3 font-medium">{m.RISK_SCORE_COL_FACTOR}</th>
							<th className="py-1.5 pr-3 font-medium">{m.RISK_SCORE_COL_WHY}</th>
							<th className="py-1.5 text-right font-medium">{m.RISK_SCORE_COL_POINTS}</th>
						</tr>
					</thead>
					<tbody className="text-stone-800 dark:text-stone-200">
						{score.factors.map((f) => (
							<tr key={f.id} className="border-b border-stone-100 last:border-0 dark:border-stone-800/60">
								<td className="py-1.5 pr-3">{m.RISK_SCORE_FACTOR_LABELS[f.id] || f.id}</td>
								<td className="py-1.5 pr-3 text-stone-600 dark:text-stone-400">{factorText(f)}</td>
								<td className="py-1.5 text-right tabular-nums">+{f.points}</td>
							</tr>
						))}
					</tbody>
				</table>
			) : (
				<p className="mt-2 text-sm text-stone-500 dark:text-stone-400">{m.RISK_SCORE_NO_FACTORS}</p>
			)}
			<p className="mt-2 text-xs text-stone-500 dark:text-stone-400">{m.RISK_SCORE_FOOTNOTE}</p>
			{risks ? (
				<div className="mt-4">
					<h3 className="text-xs font-medium text-stone-500 dark:text-stone-400">{m.RISK_SCORE_LINKED_TITLE(risks.length)}</h3>
					{risks.length ? (
						<ul className="mt-1.5 space-y-1.5 text-sm">
							{risks.map((r) => (
								<li key={r.id} className="flex items-center justify-between gap-2">
									<Link href={`/compliance/risk-register?risk=${encodeURIComponent(r.id)}`} className="truncate text-stone-800 hover:underline dark:text-stone-200">
										{r.title}
									</Link>
									<span className="flex shrink-0 items-center gap-2">
										<span className="text-xs text-stone-500 dark:text-stone-400">{m.RISK_STATUS_LABELS[r.status] || r.status}</span>
										<RiskLevelBadge level={r.level} score={r.score} />
									</span>
								</li>
							))}
						</ul>
					) : (
						<p className="mt-1 text-sm text-stone-500 dark:text-stone-400">{m.RISK_SCORE_NO_LINKED}</p>
					)}
				</div>
			) : null}
		</Panel>
	);
}
