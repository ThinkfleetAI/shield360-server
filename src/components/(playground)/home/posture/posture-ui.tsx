"use client";

// SHIELD: home posture — the pieces the funnel, score tiles and health card
// share: a card frame, a count that opens its list, and unknown numbers.

import Link from "next/link";
import type { ReactNode } from "react";
import getMessage from "@/constants/messages";
// SHIELD: landing — the glance lives on the Security command center now: a link into another workspace's page shows as text.
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

export const POSTURE_CARD = "flex flex-col rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900";
export const LINK_FOCUS = "rounded-xs outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-sky-500";

export const formatCount = (value: number) =>
	value >= 1_000_000_000
		? `${(value / 1_000_000_000).toFixed(1)}B`
		: value >= 1_000_000
			? `${(value / 1_000_000).toFixed(1)}M`
			: value >= 10_000
				? `${(value / 1_000).toFixed(1)}k`
				: value.toLocaleString();

export function PostureCard({ id, title, icon, action, children }: { id: string; title: string; icon: ReactNode; action?: ReactNode; children: ReactNode }) {
	return (
		<article aria-labelledby={`home-posture-${id}`} data-testid={`home-posture-${id}`} className={POSTURE_CARD}>
			<header className="flex items-center gap-2 border-b border-stone-200 px-4 py-2.5 dark:border-stone-800">
				<span className="flex h-6 w-6 items-center justify-center rounded-md border border-stone-200 bg-stone-50 text-stone-600 dark:border-stone-700 dark:bg-stone-800 dark:text-stone-300" aria-hidden>
					{icon}
				</span>
				<h3 id={`home-posture-${id}`} className="flex-1 text-sm font-semibold text-stone-900 dark:text-stone-100">
					{title}
				</h3>
				{action}
			</header>
			<div className="flex flex-1 flex-col gap-3 p-4">{children}</div>
		</article>
	);
}

/** A number that opens the list behind it; unknown (null) shows a dash and says why. */
export function CountLink({ value, href, label, tone, className = "" }: { value: number | null; href: string; label: string; tone?: string; className?: string }) {
	const m = getMessage();
	if (value === null) {
		return (
			<span className={`tabular-nums text-stone-400 dark:text-stone-600 ${className}`} title={m.HOME_POSTURE_UNKNOWN}>
				—<span className="sr-only">{m.HOME_POSTURE_UNKNOWN}</span>
			</span>
		);
	}
	return <GatedCount value={value} href={href} label={label} className={`tabular-nums ${tone || "text-stone-900 dark:text-stone-100"} ${className}`} />;
}

function GatedCount({ value, href, label, className }: { value: number; href: string; label: string; className: string }) {
	const m = getMessage();
	const inWorkspace = useWorkspaceHref();
	const target = inWorkspace(href);
	return target ? (
		<Link href={target} aria-label={m.HOME_POSTURE_OPEN_LIST(label, value)} className={`${LINK_FOCUS} ${className}`}>
			{formatCount(value)}
		</Link>
	) : (
		<span className={className}>{formatCount(value)}</span>
	);
}

/** A link to a list, shown as text where the list is another workspace's page. */
export function PostureLink({ href, className, children }: { href: string; className: string; children: ReactNode }) {
	const inWorkspace = useWorkspaceHref();
	const target = inWorkspace(href);
	return target ? (
		<Link href={target} className={`${LINK_FOCUS} ${className}`}>
			{children}
		</Link>
	) : (
		<span className={className}>{children}</span>
	);
}

export function Notes({ unavailable, restricted }: { unavailable: string[]; restricted: string[] }) {
	const m = getMessage();
	if (!unavailable.length && !restricted.length) return null;
	return (
		<p className="text-[11px] leading-snug text-stone-500 dark:text-stone-400">
			{[unavailable.length ? m.HOME_POSTURE_PARTS_UNAVAILABLE(unavailable.map((p) => m.HOME_POSTURE_PART_LABEL[p] || p).join(", ")) : null, restricted.length ? m.HOME_POSTURE_PARTS_RESTRICTED(restricted.map((p) => m.HOME_POSTURE_PART_LABEL[p] || p).join(", ")) : null]
				.filter(Boolean)
				.join(" ")}
		</p>
	);
}

export function CardSkeleton({ label }: { label: string }) {
	return (
		<div className="animate-pulse space-y-3" aria-busy="true">
			<span className="sr-only">{label}</span>
			<div className="h-5 w-2/3 rounded-sm bg-stone-200 dark:bg-stone-800" />
			<div className="h-3 w-1/2 rounded-sm bg-stone-100 dark:bg-stone-800/70" />
			<div className="h-3 w-3/4 rounded-sm bg-stone-100 dark:bg-stone-800/70" />
		</div>
	);
}
