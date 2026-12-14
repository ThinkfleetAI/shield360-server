"use client";

/**
 * SHIELD: Application security — one app's Protection tab. Read-only: the
 * effective WAF and runtime protection modes, whether Edge and the app are
 * actually reporting, and what runtime protection saw. Every WAF and runtime
 * protection setting lives on /waf-rasp, so nothing here changes one; the
 * single link goes there for this app. Actions on one event stay on the event.
 *
 * A mode is only ever shown beside its report: an app or Edge that has gone
 * quiet says so, and never reads as protected.
 */

import Link from "next/link";
import { RaspActivity } from "@/components/(playground)/agents/runtime-protection";
import { when } from "@/components/(playground)/command/command-parts";
import { Panel } from "@/components/(playground)/compliance/parts";
import Filter from "@/components/(playground)/filter";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { wafRaspHref, type AppSecurityPart, type AppWafRoute, type ApplicationSecurityApp } from "@/lib/application-security/shared";
import { Missing, MUTED, RuntimeMark, WafMark } from "./parts";

const TH = "px-3 py-2 font-medium";
const WARNING = "rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200";

/** The console said one thing and Edge last reported another. */
const drifted = (r: AppWafRoute) => Boolean(r.configured && r.configured !== "off" && r.reported && r.configured !== r.reported);

function reportingText(r: AppWafRoute): string {
	const m = getMessage();
	if (!r.reporting) return m.APPSEC_WAF_REPORTING_NONE;
	return r.lastSeen ? m.APPSEC_WAF_REPORTING_SEEN(when(r.lastSeen)) : m.APPSEC_WAF_REPORTING_INSTANCE;
}

function WafRoutes({ routes, shared }: { routes: AppWafRoute[]; shared: string[] }) {
	const m = getMessage();
	return (
		<div className="overflow-x-auto">
			<table className="w-full text-left text-sm">
				<thead className={MUTED}>
					<tr className="border-b border-stone-200 dark:border-stone-800">
						<th className={TH}>{m.APPSEC_WAF_COL_ROUTE}</th>
						<th className={TH}>{m.APPSEC_WAF_COL_MODE}</th>
						<th className={TH}>{m.APPSEC_WAF_COL_REPORTING}</th>
						<th className={TH}>{m.APPSEC_WAF_COL_MODE_REPORTED}</th>
						<th className={TH}>{m.APPSEC_WAF_COL_SET}</th>
					</tr>
				</thead>
				<tbody className="text-stone-800 dark:text-stone-200">
					{routes.map((r) => (
						<tr key={r.route} data-testid="application-security-route" className="border-b border-stone-100 align-top last:border-0 dark:border-stone-800/60">
							<td className="px-3 py-2 font-mono text-xs">
								{r.route}
								{/* SHIELD: app identity — a route in front of this app and others. */}
								{shared.includes(r.route) ? <div className="font-sans text-stone-500 dark:text-stone-400">{m.APPSEC_WAF_SHARED_ROUTE}</div> : null}
							</td>
							<td className="px-3 py-2">
								<WafMark status={r.reporting ? r.mode ?? "unknown" : "not_reporting"} />
							</td>
							<td className="px-3 py-2 text-xs">{reportingText(r)}</td>
							<td className="px-3 py-2 text-xs">
								{r.reported ? m.APPSEC_WAF_LABELS[r.reported] : m.APPSEC_WAF_NOT_REPORTED}
								{drifted(r) ? <div className="text-amber-700 dark:text-amber-300">{m.APPSEC_WAF_DRIFT}</div> : null}
							</td>
							<td className="px-3 py-2 text-xs">{r.configured ? m.APPSEC_WAF_LABELS[r.configured] : m.APPSEC_WAF_NOT_SET}</td>
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}

export default function AppProtection({ app, restricted }: { app: ApplicationSecurityApp; restricted: AppSecurityPart[] }) {
	const m = getMessage();
	return (
		<div className="flex flex-col gap-4">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<p className={MUTED}>{m.APPSEC_MANAGE_HINT}</p>
				<Button size="sm" variant="outline" asChild>
					<Link href={wafRaspHref(app.app)}>{m.APPSEC_MANAGE}</Link>
				</Button>
			</div>

			<Panel title={m.APPSEC_WAF_PANEL}>
				{!app.waf ? (
					<Missing restricted={restricted.includes("waf")} />
				) : app.waf.routes.length ? (
					<div className="flex flex-col gap-3">
						{app.waf.status === "not_reporting" ? <p role="status" className={WARNING}>{m.APPSEC_WAF_SILENT}</p> : null}
						<WafRoutes routes={app.waf.routes} shared={app.aliases?.sharedRoutes ?? []} />
					</div>
				) : (
					<p className={MUTED}>{m.APPSEC_WAF_NONE}</p>
				)}
			</Panel>

			<Panel title={m.APPSEC_RUNTIME_PANEL}>
				{!app.runtime ? (
					<Missing restricted={restricted.includes("runtime")} />
				) : (
					<div className="flex flex-col gap-3">
						{app.runtime.status === "not_reporting" ? <p role="status" className={WARNING}>{m.APPSEC_RUNTIME_SILENT}</p> : null}
						<dl className="divide-y divide-stone-100 dark:divide-stone-800/60">
							<div className="flex items-baseline justify-between gap-3 py-1.5 text-sm">
								<dt className="text-stone-500 dark:text-stone-400">{m.APPSEC_WAF_COL_MODE}</dt>
								<dd>
									<RuntimeMark status={app.runtime.status} />
								</dd>
							</div>
							<div className="flex items-baseline justify-between gap-3 py-1.5 text-sm">
								<dt className="text-stone-500 dark:text-stone-400">{m.APPSEC_FACT_RUNTIME_LAST}</dt>
								<dd className="text-stone-900 dark:text-stone-100">{app.runtime.lastSeen ? when(app.runtime.lastSeen) : m.APPSEC_RUNTIME_LAST_NONE}</dd>
							</div>
						</dl>
					</div>
				)}
			</Panel>

			<div className="flex justify-end">
				<Filter />
			</div>
			<RaspActivity serviceName={app.app} />
		</div>
	);
}
