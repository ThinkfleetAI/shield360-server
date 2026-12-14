"use client";

// SHIELD: behavior engine — one finding in a side panel: what was observed
// against the app's usual range (and the history that range came from), the
// recent buckets drawn against it, a prediction's target, a new log pattern,
// the change just before it, and where to look next: the app's logs and traces
// over the finding's window, or Rex asked about it.

import type { ReactNode } from "react";
import Link from "next/link";
import { FileText, GitBranch, Sparkles } from "lucide-react";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import getMessage from "@/constants/messages";
import { findingSummary, findingTitle, formatSignalValue, signalLabel } from "@/lib/behavior/describe";
import { findingLinks, findingRexHref } from "@/lib/behavior/links";
import type { BehaviorFindingView } from "@/lib/behavior/shared";

const LINK = "inline-flex items-center gap-1.5 rounded-md border border-stone-200 px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-200 dark:hover:bg-stone-800";

function Row({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex justify-between gap-4 border-t border-stone-100 py-1.5 text-sm first:border-t-0 dark:border-stone-800">
			<dt className="text-stone-500 dark:text-stone-400">{label}</dt>
			<dd className="text-right font-medium tabular-nums text-stone-900 dark:text-stone-100">{children}</dd>
		</div>
	);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className="flex flex-col gap-1">
			<h3 className="text-xs font-medium uppercase tracking-wide text-stone-500 dark:text-stone-400">{title}</h3>
			{children}
		</section>
	);
}

/** The recent buckets as bars, with the usual value as a line and usual ± spread as a band. */
export function RangeChart({ values, expected, spread }: { values: number[]; expected?: number; spread?: number }) {
	if (!values.length) return null;
	const hasBand = typeof expected === "number" && Number.isFinite(expected);
	const lo = hasBand ? Math.max(0, expected! - (spread || 0)) : 0;
	const hi = hasBand ? expected! + (spread || 0) : 0;
	const max = Math.max(...values, hi, 1e-9);
	const W = 300;
	const H = 90;
	const y = (v: number) => H - (v / max) * (H - 4);
	const bw = W / values.length;
	return (
		<svg viewBox={`0 0 ${W} ${H}`} className="h-28 w-full" role="img" aria-label={getMessage().BEHAVIOR_DETAIL_CHART}>
			{hasBand ? <rect x={0} y={y(hi)} width={W} height={Math.max(1, y(lo) - y(hi))} className="fill-sky-100 dark:fill-sky-950" /> : null}
			{values.map((v, i) => (
				<rect
					key={i}
					x={i * bw + bw * 0.15}
					y={y(v)}
					width={bw * 0.7}
					height={Math.max(1, H - y(v))}
					className={hasBand && v > hi ? "fill-rose-500" : hasBand && v < lo ? "fill-amber-500" : "fill-stone-400 dark:fill-stone-500"}
				>
					<title>{String(v)}</title>
				</rect>
			))}
			{hasBand ? <line x1={0} x2={W} y1={y(expected!)} y2={y(expected!)} className="stroke-sky-600 dark:stroke-sky-400" strokeWidth={1.5} strokeDasharray="4 3" /> : null}
		</svg>
	);
}

export default function FindingDetail({
	finding,
	onClose,
	severityBadge,
	actions,
}: {
	finding: BehaviorFindingView | null;
	onClose: () => void;
	severityBadge?: ReactNode;
	actions?: ReactNode;
}) {
	const m = getMessage();
	const f = finding;
	const e = f?.evidence || {};
	const title = f ? findingTitle(f) : "";
	const links = f ? findingLinks(f) : null;
	const fmt = (v: number | undefined) => (f ? formatSignalValue(f.signal, v) : "");
	const change = e.correlatedChange;

	return (
		<Sheet open={Boolean(f)} onOpenChange={(open) => (!open ? onClose() : undefined)}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-lg">
				{f ? (
					<div className="flex flex-col gap-5">
						<SheetHeader>
							<div className="flex items-center gap-2">
								{severityBadge}
								<span className="text-xs text-stone-500 dark:text-stone-400">
									{f.entity || m.BEHAVIOR_NO_APP} · {f.signal === "log_pattern" ? m.BEHAVIOR_SIGNAL_LABELS.log_pattern : signalLabel(f.signal, f.dimension)} · {m.BEHAVIOR_STATUS_LABELS[f.status]}
								</span>
							</div>
							<SheetTitle>{title}</SheetTitle>
							<SheetDescription>{findingSummary(f)}</SheetDescription>
						</SheetHeader>
						{actions ? <div className="flex gap-2">{actions}</div> : null}

						<Section title={m.BEHAVIOR_DETAIL_WHAT}>
							<dl>
								<Row label={m.BEHAVIOR_DETAIL_OBSERVED}>{fmt(f.value)}</Row>
								{typeof e.expected === "number" ? <Row label={m.BEHAVIOR_DETAIL_EXPECTED}>{fmt(e.expected)}</Row> : null}
								{typeof e.spread === "number" ? <Row label={m.BEHAVIOR_DETAIL_SPREAD}>± {fmt(e.spread)}</Row> : null}
								{typeof e.score === "number" ? <Row label={m.BEHAVIOR_DETAIL_SCORE}>{m.BEHAVIOR_DETAIL_SCORE_VALUE(e.score)}</Row> : null}
								{e.baselineKind ? <Row label={m.BEHAVIOR_DETAIL_BASELINE}>{m.BEHAVIOR_DETAIL_BASELINE_KINDS[e.baselineKind]?.(e.baselinePoints ?? 0) ?? e.baselineKind}</Row> : null}
								{typeof e.threshold === "number" ? <Row label={m.BEHAVIOR_DETAIL_PREDICTION}>{m.BEHAVIOR_DETAIL_PREDICTION_VALUE(fmt(e.threshold), Math.round(e.etaMinutes ?? 0))}</Row> : null}
							</dl>
						</Section>

						{e.recent && e.recent.length > 1 ? (
							<Section title={m.BEHAVIOR_DETAIL_CHART}>
								<RangeChart values={e.recent} expected={e.expected} spread={e.spread} />
								<p className="text-[11px] text-stone-500 dark:text-stone-400">{m.BEHAVIOR_DETAIL_CHART_LEGEND}</p>
							</Section>
						) : null}

						{e.template ? (
							<Section title={m.BEHAVIOR_DETAIL_PATTERN}>
								<pre className="whitespace-pre-wrap wrap-break-word rounded-md bg-stone-100 p-2 font-mono text-xs dark:bg-stone-900">{e.template}</pre>
							</Section>
						) : null}

						{change ? (
							<Section title={m.BEHAVIOR_DETAIL_CHANGE}>
								<p className="text-sm text-stone-800 dark:text-stone-200">
									<span className="font-medium">{m.BEHAVIOR_CHANGE_KIND_LABELS[change.kind]}</span>: {m.BEHAVIOR_DETAIL_CHANGE_VALUE(change.label, Math.round(change.minutesBefore), change.sameEntity)}
								</p>
								<p className="text-[11px] text-stone-500 dark:text-stone-400">{m.BEHAVIOR_DETAIL_CHANGE_NOTE}</p>
							</Section>
						) : null}

						<Section title={m.BEHAVIOR_DETAIL_TIMES}>
							<dl>
								<Row label={m.BEHAVIOR_DETAIL_FIRST_SEEN}>{new Date(f.firstSeenAt).toLocaleString()}</Row>
								<Row label={m.BEHAVIOR_DETAIL_LAST_SEEN}>{new Date(f.lastSeenAt).toLocaleString()}</Row>
								<Row label={m.BEHAVIOR_DETAIL_OCCURRENCES}>{f.occurrences}</Row>
							</dl>
						</Section>

						{links ? (
							<Section title={m.BEHAVIOR_DETAIL_INVESTIGATE}>
								<div className="flex flex-wrap gap-2">
									{(links.primary === "logs" ? (["logs", "traces"] as const) : (["traces", "logs"] as const)).map((k) => (
										<Link key={k} href={links[k]} className={LINK}>
											{k === "logs" ? <FileText className="h-3.5 w-3.5" aria-hidden /> : <GitBranch className="h-3.5 w-3.5" aria-hidden />}
											{k === "logs" ? m.BEHAVIOR_DETAIL_LOGS : m.BEHAVIOR_DETAIL_TRACES}
										</Link>
									))}
									<Link href={findingRexHref(f, title)} className={LINK}>
										<Sparkles className="h-3.5 w-3.5" aria-hidden />
										{m.BEHAVIOR_DETAIL_REX}
									</Link>
								</div>
								<p className="text-[11px] text-stone-500 dark:text-stone-400">{m.BEHAVIOR_DETAIL_WINDOW}</p>
							</Section>
						) : null}
					</div>
				) : null}
			</SheetContent>
		</Sheet>
	);
}
