"use client";

// SHIELD: home posture — three score tiles (coverage, risk exposure, open
// security alerts). A tile opens its breakdown beneath the row; every number
// in a breakdown opens the list behind it. The risk tile says how its score
// is made ("What is the score?"). No peer benchmark: none exists to show.

import Link from "next/link";
import { useState } from "react";
import { Bell, ChevronDown, Gauge, HelpCircle, ShieldCheck } from "lucide-react";
import getMessage from "@/constants/messages";
import {
	COVERAGE_LINKS,
	POSTURE_LINKS,
	RISK_BANDS,
	RISK_CAPS,
	type RiskBand,
	type SecurityScores,
} from "@/lib/security/home-posture/shared";
import { CountLink, LINK_FOCUS, Notes, POSTURE_CARD, PostureLink } from "./posture-ui";

type TileId = "coverage" | "risk" | "alerts";

const BAND_TONE: Record<RiskBand, string> = {
	low: "text-emerald-700 dark:text-emerald-400",
	medium: "text-amber-700 dark:text-amber-400",
	high: "text-orange-700 dark:text-orange-400",
	critical: "text-red-700 dark:text-red-400",
};
const BAND_FILL: Record<RiskBand, string> = {
	low: "bg-emerald-200 dark:bg-emerald-900/70",
	medium: "bg-amber-200 dark:bg-amber-900/70",
	high: "bg-orange-200 dark:bg-orange-900/70",
	critical: "bg-red-200 dark:bg-red-900/70",
};

/** The 0–100 scale in its four labeled bands, with a marker at the score. */
export function RiskBandBar({ score }: { score: number }) {
	const m = getMessage();
	const bands = [...RISK_BANDS].reverse();
	return (
		<div className="mt-2" aria-hidden>
			<div className="relative flex h-2 w-full overflow-hidden rounded-full">
				{bands.map((b, i) => {
					const next = bands[i + 1]?.min ?? 100;
					return <span key={b.band} className={BAND_FILL[b.band]} style={{ width: `${next - b.min}%` }} />;
				})}
				<span className="absolute top-[-2px] h-3 w-0.5 rounded-sm bg-stone-900 dark:bg-stone-100" style={{ left: `calc(${Math.max(0, Math.min(100, score))}% - 1px)` }} />
			</div>
			<div className="mt-1 flex text-[10px] text-stone-500 dark:text-stone-400">
				{bands.map((b, i) => {
					const next = bands[i + 1]?.min ?? 100;
					return (
						<span key={b.band} style={{ width: `${next - b.min}%` }}>
							{m.HOME_POSTURE_BAND[b.band]}
						</span>
					);
				})}
			</div>
		</div>
	);
}

function Tile({ id, open, onToggle, title, icon, children }: { id: TileId; open: boolean; onToggle: (id: TileId) => void; title: string; icon: React.ReactNode; children: React.ReactNode }) {
	return (
		<div className={`${POSTURE_CARD} ${open ? "ring-2 ring-sky-500/60" : ""}`} data-testid={`score-tile-${id}`}>
			<button
				type="button"
				aria-expanded={open}
				aria-controls="home-posture-breakdown"
				onClick={() => onToggle(id)}
				className="flex flex-1 flex-col items-stretch gap-1 rounded-lg p-4 text-left outline-hidden hover:bg-stone-50 focus-visible:ring-2 focus-visible:ring-sky-500 dark:hover:bg-stone-800/50"
			>
				<span className="flex items-center gap-1.5 text-xs font-medium text-stone-500 dark:text-stone-400">
					{icon}
					<span className="flex-1">{title}</span>
					<ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
				</span>
				{children}
			</button>
		</div>
	);
}

function CoverageBreakdown({ scores }: { scores: SecurityScores }) {
	const m = getMessage();
	const { coverage } = scores;
	return (
		<div className="space-y-3">
			<p className="text-xs text-stone-500 dark:text-stone-400">{m.HOME_POSTURE_COVERAGE_HELP}</p>
			<ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
				{coverage.layers.map((layer) => (
					<li key={layer.id} className="rounded-md border border-stone-200 p-2.5 dark:border-stone-700" data-testid={`coverage-layer-${layer.id}`}>
						<div className="flex items-baseline justify-between gap-2">
							<span className="text-xs font-medium text-stone-700 dark:text-stone-200">{m.HOME_POSTURE_LAYER[layer.id]}</span>
							<span className="text-sm font-semibold tabular-nums text-stone-900 dark:text-stone-100">{layer.score === null ? m.HOME_POSTURE_LAYER_STATE[layer.state] : `${layer.score}%`}</span>
						</div>
						{layer.state === "measured" ? (
							<div className="mt-1.5">
								<div className="h-1.5 w-full overflow-hidden rounded-full bg-stone-100 dark:bg-stone-800">
									<div className="h-full rounded-full bg-sky-500" style={{ width: `${layer.score ?? 0}%` }} />
								</div>
								<Link href={COVERAGE_LINKS[layer.id]} className={`${LINK_FOCUS} mt-1 inline-block text-[11px] text-sky-700 dark:text-sky-400`}>
									{m.HOME_POSTURE_LAYER_OF(layer.id, layer.covered ?? 0, layer.total ?? 0)}
								</Link>
							</div>
						) : layer.state === "not_set_up" ? (
							<Link href={COVERAGE_LINKS[layer.id]} className={`${LINK_FOCUS} mt-1 inline-block text-[11px] text-sky-700 dark:text-sky-400`}>
								{m.HOME_POSTURE_LAYER_SET_UP}
							</Link>
						) : null}
					</li>
				))}
			</ul>
			{coverage.uncoveredApps.length ? (
				<div>
					<p className="text-xs font-medium text-stone-600 dark:text-stone-300">{m.HOME_POSTURE_UNCOVERED_APPS}</p>
					<ul className="mt-1 flex flex-wrap gap-1.5">
						{coverage.uncoveredApps.map((app) => (
							<li key={app}>
								<Link href={`${POSTURE_LINKS.apps}/${encodeURIComponent(app)}`} className={`${LINK_FOCUS} rounded-sm border border-stone-200 px-1.5 py-0.5 text-[11px] text-stone-700 dark:border-stone-700 dark:text-stone-200`}>
									{app}
								</Link>
							</li>
						))}
					</ul>
				</div>
			) : null}
			<p className="text-[11px] text-stone-500 dark:text-stone-400">{m.HOME_POSTURE_NO_BENCHMARK}</p>
		</div>
	);
}

function RiskBreakdown({ scores, showHelp }: { scores: SecurityScores; showHelp: boolean }) {
	const m = getMessage();
	const { risk } = scores;
	const rows = [
		{ id: "cves", label: m.HOME_POSTURE_RISK_PART.cves, points: risk.parts.cves, cap: RISK_CAPS.cves, href: POSTURE_LINKS.knownCves },
		{ id: "alerts", label: m.HOME_POSTURE_RISK_PART.alerts, points: risk.parts.alerts, cap: RISK_CAPS.alerts, href: POSTURE_LINKS.openAlerts },
		{ id: "coverage", label: m.HOME_POSTURE_RISK_PART.coverage, points: risk.parts.coverage, cap: RISK_CAPS.coverage, href: POSTURE_LINKS.protection },
	];
	return (
		<div className="space-y-3">
			{showHelp ? (
				<div id="home-posture-risk-help" className="rounded-md border border-sky-200 bg-sky-50 p-3 text-xs text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200">
					<p className="font-semibold">{m.HOME_POSTURE_RISK_HELP_TITLE}</p>
					<ul className="mt-1 list-disc space-y-0.5 pl-4">
						{m.HOME_POSTURE_RISK_HELP.map((line) => (
							<li key={line}>{line}</li>
						))}
					</ul>
				</div>
			) : null}
			<table className="w-full text-xs">
				<thead>
					<tr className="text-left text-stone-500 dark:text-stone-400">
						<th className="py-1 font-medium">{m.HOME_POSTURE_RISK_COL_PART}</th>
						<th className="py-1 text-right font-medium">{m.HOME_POSTURE_RISK_COL_POINTS}</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((r) => (
						<tr key={r.id} className="border-t border-stone-100 dark:border-stone-800" data-testid={`risk-part-${r.id}`}>
							<td className="py-1.5">
								<PostureLink href={r.href} className="text-sky-700 dark:text-sky-400">
									{r.label}
								</PostureLink>
							</td>
							<td className="py-1.5 text-right tabular-nums text-stone-800 dark:text-stone-200">{r.points === null ? m.HOME_POSTURE_UNKNOWN : m.HOME_POSTURE_POINTS_OF(r.points, r.cap)}</td>
						</tr>
					))}
				</tbody>
			</table>
			{risk.cves ? (
				<p className="text-xs text-stone-600 dark:text-stone-300">
					<Link href={POSTURE_LINKS.knownCves} className={`${LINK_FOCUS} text-sky-700 dark:text-sky-400`}>
						{m.HOME_POSTURE_CVE_FACTS(risk.cves.open, risk.cves.kev, risk.cves.critical + risk.cves.high, risk.cves.reached, risk.cves.upgradeOnly)}
					</Link>
				</p>
			) : null}
		</div>
	);
}

function AlertsBreakdown({ scores }: { scores: SecurityScores }) {
	const m = getMessage();
	const a = scores.openAlerts;
	if (!a) return <p className="text-xs text-stone-500 dark:text-stone-400">{m.HOME_POSTURE_ALERTS_HIDDEN}</p>;
	return (
		<dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
			{(["critical", "warning", "info"] as const).map((s) => (
				<div key={s}>
					<dt className="text-xs text-stone-500 dark:text-stone-400">{m.HOME_POSTURE_SEVERITY[s]}</dt>
					<dd className="text-base font-semibold">
						<CountLink value={a[s]} href={POSTURE_LINKS.openAlerts} label={m.HOME_POSTURE_SEVERITY[s]} />
					</dd>
				</div>
			))}
			<div>
				<dt className="text-xs text-stone-500 dark:text-stone-400">{m.HOME_POSTURE_ALERTS_ACKNOWLEDGED}</dt>
				<dd className="text-base font-semibold">
					<CountLink value={a.acknowledged} href={POSTURE_LINKS.acknowledgedAlerts} label={m.HOME_POSTURE_ALERTS_ACKNOWLEDGED} />
				</dd>
			</div>
		</dl>
	);
}

export default function ScoreTiles({ scores }: { scores: SecurityScores }) {
	const m = getMessage();
	const [open, setOpen] = useState<TileId | null>(null);
	const [help, setHelp] = useState(false);
	const toggle = (id: TileId) => setOpen((current) => (current === id ? null : id));
	const { coverage, risk, openAlerts } = scores;
	const openTotal = openAlerts ? openAlerts.critical + openAlerts.warning + openAlerts.info : null;
	return (
		<section aria-labelledby="home-posture-scores" className="flex flex-col gap-3">
			<h3 id="home-posture-scores" className="sr-only">
				{m.HOME_POSTURE_SCORES_TITLE}
			</h3>
			<div className="grid grid-cols-1 gap-4 md:grid-cols-3">
				<Tile id="coverage" open={open === "coverage"} onToggle={toggle} title={m.HOME_POSTURE_COVERAGE_TITLE} icon={<ShieldCheck className="h-3.5 w-3.5" aria-hidden />}>
					<span className="text-2xl font-semibold tabular-nums text-stone-900 dark:text-stone-100">{coverage.score === null ? "—" : `${coverage.score}%`}</span>
					<span className="text-[11px] text-stone-500 dark:text-stone-400">
						{coverage.score === null ? m.HOME_POSTURE_COVERAGE_NONE : m.HOME_POSTURE_COVERAGE_LAYERS(coverage.layers.filter((l) => l.state === "measured").length)}
					</span>
				</Tile>
				<Tile id="risk" open={open === "risk"} onToggle={toggle} title={m.HOME_POSTURE_RISK_TITLE} icon={<Gauge className="h-3.5 w-3.5" aria-hidden />}>
					<span className="flex items-baseline gap-2">
						<span className={`text-2xl font-semibold tabular-nums ${BAND_TONE[risk.band]}`}>{risk.score}</span>
						<span className={`text-xs font-medium ${BAND_TONE[risk.band]}`}>{m.HOME_POSTURE_BAND[risk.band]}</span>
					</span>
					<RiskBandBar score={risk.score} />
					{risk.missing.length ? <span className="text-[11px] text-stone-500 dark:text-stone-400">{m.HOME_POSTURE_RISK_MISSING(risk.missing.map((p) => m.HOME_POSTURE_RISK_PART[p]).join(", "))}</span> : null}
				</Tile>
				<Tile id="alerts" open={open === "alerts"} onToggle={toggle} title={m.HOME_POSTURE_ALERTS_TITLE} icon={<Bell className="h-3.5 w-3.5" aria-hidden />}>
					<span className={`text-2xl font-semibold tabular-nums ${openAlerts?.critical ? "text-red-700 dark:text-red-400" : "text-stone-900 dark:text-stone-100"}`}>{openTotal === null ? "—" : openTotal.toLocaleString()}</span>
					<span className="text-[11px] text-stone-500 dark:text-stone-400">{openAlerts ? m.HOME_POSTURE_ALERTS_CRITICAL(openAlerts.critical) : m.HOME_POSTURE_ALERTS_HIDDEN}</span>
				</Tile>
			</div>
			{open ? (
				<div id="home-posture-breakdown" role="region" aria-label={m.HOME_POSTURE_BREAKDOWN(open === "coverage" ? m.HOME_POSTURE_COVERAGE_TITLE : open === "risk" ? m.HOME_POSTURE_RISK_TITLE : m.HOME_POSTURE_ALERTS_TITLE)} className={`${POSTURE_CARD} p-4`} data-testid="score-breakdown">
					<div className="mb-3 flex items-center justify-between gap-2">
						<h4 className="text-sm font-semibold text-stone-900 dark:text-stone-100">
							{open === "coverage" ? m.HOME_POSTURE_COVERAGE_TITLE : open === "risk" ? m.HOME_POSTURE_RISK_TITLE : m.HOME_POSTURE_ALERTS_TITLE}
						</h4>
						{open === "risk" ? (
							<button type="button" aria-expanded={help} aria-controls="home-posture-risk-help" onClick={() => setHelp((h) => !h)} className={`${LINK_FOCUS} inline-flex items-center gap-1 text-xs text-sky-700 dark:text-sky-400`}>
								<HelpCircle className="h-3.5 w-3.5" aria-hidden />
								{m.HOME_POSTURE_RISK_HELP_TOGGLE}
							</button>
						) : null}
					</div>
					{open === "coverage" ? <CoverageBreakdown scores={scores} /> : open === "risk" ? <RiskBreakdown scores={scores} showHelp={help} /> : <AlertsBreakdown scores={scores} />}
				</div>
			) : null}
			<Notes unavailable={scores.unavailable} restricted={scores.restricted} />
		</section>
	);
}
