"use client";

import Link from "next/link";
import getMessage from "@/constants/messages";
import { usePortalData } from "@/components/portal/api";
import { PortalEmpty, PortalFailed, PortalLoading, PortalPanel } from "@/components/portal/states";
import type { PortalMe } from "@/lib/portal/types";

// SHIELD: customer portal — Overview: what the customer is entitled to and
// how much of it is in use.

const day = (iso: string) => iso.slice(0, 10);

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
	return (
		<div className="rounded-md border border-stone-200 p-4 dark:border-stone-800">
			<div className="text-xs uppercase tracking-wide text-stone-500 dark:text-stone-400">{label}</div>
			<div className="mt-1 text-lg font-semibold text-stone-900 dark:text-stone-100">{value}</div>
			{hint ? <div className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">{hint}</div> : null}
		</div>
	);
}

export default function PortalOverview() {
	const m = getMessage();
	const [load, reload] = usePortalData<PortalMe>("/api/portal/me");
	if (load.state === "loading") return <PortalLoading />;
	if (load.state === "error") return <PortalFailed message={load.message} onRetry={reload} />;
	const { customer, entitlement, deploymentsUsed } = load.data;

	return (
		<>
			<div>
				<h1 className="text-2xl font-semibold text-stone-900 dark:text-stone-100">{m.PORTAL_OVERVIEW_TITLE(customer.name)}</h1>
				<p className="mt-1 text-sm text-stone-600 dark:text-stone-400">{m.PORTAL_OVERVIEW_DESCRIPTION}</p>
			</div>
			<PortalPanel title={m.PORTAL_ENTITLEMENT_TITLE}>
				{!entitlement ? (
					<PortalEmpty>{m.PORTAL_ENTITLEMENT_NONE}</PortalEmpty>
				) : (
					<div className="flex flex-col gap-4">
						<div>
							<span
								className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ${
									entitlement.status === "active"
										? "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900"
										: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900"
								}`}
							>
								{m.PORTAL_ENTITLEMENT_STATUS(entitlement.status)}
							</span>
							{/* SHIELD: a trial says so, and when it ends. */}
							{entitlement.trial ? (
								<span className="ml-2 inline-flex rounded-full bg-sky-50 px-2 py-0.5 text-xs font-medium text-sky-800 ring-1 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900">
									{m.LICENSE_TRIAL_ENDS(day(entitlement.endsAt))}
								</span>
							) : null}
						</div>
						<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
							{/* noDrill: a term of the license itself; there is no finer record. */}
							<Stat label={m.PORTAL_STAT_SEATS} value={String(entitlement.seats)} />
							{/* noDrill: a term of the license itself; there is no finer record. */}
							<Stat label={m.PORTAL_STAT_TERM} value={`${day(entitlement.startsAt)} – ${day(entitlement.endsAt)}`} hint={m.PORTAL_DAYS_LEFT(entitlement.daysLeft)} />
							{/* noDrill: a term of the license itself; there is no finer record. */}
							<Stat label={m.PORTAL_STAT_DEPLOYMENTS} value={m.PORTAL_DEPLOYMENTS_USED(deploymentsUsed, entitlement.maxDeployments)} />
							{/* noDrill: a term of the license itself; there is no finer record. */}
							<Stat
								label={m.PORTAL_STAT_COLLECTORS}
								value={entitlement.maxCollectors ? String(entitlement.maxCollectors) : m.PORTAL_COLLECTORS_UNLIMITED}
								hint={entitlement.maxCollectors ? m.PORTAL_COLLECTORS_HINT : undefined}
							/>
							{/* noDrill: a term of the license itself; there is no finer record. */}
							<Stat label={m.PORTAL_STAT_REGISTRY} value={entitlement.registryAccess ? m.PORTAL_YES : m.PORTAL_NO} />
						</div>
						<div>
							<h3 className="text-sm font-medium text-stone-800 dark:text-stone-200">{m.PORTAL_STAT_MODULES}</h3>
							<ul className="mt-2 flex flex-wrap gap-2">
								{entitlement.modules.map((entry) => (
									<li key={entry.id} className="rounded-md bg-stone-100 px-2 py-1 text-xs text-stone-800 dark:bg-stone-800 dark:text-stone-200">
										{entry.seats ? `${m.MODULE_NAME(entry.id)} · ${m.MODULES_SEATS(entry.seats)}` : m.MODULE_NAME(entry.id)}
									</li>
								))}
							</ul>
						</div>
					</div>
				)}
			</PortalPanel>
			<div className="grid grid-cols-1 gap-4 md:grid-cols-3">
				{[
					{ href: "/downloads", title: m.PORTAL_NAV_DOWNLOADS, body: m.PORTAL_CARD_DOWNLOADS },
					{ href: "/deployments", title: m.PORTAL_NAV_DEPLOYMENTS, body: m.PORTAL_CARD_DEPLOYMENTS },
					{ href: "/support", title: m.PORTAL_NAV_SUPPORT, body: m.PORTAL_CARD_SUPPORT },
				].map((card) => (
					<Link key={card.href} href={card.href} className="rounded-lg border border-stone-200 bg-white p-4 hover:border-orange-400 dark:border-stone-800 dark:bg-stone-900">
						<div className="text-sm font-semibold text-stone-900 dark:text-stone-100">{card.title}</div>
						<p className="mt-1 text-sm text-stone-600 dark:text-stone-400">{card.body}</p>
					</Link>
				))}
			</div>
		</>
	);
}
