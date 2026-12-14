"use client";

// SHIELD: hosted fair use — on Settings → Billing: this month's usage of what
// the plan includes (AI on Shield360's model, Rex messages, telemetry spans)
// against its allowances. Presentation only; the server enforces them.

import { useEffect, useState } from "react";
import getMessage from "@/constants/messages";
import type { FairUseMeter, FairUseView } from "@/lib/billing/fair-use";
import { getRequestHeaders } from "@/utils/api";

type Load = { status: "loading" } | { status: "error" } | { status: "ready"; view: FairUseView | null };

const count = (value: number) => Math.round(value).toLocaleString();

const formatDate = (iso: string) => {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString(undefined, { dateStyle: "medium" });
};

const formatDateTime = (iso: string) => {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};

function Meter({ label, hint, meter, note, testId }: { label: string; hint: string; meter: FairUseMeter; note?: string; testId: string }) {
	const m = getMessage();
	const percent = meter.allowed && meter.allowed > 0 ? Math.min(100, (meter.used / meter.allowed) * 100) : meter.allowed === 0 ? 100 : 0;
	const tone = percent >= 100 ? "bg-red-500 dark:bg-red-400" : percent >= 90 ? "bg-amber-500 dark:bg-amber-400" : "bg-primary";
	return (
		<li className="flex flex-col gap-1.5 rounded-md border border-stone-200 p-3 dark:border-stone-800" data-testid={testId}>
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<p className="text-sm font-medium text-stone-900 dark:text-stone-100">{label}</p>
				<p className="text-sm tabular-nums text-stone-700 dark:text-stone-300">
					{meter.allowed === null ? m.FAIR_USE_USED_UNLIMITED(count(meter.used)) : m.FAIR_USE_USED_OF(count(meter.used), count(meter.allowed))}
				</p>
			</div>
			{meter.allowed !== null ? (
				<div
					className="h-1.5 w-full overflow-hidden rounded-full bg-stone-200 dark:bg-stone-800"
					role="progressbar"
					aria-label={label}
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={Math.round(percent)}
				>
					<div className={`h-full ${tone}`} style={{ width: `${percent}%` }} />
				</div>
			) : null}
			<p className="text-xs text-stone-500 dark:text-stone-400">{hint}</p>
			{note ? <p className="text-xs text-stone-500 dark:text-stone-400">{note}</p> : null}
		</li>
	);
}

export default function FairUseUsage() {
	const m = getMessage();
	const [load, setLoad] = useState<Load>({ status: "loading" });

	useEffect(() => {
		let cancelled = false;
		fetch("/api/billing/fair-use", { headers: getRequestHeaders({}) })
			.then(async (response) => {
				if (!response.ok) throw new Error(String(response.status));
				const body = (await response.json()) as { data?: FairUseView | null };
				if (!cancelled) setLoad({ status: "ready", view: body.data ?? null });
			})
			.catch(() => {
				if (!cancelled) setLoad({ status: "error" });
			});
		return () => {
			cancelled = true;
		};
	}, []);

	if (load.status === "loading") {
		return (
			<p className="text-xs text-stone-500 dark:text-stone-400" data-testid="fair-use-loading">
				{m.FAIR_USE_LOADING}
			</p>
		);
	}
	if (load.status === "error") {
		return (
			<p className="text-xs text-red-600 dark:text-red-400" role="alert" data-testid="fair-use-error">
				{m.FAIR_USE_LOAD_FAILED}
			</p>
		);
	}
	const view = load.view;
	if (!view) return null;

	const telemetry = view.telemetrySpans;
	const ceilingPercent = telemetry.allowed && telemetry.ceiling !== null ? Math.round((telemetry.ceiling / telemetry.allowed) * 100) : 150;
	const telemetryNote = [
		m.FAIR_USE_STATE_LABELS[telemetry.state],
		telemetry.countedAt ? m.FAIR_USE_COUNTED_AT(formatDateTime(telemetry.countedAt)) : m.FAIR_USE_NOT_COUNTED,
	].join(" · ");

	return (
		<section aria-labelledby="fair-use-title" className="flex flex-col gap-3" data-testid="fair-use-usage">
			<div>
				<h2 id="fair-use-title" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
					{m.FAIR_USE_TITLE}
				</h2>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.FAIR_USE_DESCRIPTION(formatDate(view.resetsAt))}</p>
			</div>
			<ul className="grid grid-cols-1 gap-2 sm:grid-cols-3">
				<Meter testId="fair-use-ai" label={m.FAIR_USE_AI_LABEL} hint={m.FAIR_USE_AI_HINT} meter={view.platformAiTokens} />
				<Meter testId="fair-use-messages" label={m.FAIR_USE_MESSAGES_LABEL} hint={m.FAIR_USE_MESSAGES_HINT} meter={view.assistantMessages} />
				<Meter
					testId="fair-use-telemetry"
					label={m.FAIR_USE_TELEMETRY_LABEL}
					hint={m.FAIR_USE_TELEMETRY_HINT(ceilingPercent)}
					meter={telemetry}
					note={telemetryNote}
				/>
			</ul>
		</section>
	);
}
