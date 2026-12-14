"use client";

/**
 * SHIELD: business command centers — the frame every workspace's command
 * center is built from: a strip of the few numbers that matter, a queue of
 * what needs attention with its actions inline, a labeled section per
 * question the page answers, a setup checklist for a new account, and the
 * loading and error states. Presentation only; each command center passes its
 * own words and links (links stay inside its own workspace).
 */

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, Circle, RefreshCw } from "lucide-react";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import type { AttentionSeverity, Trend } from "@/lib/platform/command-center/types";

const CARD = "rounded-xl border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900";
const MUTED = "text-stone-500 dark:text-stone-400";

export function formatMoney(value: number | null | undefined, currency = "USD"): string {
	const v = Number(value) || 0;
	const big = Math.abs(v) >= 1000;
	return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: big ? 0 : 2, minimumFractionDigits: big ? 0 : 2 }).format(v);
}

export const formatPercent = (fraction: number) => `${Math.round(fraction * 100)}%`;

export function formatDay(iso: string): string {
	const d = new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso);
	return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: iso.length === 10 ? "UTC" : undefined });
}

/** "Up 40%", "Down 5%", "New" — more spend is the thing to look at. */
export function TrendText({ trend, moreIsBad = true }: { trend: Trend | null; moreIsBad?: boolean }) {
	const m = getMessage();
	if (!trend) return null;
	if (trend.change === null) return <span className="text-xs font-medium text-amber-700 dark:text-amber-300">{m.CC_TREND_NEW}</span>;
	const pct = `${Math.abs(Math.round(trend.change * 100))}%`;
	if (Math.abs(trend.change) < 0.005) return <span className={`text-xs ${MUTED}`}>{m.CC_TREND_FLAT}</span>;
	const up = trend.change > 0;
	const bad = up === moreIsBad;
	return <span className={`text-xs font-medium ${bad ? "text-amber-700 dark:text-amber-300" : "text-emerald-700 dark:text-emerald-300"}`}>{up ? m.CC_TREND_UP(pct) : m.CC_TREND_DOWN(pct)}</span>;
}

export type StatItem = {
	id: string;
	label: string;
	value: ReactNode;
	/** What the figure is: billed or estimated, the window, the scope. Always shown. */
	caption: ReactNode;
	badge?: ReactNode;
	tone?: "default" | "warning" | "danger" | "good";
	/** 0..100, drawn under the value (a budget used). */
	meter?: number | null;
};

const TONE: Record<NonNullable<StatItem["tone"]>, string> = {
	default: "text-stone-900 dark:text-stone-50",
	warning: "text-amber-700 dark:text-amber-300",
	danger: "text-red-700 dark:text-red-300",
	good: "text-emerald-700 dark:text-emerald-300",
};

export function StatStrip({ items }: { items: StatItem[] }) {
	return (
		<dl className={`grid grid-cols-1 gap-3 sm:grid-cols-2 ${items.length >= 5 ? "xl:grid-cols-5" : "xl:grid-cols-4"}`}>
			{items.map((item) => (
				<div key={item.id} className={`${CARD} flex flex-col p-4`}>
					<dt className="flex items-center justify-between gap-2 text-sm font-medium text-stone-600 dark:text-stone-300">
						<span>{item.label}</span>
						{item.badge}
					</dt>
					<dd className={`mt-2 text-2xl font-semibold tabular-nums ${TONE[item.tone ?? "default"]}`}>{item.value}</dd>
					{item.meter !== undefined && item.meter !== null ? (
						<div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-stone-100 dark:bg-stone-800" aria-hidden="true">
							<div
								className={`h-full rounded-full ${item.meter >= 100 ? "bg-red-500" : item.meter >= 80 ? "bg-amber-500" : "bg-emerald-500"}`}
								style={{ width: `${Math.min(100, Math.max(0, item.meter))}%` }}
							/>
						</div>
					) : null}
					<dd className={`mt-2 text-xs leading-relaxed ${MUTED}`}>{item.caption}</dd>
				</div>
			))}
		</dl>
	);
}

const SEVERITY_COLOR: Record<AttentionSeverity, "error" | "warning" | "gray"> = { high: "error", medium: "warning", low: "gray" };

export type AttentionEntry = {
	id: string;
	severity: AttentionSeverity;
	title: ReactNode;
	detail?: ReactNode;
	/** Buttons that act at once, or open the entry's form. */
	actions?: ReactNode;
	/** An inline form, shown under the entry when open. */
	form?: ReactNode;
	href?: string;
};

export function AttentionQueue({ entries, readOnly }: { entries: AttentionEntry[]; readOnly?: boolean }) {
	const m = getMessage();
	return (
		<section className={CARD} aria-labelledby="cc-attention">
			<header className="border-b border-stone-200 px-4 py-3 dark:border-stone-800">
				<h2 id="cc-attention" className="text-base font-semibold text-stone-900 dark:text-stone-50">
					{m.CC_NEEDS_ATTENTION}
				</h2>
				<p className={`text-xs ${MUTED}`}>{readOnly ? m.CC_READ_ONLY_NOTE : m.CC_NEEDS_ATTENTION_HINT}</p>
			</header>
			{entries.length ? (
				<ul className="divide-y divide-stone-100 dark:divide-stone-800">
					{entries.map((entry) => (
						<li key={entry.id} className="px-4 py-3">
							<div className="flex flex-wrap items-start justify-between gap-3">
								<div className="flex min-w-0 flex-1 items-start gap-3">
									<Badge type="pill-color" size="sm" color={SEVERITY_COLOR[entry.severity]}>
										{m.CC_SEVERITY[entry.severity]}
									</Badge>
									<div className="min-w-0">
										<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{entry.title}</p>
										{entry.detail ? <p className={`mt-0.5 text-xs ${MUTED}`}>{entry.detail}</p> : null}
									</div>
								</div>
								<div className="flex flex-wrap items-center gap-2">
									{readOnly ? null : entry.actions}
									{entry.href ? (
										<Link href={entry.href} className="inline-flex items-center gap-1 text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
											{m.CC_OPEN}
											<ArrowRight className="h-3 w-3" />
										</Link>
									) : null}
								</div>
							</div>
							{entry.form && !readOnly ? <div className="mt-3">{entry.form}</div> : null}
						</li>
					))}
				</ul>
			) : (
				<div className="flex items-center gap-3 px-4 py-6">
					<CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
					<div>
						<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{m.CC_ALL_CLEAR}</p>
						<p className={`text-xs ${MUTED}`}>{m.CC_ALL_CLEAR_HINT}</p>
					</div>
				</div>
			)}
		</section>
	);
}

/** One question the command center answers: the question, a one-line answer, what the figure is, the detail, and a way in. */
export function QuestionSection({
	id,
	question,
	answer,
	caption,
	href,
	children,
	state = "ready",
}: {
	id: string;
	question: string;
	answer?: ReactNode;
	caption?: ReactNode;
	href?: string;
	children?: ReactNode;
	state?: "ready" | "unavailable" | "no_permission";
}) {
	const m = getMessage();
	return (
		<section className={`${CARD} flex flex-col p-4`} aria-labelledby={`cc-q-${id}`}>
			<div className="flex items-start justify-between gap-3">
				<h2 id={`cc-q-${id}`} className="text-sm font-semibold text-stone-900 dark:text-stone-50">
					{question}
				</h2>
				{href ? (
					<Link href={href} className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-sky-700 hover:underline dark:text-sky-400">
						{m.CC_SECTION_DETAILS}
						<ArrowRight className="h-3 w-3" />
					</Link>
				) : null}
			</div>
			{state === "ready" ? (
				<>
					{answer ? <p className="mt-2 text-lg font-semibold text-stone-900 dark:text-stone-50">{answer}</p> : null}
					{caption ? <p className={`mt-1 text-xs ${MUTED}`}>{caption}</p> : null}
					{children ? <div className="mt-3 flex-1">{children}</div> : null}
				</>
			) : (
				<p className={`mt-2 text-sm ${MUTED}`}>{state === "no_permission" ? m.CC_NO_PERMISSION : m.CC_NOT_AVAILABLE}</p>
			)}
		</section>
	);
}

/** Label and figure rows inside a section. */
/** SHIELD: drill-down — a row with `href` opens the records behind its figure. */
export function FigureList({ rows }: { rows: { key: string; label: ReactNode; value: ReactNode; extra?: ReactNode; href?: string | null }[] }) {
	return (
		<ul className="space-y-1.5 text-sm">
			{rows.map((row) => (
				<li key={row.key} className="flex items-center justify-between gap-3">
					{row.href ? (
						<Link href={row.href} className="min-w-0 truncate text-sky-700 hover:underline dark:text-sky-400">
							{row.label}
						</Link>
					) : (
						<span className="min-w-0 truncate text-stone-700 dark:text-stone-300">{row.label}</span>
					)}
					<span className="flex shrink-0 items-center gap-2">
						{row.extra}
						<span className="tabular-nums font-medium text-stone-900 dark:text-stone-100">{row.value}</span>
					</span>
				</li>
			))}
		</ul>
	);
}

export function SetupChecklist({ steps }: { steps: { id: string; done: boolean; label: string; href?: string }[] }) {
	const m = getMessage();
	if (!steps.length || steps.every((s) => s.done)) return null;
	return (
		<section className={`${CARD} p-4`} aria-labelledby="cc-setup">
			<h2 id="cc-setup" className="text-base font-semibold text-stone-900 dark:text-stone-50">
				{m.CC_SETUP_TITLE}
			</h2>
			<p className={`text-xs ${MUTED}`}>{m.CC_SETUP_HINT}</p>
			<ol className="mt-3 space-y-2">
				{steps.map((step) => (
					<li key={step.id} className="flex items-center gap-2 text-sm">
						{step.done ? <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-label={m.CC_SETUP_DONE} /> : <Circle className="h-4 w-4 text-stone-400" aria-label={m.CC_SETUP_TODO} />}
						{step.href && !step.done ? (
							<Link href={step.href} className="text-sky-700 hover:underline dark:text-sky-400">
								{step.label}
							</Link>
						) : (
							<span className={step.done ? `${MUTED} line-through` : "text-stone-800 dark:text-stone-200"}>{step.label}</span>
						)}
					</li>
				))}
			</ol>
		</section>
	);
}

export function LoadingFrame() {
	return (
		<div className="flex flex-col gap-4" aria-busy="true" data-testid="cc-loading">
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
				{[0, 1, 2, 3].map((i) => (
					<div key={i} className={`${CARD} h-32 animate-pulse`} />
				))}
			</div>
			<div className={`${CARD} h-48 animate-pulse`} />
			<div className="grid gap-4 lg:grid-cols-2">
				{[0, 1].map((i) => (
					<div key={i} className={`${CARD} h-40 animate-pulse`} />
				))}
			</div>
		</div>
	);
}

export function ErrorFrame({ onRetry }: { onRetry: () => void }) {
	const m = getMessage();
	return (
		<div role="alert" className="flex flex-col items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-200">
			<div className="flex items-center gap-2">
				<AlertTriangle className="h-4 w-4" aria-hidden="true" />
				<span>{m.CC_LOAD_FAILED}</span>
			</div>
			<Button size="sm" color="secondary" onPress={onRetry}>
				{m.CC_RETRY}
			</Button>
		</div>
	);
}

export function PartialNote({ parts }: { parts: string[] }) {
	const m = getMessage();
	if (!parts.length) return null;
	return <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200">{m.CC_PARTIAL(parts.join(", "))}</p>;
}

export function RefreshButton({ loading, updatedAt, onRefresh }: { loading: boolean; updatedAt: Date | null; onRefresh: () => void }) {
	const m = getMessage();
	return (
		<span className="flex items-center gap-2">
			{updatedAt ? <span className={`text-xs ${MUTED}`}>{m.CC_UPDATED(updatedAt.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }))}</span> : null}
			<Button size="sm" color="secondary" iconLeading={RefreshCw} isLoading={loading} onPress={onRefresh}>
				{m.CC_REFRESH}
			</Button>
		</span>
	);
}

/** An inline form under an attention entry: its fields, Save and Cancel. */
export function InlineForm({ children, onSubmit, onCancel, busy, error, submitLabel }: { children: ReactNode; onSubmit: () => void; onCancel: () => void; busy: boolean; error?: string | null; submitLabel?: string }) {
	const m = getMessage();
	return (
		<form
			className="flex flex-wrap items-end gap-2 rounded-lg border border-stone-200 bg-stone-50 p-3 dark:border-stone-800 dark:bg-stone-950"
			onSubmit={(e) => {
				e.preventDefault();
				onSubmit();
			}}
		>
			{children}
			<Button size="sm" color="primary" type="submit" isLoading={busy}>
				{submitLabel || m.CC_SAVE}
			</Button>
			<Button size="sm" color="tertiary" onPress={onCancel} isDisabled={busy}>
				{m.CC_CANCEL}
			</Button>
			{error ? (
				<p role="alert" className="w-full text-xs text-red-700 dark:text-red-300">
					{error}
				</p>
			) : null}
		</form>
	);
}

/** Which entry's form is open; one at a time. */
export function useOpenForm() {
	const [open, setOpen] = useState<string | null>(null);
	return { open, toggle: (id: string) => setOpen((current) => (current === id ? null : id)), close: () => setOpen(null) };
}
