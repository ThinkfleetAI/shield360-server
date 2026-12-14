"use client";

// SHIELD: four-pillar billing — Settings → Billing's usage per area
// (Engineering, Security, Finance, Compliance & Risk): included against used,
// and the overage the month is heading for in dollars, labeled estimated until
// Base316 invoices it. Self-hosted shows "All features included" and no
// meters. Presentation only: the server meters and enforces.

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { PLANS_ANCHOR } from "@/components/base316/app-limits-panel";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { COUNT_METERS, type MeterView, type PillarUsageView } from "@/lib/billing/pillars";
import { getRequestHeaders } from "@/utils/api";

type Load = { status: "loading" } | { status: "error" } | { status: "ready"; view: PillarUsageView };


const usd = (value: number) => value.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });

function amount(meter: MeterView, value: number): string {
	if (meter.id === "logGb") return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
	return Math.round(value).toLocaleString("en-US");
}

const TONE: Record<MeterView["state"], string> = {
	ok: "bg-primary",
	warning: "bg-amber-500 dark:bg-amber-400",
	reached: "bg-red-500 dark:bg-red-400",
	over: "bg-amber-500 dark:bg-amber-400",
};

/** SHIELD: security-first pricing — every meter's label (the legacy five and the covered types added 2026-11-20). */
const meterLabel = (m: ReturnType<typeof getMessage>, id: MeterView["id"]) => ({ ...m.PILLAR_METER_LABELS, ...m.SECURITY_METER_LABELS })[id];

function Meter({ meter, annual, community, unbilled }: { meter: MeterView; annual: boolean; community?: boolean; unbilled?: boolean }) {
	const m = getMessage();
	const width = meter.percent === null ? 0 : Math.min(100, meter.percent);
	// Annual: spans, logs and metric samples are the year to date against the year's allowance.
	const yearly = annual && meter.monthToDate !== undefined;
	return (
		<li className="flex flex-col gap-1" data-testid={`pillar-meter-${meter.id}`} data-state={meter.state}>
			<div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
				<span className="font-medium">{meterLabel(m, meter.id)}</span>
				<span className="text-xs text-stone-600 dark:text-stone-300">
					{meter.included === null
						? community
							? m.SECURITY_USAGE_EDGE_COMMUNITY(meter.used)
							: `${amount(meter, meter.used)} · ${m.PILLAR_USAGE_UNLIMITED}`
						: yearly
							? m.PILLAR_USAGE_YEAR_INCLUDED(amount(meter, meter.used), amount(meter, meter.included))
							: m.PILLAR_USAGE_INCLUDED(amount(meter, meter.used), amount(meter, meter.included))}
				</span>
			</div>
			{meter.included !== null ? (
				<div className="h-1.5 w-full overflow-hidden rounded bg-stone-200 dark:bg-stone-800" aria-hidden="true">
					<div className={`h-full ${TONE[meter.state]}`} style={{ width: `${width}%` }} />
				</div>
			) : null}
			<div className="flex flex-wrap justify-between gap-2 text-xs text-stone-500 dark:text-stone-400">
				<span>
					{meter.projected !== null && !COUNT_METERS.includes(meter.id)
						? (yearly ? m.PILLAR_USAGE_PROJECTED_YEAR : m.PILLAR_USAGE_PROJECTED)(amount(meter, meter.projected))
						: ""}
					{yearly ? <span data-testid={`pillar-meter-${meter.id}-month`}> · {m.PILLAR_USAGE_MONTH_TO_DATE(amount(meter, meter.monthToDate ?? 0))}</span> : null}
				</span>
				{meter.overageUsd > 0 ? <span className="text-amber-700 dark:text-amber-300">{m.PILLAR_USAGE_OVERAGE(usd(meter.overageUsd))}</span> : null}
				{unbilled && meter.included !== null && meter.used > meter.included ? <span data-testid={`pillar-meter-${meter.id}-unbilled`}>{m.SECURITY_USAGE_NOT_BILLED}</span> : null}
			</div>
		</li>
	);
}

export default function PillarUsage() {
	const m = getMessage();
	const [load, setLoad] = useState<Load>({ status: "loading" });

	const fetchView = useCallback(() => {
		let cancelled = false;
		setLoad({ status: "loading" });
		fetch("/api/billing/pillar-usage", { headers: getRequestHeaders({}) })
			.then(async (response) => {
				if (!response.ok) throw new Error(String(response.status));
				const body = (await response.json()) as { data?: PillarUsageView };
				if (!body.data) throw new Error("empty");
				if (!cancelled) setLoad({ status: "ready", view: body.data });
			})
			.catch(() => {
				if (!cancelled) setLoad({ status: "error" });
			});
		return () => {
			cancelled = true;
		};
	}, []);

	useEffect(() => fetchView(), [fetchView]);

	if (load.status === "loading") {
		return (
			<p className="text-xs text-stone-500 dark:text-stone-400" data-testid="pillar-usage-loading">
				{m.PILLAR_USAGE_LOADING}
			</p>
		);
	}
	if (load.status === "error") {
		return (
			<div className="flex items-center gap-2 text-xs text-red-600 dark:text-red-400" role="alert" data-testid="pillar-usage-error">
				<span>{m.PILLAR_USAGE_LOAD_FAILED}</span>
				<Button variant="outline" size="sm" className="h-6" onClick={fetchView}>
					{m.PILLAR_USAGE_RETRY}
				</Button>
			</div>
		);
	}
	const view = load.view;
	if (view.mode === "self_hosted") {
		return (
			<section className="flex items-start gap-3 rounded-md border border-emerald-200 p-4 dark:border-emerald-900/70" data-testid="pillar-usage-self-hosted">
				<CheckCircle2 className="mt-0.5 h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
				<div className="flex flex-col gap-1">
					<h2 className="text-base font-semibold">{m.PILLAR_USAGE_SELF_HOSTED_TITLE}</h2>
					<p className="text-sm text-stone-600 dark:text-stone-300">{m.PILLAR_USAGE_SELF_HOSTED_BODY}</p>
				</div>
			</section>
		);
	}
	const toPlans = () => document.getElementById(PLANS_ANCHOR)?.scrollIntoView({ behavior: "smooth", block: "start" });
	return (
		<section className="flex flex-col gap-4 rounded-md border border-stone-200 p-4 dark:border-stone-800" data-testid="pillar-usage">
			<div className="flex flex-col gap-1">
				<h2 className="text-base font-semibold">{m.PILLAR_USAGE_TITLE}</h2>
				<p className="text-sm text-stone-600 dark:text-stone-300">{m.PILLAR_USAGE_DESCRIPTION}</p>
			</div>
			{view.interval === "annual" && view.periodStart && view.periodEnd ? (
				<p className="rounded-md border border-stone-200 p-3 text-sm text-stone-700 dark:border-stone-800 dark:text-stone-200" data-testid="pillar-usage-annual">
					{m.PILLAR_USAGE_ANNUAL_NOTE(view.periodStart, view.periodEnd)}
				</p>
			) : null}
			{view.banners.map((banner) => (
				<div
					key={banner}
					role="alert"
					className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
					data-testid={`pillar-banner-${banner}`}
				>
					<AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
					<span>
						{view.catalog === "security" && (banner === "covered_over" || banner === "free_cap_warning" || banner === "free_cap_reached")
							? m.SECURITY_PILLAR_BANNERS[banner]
							: banner === "covered_over"
								? m.SECURITY_PILLAR_BANNERS.covered_over
								: m.PILLAR_BANNERS[banner]}
					</span>
				</div>
			))}
			{view.ceilings.length ? (
				<div className="flex flex-col gap-1 rounded-md border border-stone-200 p-3 text-sm dark:border-stone-800" data-testid="pillar-ceilings">
					<h3 className="font-semibold">{m.PILLAR_CEILING_TITLE}</h3>
					<p className="text-xs text-stone-600 dark:text-stone-300">{m.PILLAR_CEILING_EXPLAIN}</p>
					<ul className="flex flex-col gap-1">
						{view.ceilings.map((c) => (
							<li key={c.signal} data-testid={`pillar-ceiling-${c.signal}`} data-reached={c.reached} className={c.reached ? "text-red-700 dark:text-red-300" : ""}>
								{m.PILLAR_CEILING_ROW(m.INGEST_SIGNAL_LABELS[c.signal], c.used.toLocaleString("en-US"), c.ceiling.toLocaleString("en-US"), c.percent, c.periodEnd)}
								{c.reached ? ` · ${m.PILLAR_CEILING_REACHED}` : ""}
							</li>
						))}
					</ul>
				</div>
			) : null}
			<div className="grid gap-4 sm:grid-cols-2">
				{view.pillars.map((pillar) => (
					<article key={pillar.id} className="flex flex-col gap-3 rounded-md border border-stone-200 p-3 dark:border-stone-800" data-testid={`pillar-${pillar.id}`} data-held={pillar.held}>
						<header className="flex items-center justify-between gap-2">
							<h3 className="text-sm font-semibold">{view.catalog === "security" ? m.SECURITY_PILLAR_NAMES[pillar.id] : m.PILLAR_NAMES[pillar.id]}</h3>
							<span className="text-xs text-stone-500 dark:text-stone-400">{pillar.held ? m.PILLAR_USAGE_HELD : m.PILLAR_USAGE_NOT_HELD}</span>
						</header>
						{pillar.meters.length ? (
							<ul className="flex flex-col gap-3">
								{pillar.meters.map((meter) => (
									<Meter
										key={meter.id}
										meter={meter}
										annual={view.interval === "annual"}
										community={view.catalog === "security" && view.free && meter.id === "edgeInstances"}
										unbilled={view.catalog === "security" && !view.free && pillar.id === "engineering" && !pillar.held}
									/>
								))}
							</ul>
						) : (
							<p className="text-xs text-stone-500 dark:text-stone-400">{m.PILLAR_USAGE_FLAT}</p>
						)}
						{pillar.id === "security" && view.protectedApps.length ? (
							<p className="text-xs text-stone-500 dark:text-stone-400" data-testid="pillar-protected-apps">
								{m.PILLAR_USAGE_PROTECTED_APPS(view.protectedApps.slice(0, 10).join(", "))}
							</p>
						) : null}
					</article>
				))}
			</div>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<p className="text-sm font-medium" data-testid="pillar-usage-total">
					{view.totalOverageUsd > 0
						? (view.interval === "annual" ? m.PILLAR_USAGE_TOTAL_YEAR : m.PILLAR_USAGE_TOTAL)(usd(view.totalOverageUsd))
						: m.PILLAR_USAGE_NO_OVERAGE}
				</p>
				<Button size="sm" variant="outline" className="h-7" onClick={toPlans} data-testid="pillar-usage-plans">
					{m.PILLAR_USAGE_SEE_PLANS}
				</Button>
			</div>
			<p className="text-xs text-stone-500 dark:text-stone-400" data-testid="pillar-usage-estimated">
				{m.PILLAR_USAGE_ESTIMATED}
			</p>
		</section>
	);
}
