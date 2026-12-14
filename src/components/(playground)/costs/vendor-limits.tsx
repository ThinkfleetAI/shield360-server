"use client";

/**
 * SHIELD: Costs → Budgets → Limits set in vendors.
 *
 * The spend limits administrators set in each vendor's own console (a Claude
 * Enterprise member's monthly limit, a Cursor member's hard limit, GitHub,
 * LiteLLM, OpenRouter and cloud budgets), as their connectors last read them:
 * the limit, where it comes from, what the vendor counts against it, and every
 * change a sync noticed. Read-only: a limit is changed in the vendor, and the
 * next sync picks it up. Covers loading, failed, forbidden and empty states.
 */

import { useMemo, useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Empty, Failed, Loading, SELECT_CLASSES } from "@/components/(playground)/alerts/parts";
import { useBudgetsData } from "@/components/(playground)/costs/budgets";
import getMessage from "@/constants/messages";
import type { VendorLimitChangeView, VendorLimitView, VendorLimitsList } from "@/lib/platform/spend/limits/shared";
import { cn } from "@/lib/utils";

const PAGE = 100;

export function money(amount: number | null, currency: string): string {
	if (amount === null) return getMessage().VENDOR_LIMITS_UNLIMITED;
	return new Intl.NumberFormat("en-US", {
		style: "currency",
		currency: /^[A-Z]{3}$/.test(currency) ? currency : "USD",
		maximumFractionDigits: Math.abs(amount) >= 1000 ? 0 : 2,
	}).format(amount);
}

const day = (iso: string) => new Date(iso).toLocaleDateString();

/** Where a limit comes from, in words. */
export function originLabel(origin: string, detail: string | null): string {
	const m = getMessage();
	const base = m.VENDOR_LIMITS_ORIGINS[origin] ?? origin;
	return detail ? `${base} · ${detail}` : base;
}

const periodLabel = (period: string) => getMessage().VENDOR_LIMITS_PERIODS[period] ?? period;

function UsageBar({ percent }: { percent: number }) {
	const width = Math.min(100, Math.max(0, percent));
	const tone = percent >= 100 ? "bg-red-500" : percent >= 80 ? "bg-amber-500" : "bg-emerald-600";
	return (
		<div className="h-1.5 w-full overflow-hidden rounded-full bg-stone-100 dark:bg-stone-800" aria-hidden>
			<div className={`h-full rounded-full ${tone}`} style={{ width: `${width}%` }} />
		</div>
	);
}

function ChangeText({ kind, before, after, currency }: { kind: string; before: number | null; after: number | null; currency: string }) {
	const m = getMessage();
	if (kind === "added") return <>{m.VENDOR_LIMITS_CHANGE_ADDED(money(after, currency))}</>;
	if (kind === "removed") return <>{m.VENDOR_LIMITS_CHANGE_REMOVED(money(before, currency))}</>;
	const up = before !== null && (after === null || after > before);
	const down = after !== null && before !== null && after < before;
	return (
		<span className="inline-flex items-center gap-1">
			{up ? <ArrowUp className="h-3 w-3 text-emerald-600" aria-hidden /> : down ? <ArrowDown className="h-3 w-3 text-amber-600" aria-hidden /> : null}
			{before === after ? m.VENDOR_LIMITS_CHANGE_ORIGIN : m.VENDOR_LIMITS_CHANGE_AMOUNT(money(before, currency), money(after, currency))}
		</span>
	);
}

function LimitRow({ limit }: { limit: VendorLimitView }) {
	const m = getMessage();
	const who = limit.subjectName ? `${limit.subjectName} · ${limit.subject}` : limit.subject;
	return (
		<li className="space-y-1.5 p-3">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="min-w-0 space-y-0.5">
					<p className="truncate text-sm font-medium text-stone-900 dark:text-stone-100" title={who}>
						{who}
					</p>
					<p className="text-xs text-stone-500 dark:text-stone-400">
						{[limit.vendor, m.VENDOR_LIMITS_SCOPE_LABELS[limit.scopeType] ?? limit.scopeType, originLabel(limit.origin, limit.originDetail)].join(" · ")}
					</p>
				</div>
				<div className="shrink-0 text-right">
					<p className="text-sm font-semibold text-stone-900 dark:text-stone-100">{money(limit.amount, limit.currency)}</p>
					<p className="text-[11px] text-stone-500 dark:text-stone-400">{periodLabel(limit.period)}</p>
				</div>
			</div>
			{limit.percent !== null ? <UsageBar percent={limit.percent} /> : null}
			<div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs text-stone-600 dark:text-stone-300">
				<span>
					{limit.spent === null
						? m.VENDOR_LIMITS_SPENT_UNKNOWN
						: limit.percent === null
							? m.VENDOR_LIMITS_SPENT(money(limit.spent, limit.currency))
							: m.VENDOR_LIMITS_SPENT_OF(money(limit.spent, limit.currency), money(limit.amount, limit.currency), Math.round(limit.percent))}
				</span>
				{limit.lastChange ? (
					<span className="text-stone-500 dark:text-stone-400">
						<ChangeText kind={limit.lastChange.kind} before={limit.lastChange.amountBefore} after={limit.lastChange.amountAfter} currency={limit.currency} />{" "}
						{m.VENDOR_LIMITS_SEEN_ON(day(limit.lastChange.detectedAt))}
					</span>
				) : null}
			</div>
		</li>
	);
}

function ChangeRow({ change }: { change: VendorLimitChangeView }) {
	const m = getMessage();
	const who = change.subjectName ? `${change.subjectName} · ${change.subject}` : change.subject;
	return (
		<li className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-3 py-2 text-xs">
			<span className="min-w-0 truncate text-stone-800 dark:text-stone-200" title={who}>
				{who} <span className="text-stone-500 dark:text-stone-400">· {change.vendor}</span>
			</span>
			<span className="text-stone-700 dark:text-stone-300">
				<ChangeText kind={change.kind} before={change.amountBefore} after={change.amountAfter} currency={change.currency} />
				{change.originBefore && change.originAfter && change.originBefore !== change.originAfter ? (
					<span className="text-stone-500 dark:text-stone-400"> · {m.VENDOR_LIMITS_ORIGIN_MOVED(originLabel(change.originBefore, null), originLabel(change.originAfter, null))}</span>
				) : null}
			</span>
			<span className="w-full text-[11px] text-stone-500 dark:text-stone-400">
				{change.previousSyncAt ? m.VENDOR_LIMITS_CHANGED_BETWEEN(new Date(change.previousSyncAt).toLocaleString(), new Date(change.detectedAt).toLocaleString()) : m.VENDOR_LIMITS_SEEN_ON(new Date(change.detectedAt).toLocaleString())}
			</span>
		</li>
	);
}

export default function VendorLimitsPanel() {
	const m = getMessage();
	const [load, reload] = useBudgetsData<VendorLimitsList>("/api/budgets/vendor-limits");
	const [query, setQuery] = useState("");
	const [vendor, setVendor] = useState("");
	const [shown, setShown] = useState(PAGE);

	const data = load.state === "ready" ? load.data : null;
	const vendors = useMemo(() => Array.from(new Set((data?.limits ?? []).map((l) => l.vendor))).sort(), [data]);
	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		return (data?.limits ?? [])
			.filter((l) => !vendor || l.vendor === vendor)
			.filter((l) => !q || l.subject.toLowerCase().includes(q) || (l.subjectName ?? "").toLowerCase().includes(q))
			// Closest to their limit first: who may need more soonest.
			.sort((a, b) => (b.percent ?? -1) - (a.percent ?? -1) || a.subject.localeCompare(b.subject));
	}, [data, query, vendor]);

	const header = (
		<div className="max-w-2xl space-y-1">
			<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.VENDOR_LIMITS_TITLE}</h3>
			<p className="text-xs text-stone-600 dark:text-stone-400">{m.VENDOR_LIMITS_SUBTITLE}</p>
		</div>
	);

	if (load.state === "loading") return <section className="space-y-2">{header}<Loading /></section>;
	// Without budgets.read the Budgets screen already says so.
	if (load.state === "forbidden") return null;
	if (load.state === "error")
		return (
			<section className="space-y-2">
				{header}
				<Failed message={m.VENDOR_LIMITS_LOAD_FAILED} onRetry={reload} />
			</section>
		);

	const { limits, changes, changeDays } = load.data;
	return (
		<section className="space-y-3">
			{header}
			{!limits.length ? (
				<Empty
					action={
						<Link href="/connectors" className="text-xs text-stone-700 underline underline-offset-2 dark:text-stone-300">
							{m.VENDOR_LIMITS_CONNECT}
						</Link>
					}
				>
					{m.VENDOR_LIMITS_EMPTY}
				</Empty>
			) : (
				<>
					<div className="flex flex-wrap items-center gap-2">
						<Input
							className="h-8 w-full text-xs sm:w-64"
							placeholder={m.VENDOR_LIMITS_SEARCH}
							aria-label={m.VENDOR_LIMITS_SEARCH}
							value={query}
							onChange={(e) => {
								setQuery(e.target.value);
								setShown(PAGE);
							}}
						/>
						{vendors.length > 1 ? (
							<select
								className={cn(SELECT_CLASSES, "h-8 w-auto text-xs")}
								aria-label={m.VENDOR_LIMITS_VENDOR_FILTER}
								value={vendor}
								onChange={(e) => {
									setVendor(e.target.value);
									setShown(PAGE);
								}}
							>
								<option value="">{m.VENDOR_LIMITS_ALL_VENDORS}</option>
								{vendors.map((v) => (
									<option key={v} value={v}>
										{v}
									</option>
								))}
							</select>
						) : null}
						<span className="text-xs text-stone-500 dark:text-stone-400">{m.VENDOR_LIMITS_COUNT(filtered.length, limits.length)}</span>
					</div>
					{filtered.length ? (
						<ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
							{filtered.slice(0, shown).map((limit) => (
								<LimitRow key={limit.id} limit={limit} />
							))}
						</ul>
					) : (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.VENDOR_LIMITS_NO_MATCH}</p>
					)}
					{filtered.length > shown ? (
						<Button size="sm" variant="outline" onClick={() => setShown((n) => n + PAGE)}>
							{m.VENDOR_LIMITS_SHOW_MORE(Math.min(PAGE, filtered.length - shown))}
						</Button>
					) : null}
				</>
			)}
			<details className="rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900" open={changes.length > 0 && changes.length <= 10}>
				<summary className="cursor-pointer px-3 py-2 text-xs font-medium text-stone-700 dark:text-stone-300">{m.VENDOR_LIMITS_CHANGES_TITLE(changes.length, changeDays)}</summary>
				{changes.length ? (
					<ul className="divide-y divide-stone-200 border-t border-stone-200 dark:divide-stone-800 dark:border-stone-800">
						{changes.map((change) => (
							<ChangeRow key={change.id} change={change} />
						))}
					</ul>
				) : (
					<p className="border-t border-stone-200 px-3 py-2 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">{m.VENDOR_LIMITS_NO_CHANGES}</p>
				)}
				<p className="border-t border-stone-200 px-3 py-2 text-[11px] text-stone-500 dark:border-stone-800 dark:text-stone-400">{m.VENDOR_LIMITS_CHANGES_NOTE}</p>
			</details>
		</section>
	);
}
