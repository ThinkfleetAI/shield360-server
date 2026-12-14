"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Eye, Gauge, Users, X } from "lucide-react";
import getMessage from "@/constants/messages";
import { MODULE_UPGRADE_ROUTES } from "@/components/module-upgrade-panel";
import type { ModuleAccess } from "@/lib/modules/access";
import { isModuleExemptPage } from "@/lib/modules/routes";

// SHIELD: product modules — the two banners above a page:
//
//   read-only    a page shown without its module: Security's discovery
//                pages for an organisation without Security, or legal holds
//                without Compliance. Says what is locked and where to add it.
//   seats        owners and admins, when a module uses more seats than it
//                has. A warning only: nothing is refused. Dismissed for the
//                browser session.
//   usage        owners and admins, when monitored people or production
//                apps reach 90% or 100% of the licence or plan. The same.
//
// Presentation only; the routes enforce what they serve.

const SEAT_DISMISS_KEY = "shield360:module-seats-dismissed";

export function ModuleReadOnlyBanner({ access, pathname }: { access: ModuleAccess; pathname: string }) {
	const m = getMessage();
	const owner = access.readOnlyModuleFor(pathname);
	if (!owner) return null;
	const name = m.MODULE_NAME(owner);
	const exempt = isModuleExemptPage(pathname);
	const href = access.channel && !access.roleView ? MODULE_UPGRADE_ROUTES[access.channel] : null;
	return (
		<div
			data-testid="module-read-only-banner"
			data-module={owner}
			role="note"
			className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-sky-200 bg-sky-50 px-4 py-2 text-xs text-sky-900 dark:border-sky-900/60 dark:bg-sky-950/40 dark:text-sky-200"
		>
			<Eye className="h-3.5 w-3.5 shrink-0" aria-hidden />
			<span className="font-medium">{exempt ? m.MODULE_EXEMPT_TITLE(name) : m.MODULE_DISCOVERY_TITLE(name)}</span>
			<span>{exempt ? m.MODULE_EXEMPT_LEGAL_HOLDS_BODY(name) : m.MODULE_DISCOVERY_BODY(name)}</span>
			{href ? (
				<Link href={href} className="font-medium underline underline-offset-2">
					{m.MODULE_ADD_CTA(name)}
				</Link>
			) : null}
		</div>
	);
}

function readDismissed(): string {
	try {
		return window.sessionStorage.getItem(SEAT_DISMISS_KEY) || "";
	} catch {
		return "";
	}
}

export function ModuleSeatBanner({ access }: { access: ModuleAccess }) {
	const m = getMessage();
	const warnings = access.seatWarnings;
	// What was dismissed: the warnings as they stood, so a new overage shows again.
	const signature = warnings.map((w) => `${w.module}:${w.used}/${w.seats}`).join(",");
	const [dismissed, setDismissed] = useState<string | null>(null);
	useEffect(() => setDismissed(readDismissed()), []);
	if (!warnings.length || dismissed === null || dismissed === signature) return null;
	const href = access.channel ? MODULE_UPGRADE_ROUTES[access.channel] : null;
	const dismiss = () => {
		try {
			window.sessionStorage.setItem(SEAT_DISMISS_KEY, signature);
		} catch {
			// Private windows: dismissed for this page only.
		}
		setDismissed(signature);
	};
	return (
		<div
			data-testid="module-seat-banner"
			role="status"
			className="flex flex-wrap items-start gap-x-3 gap-y-1 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
		>
			<Users className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="font-medium">{m.MODULE_SEATS_OVER_TITLE}</span>
				{warnings.map((w) => (
					<span key={w.module}>{m.MODULE_SEATS_OVER(m.MODULE_NAME(w.module), w.used, w.seats)}</span>
				))}
				<span>{m.MODULE_SEATS_OVER_BODY}</span>
			</div>
			{href ? (
				<Link href={href} className="font-medium underline underline-offset-2">
					{m.MODULE_SEATS_OVER_CTA}
				</Link>
			) : null}
			<button type="button" onClick={dismiss} aria-label={m.MODULE_SEATS_OVER_DISMISS} className="rounded-sm p-0.5 hover:bg-amber-100 dark:hover:bg-amber-900/40">
				<X className="h-3.5 w-3.5" aria-hidden />
			</button>
		</div>
	);
}

const USAGE_DISMISS_KEY = "shield360:usage-threshold-dismissed";

function readUsageDismissed(): string {
	try {
		return window.sessionStorage.getItem(USAGE_DISMISS_KEY) || "";
	} catch {
		return "";
	}
}

/**
 * SHIELD: usage metering — owners and admins, when monitored people or
 * production applications reach 90% or 100% of the licence or plan. A warning
 * only: monitoring and ingest never stop. Dismissed for the browser session,
 * until a meter moves to a higher level.
 */
export function UsageThresholdBanner({ access }: { access: ModuleAccess }) {
	const m = getMessage();
	const warnings = access.usageWarnings;
	const signature = warnings.map((w) => `${w.meter}:${w.level}:${w.allowed}`).join(",");
	const [dismissed, setDismissed] = useState<string | null>(null);
	useEffect(() => setDismissed(readUsageDismissed()), []);
	if (!warnings.length || dismissed === null || dismissed === signature) return null;
	const href = access.channel === "self-hosted" ? "/settings/license" : "/settings/billing";
	const dismiss = () => {
		try {
			window.sessionStorage.setItem(USAGE_DISMISS_KEY, signature);
		} catch {
			// Private windows: dismissed for this page only.
		}
		setDismissed(signature);
	};
	return (
		<div
			data-testid="usage-threshold-banner"
			role="status"
			className="flex flex-wrap items-start gap-x-3 gap-y-1 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200"
		>
			<Gauge className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span className="font-medium">{m.USAGE_BANNER_TITLE}</span>
				{warnings.map((w) => (
					<span key={w.meter}>{m.USAGE_BANNER_LINE(w.meter, w.used, w.allowed, w.level)}</span>
				))}
				{/* SHIELD: app limits (SaaS) — a hosted plan's apps over the count are refused, not trued up. */}
				{warnings.some((w) => w.meter === "users" || access.channel !== "hosted") ? <span>{m.USAGE_BANNER_BODY}</span> : null}
				{access.channel === "hosted" && warnings.some((w) => w.meter === "apps") ? <span>{m.USAGE_BANNER_BODY_PLAN_APPS}</span> : null}
			</div>
			<Link href={href} className="font-medium underline underline-offset-2">
				{m.USAGE_BANNER_CTA}
			</Link>
			<button type="button" onClick={dismiss} aria-label={m.USAGE_BANNER_DISMISS} className="rounded-sm p-0.5 hover:bg-amber-100 dark:hover:bg-amber-900/40">
				<X className="h-3.5 w-3.5" aria-hidden />
			</button>
		</div>
	);
}
