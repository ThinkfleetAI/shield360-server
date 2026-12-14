"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { AlertTriangle, Loader2, Lock } from "lucide-react";
import { Button } from "@/components/base/buttons/button";
import getMessage from "@/constants/messages";
import type { EngStatus } from "@/lib/command/engineering/shared";
import { cx } from "@/utils/cx";

// SHIELD: Engineering command center — the pieces every section shares: the
// section frame (its question as the heading, a status bar down the left
// edge, its own page), status colors and the loading, empty, denied and
// error states. Untitled UI tokens throughout, so light and dark both hold.

export const STATUS_BAR: Record<EngStatus, string> = {
	critical: "bg-error-solid",
	warning: "bg-warning-solid",
	ok: "bg-success-solid",
	unknown: "bg-quaternary",
};

export const STATUS_TEXT: Record<EngStatus, string> = {
	critical: "text-error-primary",
	warning: "text-warning-primary",
	ok: "text-success-primary",
	unknown: "text-tertiary",
};

/** A thin vertical bar in the status color, at the start of a row. */
export function StatusBar({ status, className }: { status: EngStatus; className?: string }) {
	const m = getMessage();
	return <span role="img" aria-label={m.ENG_CC_STATUS_LABEL[status]} className={cx("inline-block h-5 w-1 shrink-0 rounded-full", STATUS_BAR[status], className)} />;
}

export const NUM = "tabular-nums text-text-primary";
export const MUTED = "text-xs text-tertiary";

export function SectionFrame({
	id,
	index,
	question,
	answer,
	status,
	action,
	children,
}: {
	id: string;
	index: number;
	question: string;
	answer: ReactNode;
	status: EngStatus;
	action?: { label: string; href: string } | null;
	children: ReactNode;
}) {
	return (
		<section id={id} aria-labelledby={`${id}-title`} className="relative scroll-mt-24 overflow-hidden rounded-xl border border-border-secondary bg-bg-primary shadow-xs">
			<span aria-hidden className={cx("absolute inset-y-0 left-0 w-1", STATUS_BAR[status])} />
			<header className="flex flex-wrap items-start justify-between gap-2 border-b border-border-secondary px-5 py-3">
				<div className="flex min-w-0 flex-col gap-0.5">
					<h2 id={`${id}-title`} className="flex items-baseline gap-2 text-sm font-semibold text-text-primary">
						<span className="text-xs font-medium text-quaternary tabular-nums">{index}</span>
						{question}
					</h2>
					<p className="text-xs text-tertiary">{answer}</p>
				</div>
				{action ? (
					<Button size="xs" color="link-gray" href={action.href}>
						{action.label}
					</Button>
				) : null}
			</header>
			<div className="px-5 py-4">{children}</div>
		</section>
	);
}

/** A labeled block inside a section. */
export function SubHead({ children, trailing }: { children: ReactNode; trailing?: ReactNode }) {
	return (
		<div className="mb-2 flex items-center justify-between gap-2">
			<h3 className="text-xs font-semibold tracking-wide text-tertiary uppercase">{children}</h3>
			{trailing}
		</div>
	);
}

export function Loading({ label }: { label?: string }) {
	const m = getMessage();
	return (
		<div role="status" className="flex items-center gap-2 py-6 text-sm text-tertiary">
			<Loader2 className="size-4 animate-spin" aria-hidden />
			{label ?? m.ENG_CC_LOADING}
		</div>
	);
}

export function Empty({ text, action }: { text: string; action?: { label: string; href: string } }) {
	return (
		<div className="flex flex-wrap items-center gap-3 rounded-lg border border-dashed border-border-secondary px-4 py-5 text-sm text-tertiary">
			<span>{text}</span>
			{action ? (
				<Button size="xs" color="secondary" href={action.href}>
					{action.label}
				</Button>
			) : null}
		</div>
	);
}

export function Denied({ text }: { text: string }) {
	return (
		<div className="flex items-center gap-2 rounded-lg bg-bg-secondary px-4 py-3 text-sm text-tertiary">
			<Lock className="size-4 shrink-0" aria-hidden />
			{text}
		</div>
	);
}

export function ErrorNote({ message, onRetry }: { message: string; onRetry?: () => void }) {
	const m = getMessage();
	return (
		<div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-border-error_subtle bg-error-primary px-4 py-3 text-sm text-error-primary">
			<AlertTriangle className="size-4 shrink-0" aria-hidden />
			<span className="min-w-0 flex-1">{message}</span>
			{onRetry ? (
				<Button size="xs" color="secondary" onClick={onRetry}>
					{m.ENG_CC_RETRY}
				</Button>
			) : null}
		</div>
	);
}

/** Parts of a section that did not answer this time. */
export function PartialNote({ names }: { names: string[] }) {
	const m = getMessage();
	if (!names.length) return null;
	return (
		<p role="status" className="mt-2 flex items-center gap-1.5 text-xs text-warning-primary">
			<AlertTriangle className="size-3.5" aria-hidden />
			{m.ENG_CC_PARTIAL(names.map((n) => m.ENG_CC_PART_LABELS[n] ?? n).join(", "))}
		</p>
	);
}

/** A compact key figure. */
/** SHIELD: drill-down (E9) — with `href`, the figure opens the list it sums. */
export function Figure({ label, value, tone, href }: { label: string; value: ReactNode; tone?: EngStatus; href?: string }) {
	const body = (
		<>
			<span className="text-xs text-tertiary">{label}</span>
			<span className={cx("text-lg font-semibold tabular-nums", tone ? STATUS_TEXT[tone] : "text-text-primary")}>{value}</span>
		</>
	);
	if (!href) return <div className="flex min-w-24 flex-col gap-0.5">{body}</div>;
	return (
		<Link href={href} className="flex min-w-24 flex-col gap-0.5 rounded-sm hover:underline">
			{body}
		</Link>
	);
}

/** A link to an Engineering page, styled quietly. */
export function PageLink({ href, children }: { href: string; children: ReactNode }) {
	return (
		<Link href={href} className="text-xs font-medium text-brand-secondary hover:underline">
			{children}
		</Link>
	);
}

/** A share (0..1) as a thin bar with its percent. */
export function ShareBar({ value, status }: { value: number | null; status: EngStatus }) {
	const pct = value === null ? null : Math.max(0, Math.min(100, Math.round(value * 100)));
	return (
		<div className="flex items-center gap-2">
			<div className="h-1.5 w-20 overflow-hidden rounded-full bg-quaternary" role="presentation">
				<div className={cx("h-full rounded-full", STATUS_BAR[status])} style={{ width: `${pct ?? 0}%` }} />
			</div>
			<span className="w-9 text-right text-xs tabular-nums text-text-secondary">{pct === null ? "—" : `${pct}%`}</span>
		</div>
	);
}

export const when = (iso: string | number | null): string => {
	if (iso === null || iso === "") return "—";
	const d = new Date(iso);
	return Number.isNaN(d.getTime()) ? "—" : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
};

export const clock = (iso: string | number): string => {
	const d = new Date(iso);
	return Number.isNaN(d.getTime()) ? "—" : d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
};
