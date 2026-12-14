"use client";

import Link from "next/link";
import CodeBlock from "@/components/common/code-block";
import { Empty, Failed, Forbidden, Loading } from "@/components/(playground)/alerts/parts";
import getMessage from "@/constants/messages";
import { setupTabLink } from "@/lib/platform/connect/setup-links";
import type { Confidence, WaCount, WaRange } from "@/lib/platform/web-analytics/shared";
import { analyticsScriptSnippet, CONSENT_SNIPPET, SECTION_SNIPPET } from "./snippets";

// SHIELD: web analytics — pieces the tabs share: tables, tiles, bar lists,
// formatters, the load states and the setup state.

export const TABLE = "overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900";
export const THEAD = "border-b border-stone-200 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400";
export const TH = "px-3 py-2 font-medium";
export const TD = "px-3 py-2 text-stone-700 dark:text-stone-300";
export const ROW = "cursor-pointer hover:bg-stone-50 focus:bg-stone-50 focus:outline-hidden dark:hover:bg-stone-800/60 dark:focus:bg-stone-800/60";
export const LINK = "inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline";
export const MUTED = "text-xs text-stone-500 dark:text-stone-400";
export const BUTTON_ON = "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900";
export const BUTTON_OFF = "border-stone-200 text-stone-600 dark:border-stone-800 dark:text-stone-300";

export const formatCount = (n: number) => n.toLocaleString("en-US");
export const formatPercent = (v: number | null) => (v === null ? "—" : `${(v * 100).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`);
export function formatDuration(ms: number | null): string {
	if (ms === null) return "—";
	if (ms < 1000) return `${Math.round(ms)} ms`;
	const s = Math.round(ms / 1000);
	if (s < 60) return `${s} s`;
	return `${Math.floor(s / 60)} min ${s % 60} s`;
}

export const onKey = (fn: () => void) => (e: React.KeyboardEvent) => {
	if (e.key === "Enter" || e.key === " ") {
		e.preventDefault();
		fn();
	}
};

/** What every figure is labelled with: what it measures, over which window, for which scope. */
export function useCaption(range: WaRange) {
	const m = getMessage();
	return { period: m.WA_RANGE_WINDOW[range], scope: m.WA_SCOPE };
}

export function StatTile({ label, value, caption, onOpen }: { label: string; value: string; caption: string; onOpen?: () => void }) {
	const body = (
		<>
			<span className="text-xs font-medium text-stone-500 dark:text-stone-400">{label}</span>
			<span className="text-lg font-semibold text-stone-900 dark:text-stone-100">{value}</span>
			<span className="text-[11px] text-stone-500 dark:text-stone-400">{caption}</span>
		</>
	);
	const cls = "flex min-w-0 flex-col gap-1 rounded-lg border border-stone-200 bg-white p-3 text-left dark:border-stone-800 dark:bg-stone-900";
	return onOpen ? (
		<button type="button" onClick={onOpen} className={`${cls} hover:bg-stone-50 dark:hover:bg-stone-800/60`}>
			{body}
		</button>
	) : (
		<div className={cls}>{body}</div>
	);
}

export const CONFIDENCE_TONE: Record<Confidence, string> = {
	certain: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
	high: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
	low: "bg-stone-100 text-stone-700 ring-stone-200 dark:bg-stone-800 dark:text-stone-300 dark:ring-stone-700",
};

export function ConfidenceBadge({ confidence }: { confidence: Confidence }) {
	const m = getMessage();
	return (
		<span title={m.WA_CONFIDENCE_HELP[confidence]} className={`inline-flex shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset ${CONFIDENCE_TONE[confidence]}`}>
			{m.WA_CONFIDENCE_LABELS[confidence]}
		</span>
	);
}

/** Horizontal bars, the widest the largest value; each row may open something. */
export function BarList({ rows, label, value, onOpen }: { rows: WaCount[]; label: (name: string) => string; value: (row: WaCount) => number; onOpen?: (row: WaCount) => void }) {
	const max = Math.max(1, ...rows.map(value));
	return (
		<ul className="flex flex-col gap-1.5">
			{rows.map((r) => {
				const v = value(r);
				const content = (
					<>
						<span className="relative z-10 min-w-0 flex-1 truncate">{label(r.name)}</span>
						<span className="relative z-10 shrink-0 tabular-nums">{formatCount(v)}</span>
						<span aria-hidden className="absolute inset-y-0 left-0 rounded bg-sky-100 dark:bg-sky-950/60" style={{ width: `${(v / max) * 100}%` }} />
					</>
				);
				const cls = "relative flex w-full items-center gap-2 overflow-hidden rounded px-2 py-1 text-left text-sm text-stone-800 dark:text-stone-200";
				return (
					<li key={r.name}>
						{onOpen ? (
							<button type="button" className={`${cls} hover:ring-1 hover:ring-stone-300 dark:hover:ring-stone-700`} onClick={() => onOpen(r)}>
								{content}
							</button>
						) : (
							<div className={cls}>{content}</div>
						)}
					</li>
				);
			})}
		</ul>
	);
}

/** The table beside a bar list, each row opening what its bar opens. */
export function CountTable({ rows, nameLabel, label, onOpen }: { rows: WaCount[]; nameLabel: string; label: (name: string) => string; onOpen?: (row: WaCount) => void }) {
	const m = getMessage();
	return (
		<table className="w-full text-left text-xs">
			<thead className={THEAD}>
				<tr>
					<th className={TH}>{nameLabel}</th>
					<th className={TH}>{m.WA_COL_SESSIONS}</th>
					<th className={TH}>{m.WA_COL_VIEWS}</th>
				</tr>
			</thead>
			<tbody>
				{rows.map((r) => (
					<tr key={r.name} {...(onOpen ? { tabIndex: 0, className: ROW, onClick: () => onOpen(r), onKeyDown: onKey(() => onOpen(r)) } : {})}>
						<td className={TD}>{label(r.name)}</td>
						<td className={TD}>{formatCount(r.sessions)}</td>
						<td className={TD}>{formatCount(r.views)}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

type LoadLike<T> = { state: "loading" } | { state: "forbidden"; message?: string } | { state: "error"; message: string } | { state: "ready"; data: T };

/** Loading, forbidden and failed-with-retry; null when the data is ready. */
export function LoadState<T>({ load, onRetry }: { load: LoadLike<T>; onRetry: () => void }) {
	if (load.state === "loading") return <Loading />;
	if (load.state === "forbidden") return <Forbidden message={load.message} />;
	if (load.state === "error") return <Failed message={load.message} onRetry={onRetry} />;
	return null;
}

/**
 * The setup state: the script snippet, the data-s360-section hint and the
 * consent modes. `disabled` when the environment has no live browser key
 * (nothing can arrive), otherwise keys exist and no page view came yet.
 */
export function SetupState({ disabled }: { disabled: boolean }) {
	const m = getMessage();
	const endpoint = typeof window !== "undefined" ? window.location.origin : "https://app.shield360.ai";
	return (
		<div className="flex flex-col gap-4">
			<Empty
				action={
					<div className="flex flex-wrap justify-center gap-3">
						<Link className={LINK} href="/settings/browser-keys">
							{disabled ? m.WA_SETUP_CREATE_KEY : m.BROWSER_KEYS_TITLE}
						</Link>
						<Link className={LINK} href={setupTabLink("browser")}>
							{m.BROWSER_EMPTY_SETUP}
						</Link>
					</div>
				}
			>
				{disabled ? m.WA_DISABLED : m.WA_EMPTY}
			</Empty>
			<section className="space-y-2">
				<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.WA_SETUP_SCRIPT}</h3>
				<CodeBlock className="text-xs" code={analyticsScriptSnippet(endpoint)} language="html" />
			</section>
			<section className="space-y-2">
				<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.WA_SETUP_SECTIONS}</h3>
				<p className={MUTED}>{m.WA_SETUP_SECTIONS_HELP}</p>
				<CodeBlock className="text-xs" code={SECTION_SNIPPET} language="html" />
			</section>
			<section className="space-y-2">
				<h3 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{m.WA_SETUP_CONSENT}</h3>
				<ul className="list-disc space-y-1 pl-5 text-sm text-stone-700 dark:text-stone-300">
					{(["required", "notice", "none"] as const).map((mode) => (
						<li key={mode}>
							<code className="mr-1 font-mono text-xs">{mode}</code>
							{m.WA_CONSENT_MODES[mode]}
						</li>
					))}
				</ul>
				<p className={MUTED}>{m.WA_SETUP_CONSENT_HELP}</p>
				<CodeBlock className="text-xs" code={CONSENT_SNIPPET} language="javascript" />
			</section>
		</div>
	);
}
