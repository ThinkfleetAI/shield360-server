"use client";

import type { ReactNode } from "react";
import { Button } from "@/components/base/buttons/button";
import { cx } from "@/utils/cx";

// SHIELD: security automation screens — the small pieces the three pages
// share. Untitled UI tokens only, so light and dark both follow the theme.
// No strings of their own: every label is passed in.

export const SURFACE = "rounded-xl bg-bg-primary ring-1 ring-border-secondary";
export const FIELD = "h-9 w-full rounded-lg bg-bg-primary px-3 text-sm text-text-primary shadow-xs ring-1 ring-border-primary ring-inset outline-none focus:ring-2 focus:ring-border-brand disabled:cursor-not-allowed disabled:opacity-60";
export const AREA = "min-h-20 w-full rounded-lg bg-bg-primary px-3 py-2 text-sm text-text-primary shadow-xs ring-1 ring-border-primary ring-inset outline-none focus:ring-2 focus:ring-border-brand disabled:opacity-60";
export const LABEL = "flex flex-col gap-1 text-xs font-medium text-tertiary";
export const TH = "px-3 py-2 text-left text-xs font-medium text-tertiary";
export const TD = "px-3 py-2 align-top text-sm text-text-secondary";

export type Tone = "neutral" | "good" | "warning" | "danger" | "info";

const TONES: Record<Tone, string> = {
	neutral: "bg-bg-secondary text-text-secondary ring-border-secondary",
	good: "bg-bg-success-primary text-success-primary ring-border-secondary",
	warning: "bg-bg-warning-primary text-warning-primary ring-border-secondary",
	danger: "bg-bg-error-primary text-error-primary ring-border-secondary",
	info: "bg-bg-brand-primary text-brand-secondary ring-border-secondary",
};

export function Pill({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
	return <span className={cx("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset", TONES[tone])}>{children}</span>;
}

export function Panel({ title, actions, children, className }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
	return (
		<section className={cx(SURFACE, "flex flex-col", className)}>
			{title || actions ? (
				<header className="flex flex-wrap items-center gap-2 border-b border-border-secondary px-4 py-3">
					{title ? <h2 className="text-sm font-semibold text-text-primary">{title}</h2> : null}
					{actions ? <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div> : null}
				</header>
			) : null}
			<div className="p-4">{children}</div>
		</section>
	);
}

export function Note({ tone = "neutral", children }: { tone?: "neutral" | "error"; children: ReactNode }) {
	return (
		<p role={tone === "error" ? "alert" : undefined} className={cx("rounded-lg px-3 py-2 text-sm", tone === "error" ? "bg-bg-error-primary text-error-primary" : "bg-bg-secondary text-tertiary")}>
			{children}
		</p>
	);
}

export function Loading({ label }: { label: string }) {
	return (
		<div className="flex flex-col gap-2" aria-busy="true" aria-label={label}>
			{[0, 1, 2].map((i) => (
				<div key={i} className="h-10 animate-pulse rounded-lg bg-bg-tertiary" />
			))}
		</div>
	);
}

export function Tabs<T extends string>({ value, options, onChange, label }: { value: T; options: { id: T; label: string; count?: number }[]; onChange: (v: T) => void; label: string }) {
	return (
		<div className="flex flex-wrap items-center gap-1" role="group" aria-label={label}>
			{options.map((o) => (
				<Button key={o.id} size="sm" color={o.id === value ? "primary" : "secondary"} onPress={() => onChange(o.id)} aria-pressed={o.id === value}>
					{o.count !== undefined ? `${o.label} (${o.count})` : o.label}
				</Button>
			))}
		</div>
	);
}

/** SHIELD: drill-down — with `onClick`, the tile opens what it counts (`active` marks the filter it set). */
export function Stat({ label, value, tone = "neutral", onClick, active }: { label: string; value: ReactNode; tone?: Tone; onClick?: () => void; active?: boolean }) {
	const text: Record<Tone, string> = { neutral: "text-text-primary", good: "text-success-primary", warning: "text-warning-primary", danger: "text-error-primary", info: "text-brand-secondary" };
	const body = (
		<>
			<span className="text-xs font-medium text-tertiary">{label}</span>
			<span className={cx("text-xl font-semibold", text[tone])}>{value}</span>
		</>
	);
	if (!onClick) return <div className={cx(SURFACE, "flex flex-col gap-1 px-4 py-3")}>{body}</div>;
	return (
		<button type="button" onClick={onClick} aria-pressed={active} className={cx(SURFACE, "flex flex-col gap-1 px-4 py-3 text-left transition hover:ring-border-primary focus-visible:ring-2 focus-visible:ring-brand", active && "ring-2 ring-brand")}>
			{body}
		</button>
	);
}

export const when = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleString() : "");
