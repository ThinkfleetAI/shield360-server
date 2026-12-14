"use client";

import type { ReactNode } from "react";
import { cx } from "@/utils/cx";

// SHIELD: command-center frame — the pieces every workspace's command center
// is built from: a stat tile with an optional sparkline, a numbered question
// section, a bar list and a quiet note. Presentation only, workspace-neutral,
// no strings of their own (every label is passed in).

export type Tone = "neutral" | "good" | "warning" | "danger" | "info";

const TONE_TEXT: Record<Tone, string> = {
	neutral: "text-text-primary",
	good: "text-success-primary",
	warning: "text-warning-primary",
	danger: "text-error-primary",
	info: "text-brand-secondary",
};
const TONE_BAR: Record<Tone, string> = {
	neutral: "bg-fg-quaternary",
	good: "bg-fg-success-secondary",
	warning: "bg-fg-warning-secondary",
	danger: "bg-fg-error-secondary",
	info: "bg-fg-brand-secondary",
};
const TONE_STROKE: Record<Tone, string> = {
	neutral: "stroke-fg-quaternary",
	good: "stroke-fg-success-secondary",
	warning: "stroke-fg-warning-secondary",
	danger: "stroke-fg-error-secondary",
	info: "stroke-fg-brand-secondary",
};

export const SURFACE = "rounded-xl bg-bg-primary ring-1 ring-border-secondary";

/** A small line of values, oldest first. Hidden from assistive tech: the tile states the number. */
export function Sparkline({ values, tone = "neutral", label, className }: { values: number[]; tone?: Tone; label?: string; className?: string }) {
	const w = 96;
	const h = 24;
	if (values.length < 2) return <div className={cx("h-6 w-24", className)} aria-hidden />;
	const max = Math.max(1, ...values);
	const step = w / (values.length - 1);
	const points = values.map((v, i) => `${(i * step).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`).join(" ");
	return (
		<svg viewBox={`0 0 ${w} ${h}`} className={cx("h-6 w-24 overflow-visible", className)} role={label ? "img" : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
			<polyline points={points} fill="none" strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" className={TONE_STROKE[tone]} />
		</svg>
	);
}

export function StatTile({
	label,
	value,
	hint,
	tone = "neutral",
	spark,
	loading,
	unavailable,
	onClick,
}: {
	label: string;
	value: ReactNode;
	hint?: ReactNode;
	tone?: Tone;
	spark?: { values: number[]; label?: string };
	loading?: boolean;
	/** Shown instead of the value: the role does not reach it, or it could not be read. */
	unavailable?: string | null;
	onClick?: () => void;
}) {
	const body = (
		<>
			<span className="text-xs font-medium text-tertiary">{label}</span>
			<div className="flex items-end justify-between gap-2">
				{loading ? (
					<span className="h-7 w-12 animate-pulse rounded bg-bg-tertiary" aria-hidden />
				) : unavailable ? (
					<span className="text-xs text-quaternary">{unavailable}</span>
				) : (
					<span className={cx("text-2xl font-semibold tabular-nums leading-none", TONE_TEXT[tone])}>{value}</span>
				)}
				{spark && !loading && !unavailable ? <Sparkline values={spark.values} tone={tone} label={spark.label} /> : null}
			</div>
			{hint && !loading ? <span className="truncate text-xs text-tertiary">{hint}</span> : null}
		</>
	);
	const cls = cx(SURFACE, "flex min-w-0 flex-col gap-1.5 px-3 py-2.5 text-left");
	return onClick ? (
		<button type="button" onClick={onClick} className={cx(cls, "transition hover:ring-border-primary focus-visible:ring-2 focus-visible:ring-brand")}>
			{body}
		</button>
	) : (
		<div className={cls}>{body}</div>
	);
}

/** One numbered question, with its one-line answer and what to do next. */
export function QuestionSection({
	index,
	question,
	answer,
	actions,
	children,
	className,
	id,
}: {
	/** The question's number on the page; supporting panels have none. */
	index?: number;
	question: string;
	answer?: ReactNode;
	actions?: ReactNode;
	children: ReactNode;
	className?: string;
	id?: string;
}) {
	const headingId = id ? `${id}-heading` : undefined;
	return (
		<section aria-labelledby={headingId} id={id} className={cx(SURFACE, "flex min-w-0 flex-col gap-3 p-3", className)}>
			<header className="flex items-start gap-2">
				{index !== undefined ? (
					<span className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-bg-tertiary text-[11px] font-semibold tabular-nums text-secondary" aria-hidden>
						{index}
					</span>
				) : null}
				<div className="min-w-0 flex-1">
					<h2 id={headingId} className="text-sm font-semibold text-text-primary">
						{question}
					</h2>
					{answer ? <p className="mt-0.5 text-xs text-tertiary">{answer}</p> : null}
				</div>
				{actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
			</header>
			{children}
		</section>
	);
}

export type BarItem = { key: string; label: ReactNode; value: number; detail?: ReactNode; tone?: Tone; onClick?: () => void };

/** Rows with a proportional bar; the biggest value fills the row. */
/** SHIELD: drill-down — `onPick` opens a row's next level when the row carries no onClick of its own. */
export function BarList({ items, empty, format = (n) => n.toLocaleString(), onPick }: { items: BarItem[]; empty: ReactNode; format?: (n: number) => string; onPick?: (item: BarItem) => void }) {
	if (!items.length) return <Note>{empty}</Note>;
	const max = Math.max(1, ...items.map((i) => i.value));
	return (
		<ul className="flex flex-col gap-1">
			{items.map((item) => {
				const row = (
					<>
						<div className="relative min-w-0 flex-1">
							<div className={cx("absolute inset-y-0 left-0 rounded opacity-20", TONE_BAR[item.tone ?? "neutral"])} style={{ width: `${Math.max(2, (item.value / max) * 100)}%` }} aria-hidden />
							<div className="relative truncate px-1.5 py-0.5 text-xs text-secondary">{item.label}</div>
						</div>
						{item.detail ? <span className="shrink-0 text-[11px] text-quaternary">{item.detail}</span> : null}
						<span className="w-14 shrink-0 text-right text-xs font-medium tabular-nums text-text-primary">{format(item.value)}</span>
					</>
				);
				const click = item.onClick ?? (onPick ? () => onPick(item) : undefined);
				return (
					<li key={item.key}>
						{click ? (
							<button type="button" onClick={click} className="flex w-full items-center gap-2 rounded text-left hover:bg-bg-secondary">
								{row}
							</button>
						) : (
							<div className="flex items-center gap-2">{row}</div>
						)}
					</li>
				);
			})}
		</ul>
	);
}

/** A segmented bar of parts of one whole, with its legend. SHIELD: drill-down — with `onPick`, a part's legend entry opens what it counts. */
export function SplitBar({ parts, empty, onPick }: { parts: { key: string; label: string; value: number; tone: Tone }[]; empty: ReactNode; onPick?: (key: string) => void }) {
	const total = parts.reduce((s, p) => s + p.value, 0);
	if (!total) return <Note>{empty}</Note>;
	return (
		<div className="flex flex-col gap-1.5">
			<div className="flex h-2 w-full overflow-hidden rounded-full bg-bg-tertiary" aria-hidden>
				{parts.map((p) => (p.value ? <div key={p.key} className={TONE_BAR[p.tone]} style={{ width: `${(p.value / total) * 100}%` }} /> : null))}
			</div>
			<ul className="flex flex-wrap gap-x-3 gap-y-0.5">
				{parts.map((p) => {
					const inner = (
						<>
							<span className={cx("size-2 rounded-full", TONE_BAR[p.tone])} aria-hidden />
							{p.label}
							<span className="font-medium tabular-nums text-secondary">{p.value.toLocaleString()}</span>
						</>
					);
					return (
						<li key={p.key} className="flex items-center gap-1 text-xs text-tertiary">
							{onPick && p.value ? (
								<button type="button" onClick={() => onPick(p.key)} className="flex items-center gap-1 rounded hover:underline">
									{inner}
								</button>
							) : (
								inner
							)}
						</li>
					);
				})}
			</ul>
		</div>
	);
}

export function Note({ children, tone = "neutral" }: { children: ReactNode; tone?: Tone }) {
	return <p className={cx("text-xs", tone === "danger" ? "text-error-primary" : "text-tertiary")}>{children}</p>;
}

export function SubHeading({ children }: { children: ReactNode }) {
	return <h3 className="text-[11px] font-semibold uppercase tracking-wide text-quaternary">{children}</h3>;
}
