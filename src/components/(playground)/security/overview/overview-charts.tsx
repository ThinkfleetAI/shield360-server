"use client";

/**
 * SHIELD: security overview charts — the small chart pieces of Security →
 * Overview → Charts. Presentation only, reusable (the AI Defense command
 * center or a report can draw them from the same data).
 *
 * Layer colors are a colorblind-safe set (Okabe-Ito), and "got through" is
 * never color alone: those segments are striped and say so in the legend and
 * the tooltip. Every chart sits in the chart frame, which carries its measure,
 * window and scope and a table of the same values.
 */

import { SOV_LAYERS, type SovBucket, type SovLayer } from "@/lib/security/overview/shared";
import getMessage from "@/constants/messages";
import { cx } from "@/utils/cx";

export const LAYER_FILL: Record<SovLayer, string> = {
	edge_waf: "#0072B2",
	edge_rules: "#56B4E9",
	rasp: "#009E73",
	defend: "#CC79A7",
};

const time = new Intl.DateTimeFormat("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
export const fmtTime = (iso: string) => time.format(new Date(iso));

/** Stripes for "got through", one pattern per layer color. */
function Patterns() {
	return (
		<defs>
			{SOV_LAYERS.map((l) => (
				<pattern key={l} id={`sov-through-${l}`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
					<rect width="6" height="6" fill={LAYER_FILL[l]} opacity="0.35" />
					<line x1="0" y1="0" x2="0" y2="6" stroke={LAYER_FILL[l]} strokeWidth="3" />
				</pattern>
			))}
		</defs>
	);
}

/** Columns over time, each split by layer into blocked (solid) and got through (striped). Click a column to drill into it. */
export function LayerColumns({ buckets, layers, label, onPick }: { buckets: SovBucket[]; layers: readonly SovLayer[]; label: string; onPick?: (at: string) => void }) {
	const m = getMessage();
	const w = 600;
	const h = 160;
	const gap = 6;
	const bw = w / Math.max(1, buckets.length) - gap;
	const totals = buckets.map((b) => layers.reduce((s, l) => s + b.blocked[l] + b.allowed[l], 0));
	const max = Math.max(1, ...totals);
	return (
		<svg viewBox={`0 0 ${w} ${h + 18}`} className="h-48 w-full" role="img" aria-label={label}>
			<Patterns />
			{buckets.map((b, i) => {
				let y = h;
				const x = i * (bw + gap);
				const parts = layers.flatMap((l) => [
					{ key: `${l}-b`, value: b.blocked[l], fill: LAYER_FILL[l], tip: `${m.SOV_LAYER_LABELS[l]}: ${b.blocked[l].toLocaleString("en-US")} ${m.SOV_BLOCKED}` },
					{ key: `${l}-a`, value: b.allowed[l], fill: `url(#sov-through-${l})`, tip: `${m.SOV_LAYER_LABELS[l]}: ${b.allowed[l].toLocaleString("en-US")} ${m.SOV_GOT_THROUGH}` },
				]);
				return (
					<g key={b.at} className={cx(onPick && "cursor-pointer")} onClick={onPick ? () => onPick(b.at) : undefined}>
						<title>{`${fmtTime(b.at)} · ${totals[i].toLocaleString("en-US")}`}</title>
						{parts.map((p) => {
							if (p.value <= 0) return null;
							const ph = (p.value / max) * (h - 4);
							y -= ph;
							return (
								<rect key={p.key} x={x} y={y} width={bw} height={ph} fill={p.fill}>
									<title>{`${fmtTime(b.at)} · ${p.tip}`}</title>
								</rect>
							);
						})}
						{i % 3 === 0 ? (
							<text x={x} y={h + 14} className="fill-text-tertiary text-[10px]">
								{fmtTime(b.at)}
							</text>
						) : null}
					</g>
				);
			})}
		</svg>
	);
}

export function LayerLegend({ layers }: { layers: readonly SovLayer[] }) {
	const m = getMessage();
	return (
		<ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-tertiary">
			{layers.map((l) => (
				<li key={l} className="flex items-center gap-1.5">
					<span className="inline-block size-3 rounded-sm" style={{ background: LAYER_FILL[l] }} aria-hidden />
					{m.SOV_LAYER_LABELS[l]}
				</li>
			))}
			<li className="flex items-center gap-1.5">
				<svg width="12" height="12" aria-hidden>
					<defs>
						<pattern id="sov-legend-stripe" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
							<line x1="0" y1="0" x2="0" y2="4" stroke="currentColor" strokeWidth="2" />
						</pattern>
					</defs>
					<rect width="12" height="12" rx="2" fill="url(#sov-legend-stripe)" />
				</svg>
				{m.SOV_STRIPED_MEANS}
			</li>
		</ul>
	);
}

/** Plain columns of one or two values over time (calls and denials; trap hits). */
/** SHIELD: drill-down — with `onPick`, a column opens what it counts (its start time). */
export function SimpleColumns({ buckets, label, primary, secondary, onPick }: { buckets: { at: string; a: number; b?: number }[]; label: string; primary: string; secondary?: string; onPick?: (at: string) => void }) {
	const w = 600;
	const h = 110;
	const gap = 6;
	const bw = w / Math.max(1, buckets.length) - gap;
	const max = Math.max(1, ...buckets.map((b) => b.a));
	return (
		<svg viewBox={`0 0 ${w} ${h + 18}`} className="h-36 w-full" role="img" aria-label={label}>
			<Patterns />
			{buckets.map((bk, i) => {
				const x = i * (bw + gap);
				const ah = (bk.a / max) * (h - 4);
				const bh = ((bk.b ?? 0) / max) * (h - 4);
				return (
					<g key={bk.at} onClick={onPick && bk.a ? () => onPick(bk.at) : undefined} className={onPick && bk.a ? "cursor-pointer hover:opacity-80" : undefined}>
						<title>{`${fmtTime(bk.at)} · ${primary}: ${bk.a.toLocaleString("en-US")}${secondary ? ` · ${secondary}: ${(bk.b ?? 0).toLocaleString("en-US")}` : ""}`}</title>
						<rect x={x} y={h - ah} width={bw} height={ah} fill="#56B4E9" opacity={0.6} />
						{bh > 0 ? <rect x={x} y={h - bh} width={bw} height={bh} fill="#0072B2" /> : null}
						{i % 3 === 0 ? (
							<text x={x} y={h + 14} className="fill-text-tertiary text-[10px]">
								{fmtTime(bk.at)}
							</text>
						) : null}
					</g>
				);
			})}
		</svg>
	);
}

/** A histogram of labelled bins. */
/** SHIELD: drill-down — with `onPick`, a bin is a button (its index); `selected` marks the picked one. */
export function Histogram({ bins, label, onPick, selected }: { bins: { label: string; count: number }[]; label: string; onPick?: (index: number) => void; selected?: number | null }) {
	const max = Math.max(1, ...bins.map((b) => b.count));
	return (
		<div role={onPick ? "group" : "img"} aria-label={label} className="flex h-36 items-end gap-2">
			{bins.map((b, i) => {
				const inner = (
					<>
						<span className="text-[11px] tabular-nums text-secondary">{b.count.toLocaleString("en-US")}</span>
						<div className={`w-full rounded-t bg-[#0072B2] dark:bg-[#56B4E9] ${selected === i ? "ring-2 ring-brand" : ""}`} style={{ height: `${Math.max(2, (b.count / max) * 96)}px` }} />
						<span className="text-[10px] text-tertiary">{b.label}</span>
					</>
				);
				return onPick && b.count ? (
					<button key={b.label} type="button" aria-pressed={selected === i} title={b.label} onClick={() => onPick(i)} className="flex flex-1 flex-col items-center gap-1 hover:opacity-80">
						{inner}
					</button>
				) : (
					<div key={b.label} className="flex flex-1 flex-col items-center gap-1">
						{inner}
					</div>
				);
			})}
		</div>
	);
}
