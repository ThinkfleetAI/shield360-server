"use client";

import Link from "next/link";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import type { ModuleId } from "@/lib/modules/catalog";
import type { RoleView } from "@/lib/modules/role-views";
import type { ModuleAccessSnapshot } from "@/lib/modules/snapshot";

// SHIELD: product modules — shown in place of a page that belongs to a module
// the organisation does not hold. Presentation only: the page's API routes
// refuse with module_required on their own (lib/modules/enforcement.ts).

export const MODULE_UPGRADE_ROUTES = { hosted: "/settings/billing", "self-hosted": "/settings/license" } as const;

export default function ModuleUpgradePanel({
	module,
	channel,
	roleView = null,
	workspaceRefused = false,
}: {
	module: ModuleId;
	channel: ModuleAccessSnapshot["channel"];
	/** SHIELD: role views — their role decides this, so no upgrade is offered. */
	roleView?: RoleView | null;
	/** SHIELD: workspaces — the workspaces their role and groups give them leave this page out: no upgrade is offered. */
	workspaceRefused?: boolean;
}) {
	const m = getMessage();
	const name = m.MODULE_NAME(module);
	const href = channel ? MODULE_UPGRADE_ROUTES[channel] : null;
	return (
		<section
			data-testid="module-upgrade-panel"
			data-module={module}
			aria-labelledby="module-upgrade-title"
			className="m-4 flex max-w-2xl flex-col gap-3 rounded-lg border border-stone-200 bg-white p-6 dark:border-stone-800 dark:bg-stone-900"
		>
			<div className="flex items-center gap-2">
				<span className="flex h-7 w-7 items-center justify-center rounded-md border border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-300" aria-hidden>
					<Lock className="h-3.5 w-3.5" />
				</span>
				<h2 id="module-upgrade-title" className="text-base font-semibold text-stone-900 dark:text-stone-100">
					{workspaceRefused ? m.WORKSPACE_REFUSED_TITLE(name) : m.MODULE_UPGRADE_TITLE(name)}
				</h2>
			</div>
			{workspaceRefused ? null : <p className="text-sm text-stone-600 dark:text-stone-300">{m.MODULE_UPGRADE_BODY(name)}</p>}
			<p className="text-sm text-stone-500 dark:text-stone-400">{m.MODULE_DESCRIPTION(module)}</p>
			{workspaceRefused ? (
				<p data-testid="workspace-refused" className="text-sm text-stone-500 dark:text-stone-400">
					{m.WORKSPACE_REFUSED(name)}
				</p>
			) : roleView ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{roleView === "auditor" ? m.MODULE_UPGRADE_AUDITOR : m.MODULE_UPGRADE_FINANCE_ROLE}</p>
			) : (
				<>
					{channel === "self-hosted" ? <p className="text-sm text-stone-500 dark:text-stone-400">{m.MODULE_UPGRADE_SELF_HOSTED}</p> : null}
					{href ? (
						<div>
							<Button asChild size="sm">
								<Link href={href}>{channel === "self-hosted" ? m.MODULE_UPGRADE_CTA_LICENSE : m.MODULE_UPGRADE_CTA_BILLING}</Link>
							</Button>
						</div>
					) : null}
				</>
			)}
		</section>
	);
}
