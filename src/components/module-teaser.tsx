"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { Lock } from "lucide-react";
import getMessage from "@/constants/messages";
import { MODULE_UPGRADE_ROUTES } from "@/components/module-upgrade-panel";
import { useModuleAccess } from "@/features/module-access";
import type { ModuleId } from "@/lib/modules/catalog";

// SHIELD: product modules — a panel on a shared page that reads another
// module's data (a Security person page's spend, Executive's analyst
// briefing). When the organisation does not hold that module the panel is
// this teaser — "Add Finance to see spend" — instead of an error, and its
// request is never sent. Presentation only: the API route refuses with
// module_required on its own (lib/modules/enforcement.ts).
//
// Every such panel is listed in lib/modules/cross-module.ts, and a test holds
// each listed component to wrapping its request in CrossModulePanel.

export function ModuleTeaser({ module, what, className = "" }: { module: ModuleId; what: string; className?: string }) {
	const m = getMessage();
	const access = useModuleAccess();
	const name = m.MODULE_NAME(module);
	const href = access.channel && !access.roleView ? MODULE_UPGRADE_ROUTES[access.channel] : null;
	return (
		<div
			data-testid="module-teaser"
			data-module={module}
			className={`flex flex-col gap-1 rounded-md border border-dashed border-stone-300 bg-stone-50 p-4 text-sm dark:border-stone-700 dark:bg-stone-900/40 ${className}`}
		>
			<span className="flex items-center gap-2 font-medium text-stone-800 dark:text-stone-200">
				<Lock className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" aria-hidden />
				{m.MODULE_TEASER(name, m.MODULE_TEASER_WHAT(what))}
			</span>
			<span className="text-xs text-stone-500 dark:text-stone-400">{m.MODULE_TEASER_BODY(name)}</span>
			{href ? (
				<Link href={href} className="text-xs font-medium text-primary underline-offset-2 hover:underline">
					{m.MODULE_ADD_CTA(name)}
				</Link>
			) : null}
		</div>
	);
}

/**
 * Renders `children` (which fetch `api`) when the organisation holds the
 * module `api` belongs to, and the teaser otherwise. `children` never mount
 * without the module, so the request is never made.
 */
export function CrossModulePanel({
	api,
	method = "POST",
	what,
	children,
	fallback,
	className,
}: {
	api: string;
	method?: string;
	/** A MODULE_TEASER_WHAT key: what the panel would show. */
	what: string;
	children: ReactNode;
	/** Instead of the teaser, e.g. nothing where a teaser would be noise. */
	fallback?: ReactNode;
	className?: string;
}) {
	const locked = useModuleAccess().lockedModuleForApi(api, method);
	if (!locked) return <>{children}</>;
	return fallback !== undefined ? <>{fallback}</> : <ModuleTeaser module={locked} what={what} className={className} />;
}

/** The module a request needs and the organisation lacks, for a component that gates inline. */
export function useCrossModuleLock(api: string, method = "POST"): ModuleId | null {
	return useModuleAccess().lockedModuleForApi(api, method);
}
