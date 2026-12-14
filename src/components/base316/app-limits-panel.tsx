"use client";

// SHIELD: app limits (SaaS) — on Settings → Billing: the production apps the
// plan allows this month, the apps counted, and the apps whose AI telemetry
// was refused at ingest, with the two ways to make room: app add-ons (on a
// paid tier) and an upgrade. Presentation only; ingest enforces the limit
// (lib/base316/app-limits.ts).

import { useCallback, useEffect, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { AppLimitsView } from "@/lib/billing/app-limits";
import { getRequestHeaders } from "@/utils/api";

type Load = { status: "loading" } | { status: "error" } | { status: "ready"; view: AppLimitsView | null };

/** The plan picker's sections on the same page (components/base316/plan-picker.tsx). */
export const ADD_ONS_ANCHOR = "billing-add-ons";
export const PLANS_ANCHOR = "billing-plans";

export default function AppLimitsPanel() {
	const m = getMessage();
	const [load, setLoad] = useState<Load>({ status: "loading" });

	const fetchView = useCallback(() => {
		let cancelled = false;
		setLoad({ status: "loading" });
		fetch("/api/billing/app-limits", { headers: getRequestHeaders({}) })
			.then(async (response) => {
				if (!response.ok) throw new Error(String(response.status));
				const body = (await response.json()) as { data?: AppLimitsView | null };
				if (!cancelled) setLoad({ status: "ready", view: body.data ?? null });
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
			<p className="text-xs text-stone-500 dark:text-stone-400" data-testid="app-limits-loading">
				{m.APP_LIMITS_LOADING}
			</p>
		);
	}
	if (load.status === "error") {
		return (
			<div className="flex items-center gap-2 text-xs text-red-600 dark:text-red-400" role="alert" data-testid="app-limits-error">
				<span>{m.APP_LIMITS_LOAD_FAILED}</span>
				<Button variant="outline" size="sm" className="h-6" onClick={fetchView}>
					{m.APP_LIMITS_RETRY}
				</Button>
			</div>
		);
	}
	const view = load.view;
	// Nothing to say: not the hosted SaaS, or a plan without an app limit and nothing ever refused.
	if (!view || (view.limit === null && !view.refused.length)) return null;

	const percent = view.limit && view.limit > 0 ? Math.min(100, (view.used / view.limit) * 100) : view.limit === 0 ? 100 : 0;
	const tone = percent >= 100 ? "bg-red-500 dark:bg-red-400" : percent >= 90 ? "bg-amber-500 dark:bg-amber-400" : "bg-primary";
	const scrollTo = (id: string) => () => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
	const actions = (
		<div className="flex flex-wrap gap-2">
			{view.addOnsAvailable ? (
				<Button size="sm" className="h-7" onClick={scrollTo(ADD_ONS_ANCHOR)} data-testid="app-limits-add-apps">
					{m.APP_LIMITS_ADD_APPS}
				</Button>
			) : null}
			<Button size="sm" variant={view.addOnsAvailable ? "outline" : "default"} className="h-7" onClick={scrollTo(PLANS_ANCHOR)} data-testid="app-limits-upgrade">
				{m.APP_LIMITS_UPGRADE}
			</Button>
		</div>
	);

	return (
		<section aria-labelledby="app-limits-title" className="flex flex-col gap-3" data-testid="app-limits">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div>
					<h2 id="app-limits-title" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
						{m.APP_LIMITS_TITLE}
					</h2>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.APP_LIMITS_DESCRIPTION(view.limit)}</p>
				</div>
				<p className="text-sm tabular-nums text-stone-700 dark:text-stone-300" data-testid="app-limits-used">
					{m.APP_LIMITS_USED(view.used, view.limit)}
				</p>
			</div>
			{view.limit !== null ? (
				<div
					className="h-1.5 w-full overflow-hidden rounded-full bg-stone-200 dark:bg-stone-800"
					role="progressbar"
					aria-label={m.APP_LIMITS_TITLE}
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={Math.round(percent)}
				>
					<div className={`h-full ${tone}`} style={{ width: `${percent}%` }} />
				</div>
			) : null}
			<div className="flex flex-col gap-1">
				<p className="text-xs font-medium text-stone-500 dark:text-stone-400">{m.APP_LIMITS_COUNTED}</p>
				{view.apps.length ? (
					<ul className="flex flex-wrap gap-1.5" data-testid="app-limits-counted">
						{view.apps.map((app) => (
							<li key={app.name} className="rounded-sm border border-stone-200 px-2 py-0.5 text-xs text-stone-700 dark:border-stone-800 dark:text-stone-300">
								{app.name}
							</li>
						))}
					</ul>
				) : (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.APP_LIMITS_COUNTED_NONE}</p>
				)}
			</div>
			{view.refused.length ? (
				<div
					className="flex flex-col gap-2 rounded-md border border-amber-200 bg-amber-50 p-3 dark:border-amber-900/60 dark:bg-amber-950/40"
					data-testid="app-limits-refused"
				>
					<div className="flex items-start gap-2 text-amber-900 dark:text-amber-200">
						<AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
						<div className="flex flex-col gap-0.5">
							<p className="text-sm font-medium">{m.APP_LIMITS_REFUSED}</p>
							<p className="text-xs">{m.APP_LIMITS_REFUSED_DESCRIPTION}</p>
						</div>
					</div>
					<ul className="flex flex-col gap-1">
						{view.refused.map((app) => (
							<li key={app.name} className="flex flex-wrap items-baseline justify-between gap-2 text-xs text-amber-900 dark:text-amber-200">
								<span className="font-medium">{app.name}</span>
								<span className="tabular-nums">{m.APP_LIMITS_REFUSED_ROW(app.refusedSpans, app.lastRefusedAt)}</span>
							</li>
						))}
					</ul>
					{actions}
				</div>
			) : view.limit !== null && view.used >= view.limit ? (
				actions
			) : null}
		</section>
	);
}
