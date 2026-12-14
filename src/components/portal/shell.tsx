"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { LogOut, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";

// SHIELD: customer portal — the portal's own frame: its brand, its nav and
// sign-out. Not the SaaS sidebar; nothing from the SaaS app is linked.

export type PortalShellUser = { email: string; name: string | null; role: "owner" | "member"; customerName: string };

export function PortalBrand() {
	const m = getMessage();
	return (
		<span className="flex items-center gap-2 text-sm font-semibold text-stone-900 dark:text-stone-100">
			<ShieldCheck className="h-5 w-5 text-orange-600" aria-hidden />
			{m.PORTAL_BRAND}
		</span>
	);
}

export function portalNavItems(role: "owner" | "member") {
	const m = getMessage();
	return [
		{ href: "/home", label: m.PORTAL_NAV_OVERVIEW },
		{ href: "/downloads", label: m.PORTAL_NAV_DOWNLOADS },
		{ href: "/deployments", label: m.PORTAL_NAV_DEPLOYMENTS },
		// SHIELD: usage reporting.
		{ href: "/usage", label: m.PORTAL_NAV_USAGE },
		{ href: "/support", label: m.PORTAL_NAV_SUPPORT },
		{ href: "/team", label: role === "owner" ? m.PORTAL_NAV_TEAM : m.PORTAL_NAV_TEAM_VIEW },
	];
}

export default function PortalShell({ user, children }: { user: PortalShellUser; children: ReactNode }) {
	const m = getMessage();
	const pathname = usePathname() || "";
	const [signingOut, setSigningOut] = useState(false);
	const current = (href: string) => pathname === href || pathname === `/portal${href === "/home" ? "" : href}` || pathname.startsWith(`${href}/`) || pathname.startsWith(`/portal${href}/`);

	const signOut = async () => {
		setSigningOut(true);
		await fetch("/api/portal/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => undefined);
		window.location.assign("/sign-in");
	};

	return (
		<div className="min-h-screen bg-stone-50 dark:bg-stone-950">
			<header className="border-b border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
				<div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3">
					<div className="flex items-center gap-4">
						<PortalBrand />
						<span className="hidden text-sm text-stone-500 sm:inline dark:text-stone-400">{user.customerName}</span>
					</div>
					<div className="flex items-center gap-3">
						<span className="hidden text-xs text-stone-500 md:inline dark:text-stone-400">{user.email}</span>
						<Button size="sm" variant="outline" onClick={signOut} disabled={signingOut}>
							<LogOut className="mr-1.5 h-3.5 w-3.5" aria-hidden />
							{m.PORTAL_SIGN_OUT}
						</Button>
					</div>
				</div>
				<nav aria-label={m.PORTAL_NAV_LABEL} className="mx-auto flex max-w-6xl gap-1 overflow-x-auto px-4">
					{portalNavItems(user.role).map((item) => (
						<Link
							key={item.href}
							href={item.href}
							aria-current={current(item.href) ? "page" : undefined}
							className={`whitespace-nowrap border-b-2 px-3 py-2 text-sm ${
								current(item.href)
									? "border-orange-600 font-medium text-stone-900 dark:text-stone-100"
									: "border-transparent text-stone-600 hover:text-stone-900 dark:text-stone-400 dark:hover:text-stone-100"
							}`}
						>
							{item.label}
						</Link>
					))}
				</nav>
			</header>
			<main className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-6">{children}</main>
		</div>
	);
}

/** The frame for signed-out pages: brand and a card. */
export function PortalAuthFrame({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
	return (
		<div className="flex min-h-screen items-center justify-center bg-stone-50 px-4 py-10 dark:bg-stone-950">
			<div className="w-full max-w-md rounded-lg border border-stone-200 bg-white p-6 shadow-xs dark:border-stone-800 dark:bg-stone-900">
				<div className="mb-6">
					<PortalBrand />
					<h1 className="mt-4 text-xl font-semibold text-stone-900 dark:text-stone-100">{title}</h1>
					{description ? <p className="mt-1 text-sm text-stone-600 dark:text-stone-400">{description}</p> : null}
				</div>
				{children}
			</div>
		</div>
	);
}
