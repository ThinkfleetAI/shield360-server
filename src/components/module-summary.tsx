"use client";

// SHIELD: product modules — on Settings → Billing: which modules the
// organisation holds and where each comes from. Hidden where modules are not
// sold. Presentation only.

import { CheckCircle2, Circle } from "lucide-react";
import getMessage from "@/constants/messages";
import { useModuleAccess } from "@/features/module-access";
import { MODULE_IDS } from "@/lib/modules/catalog";

const formatDate = (iso: string) => {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString(undefined, { dateStyle: "medium" });
};

export default function ModuleSummary() {
	const m = getMessage();
	const access = useModuleAccess();
	if (!access.enforced) return null;
	return (
		<section aria-labelledby="module-summary-title" className="flex flex-col gap-3" data-testid="module-summary">
			<div>
				<h2 id="module-summary-title" className="text-sm font-semibold text-stone-900 dark:text-stone-100">
					{m.MODULES_TITLE}
				</h2>
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.MODULES_DESCRIPTION}</p>
			</div>
			<ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
				{MODULE_IDS.map((module) => {
					const held = access.holds(module);
					const grants = access.grants.filter((grant) => grant.module === module);
					return (
						<li key={module} data-module={module} data-held={held} className="flex items-start gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800">
							{held ? (
								<CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
							) : (
								<Circle className="mt-0.5 h-4 w-4 shrink-0 text-stone-400" aria-hidden />
							)}
							<div className="min-w-0">
								<p className="text-sm font-medium text-stone-900 dark:text-stone-100">
									{m.MODULE_NAME(module)} · <span className="font-normal text-stone-500 dark:text-stone-400">{held ? m.MODULES_INCLUDED : m.MODULES_NOT_INCLUDED}</span>
								</p>
								{grants.map((grant) => (
									<p key={grant.source} className="text-xs text-stone-500 dark:text-stone-400">
										{m.MODULES_SOURCE(grant.source)}
										{grant.seats ? ` · ${m.MODULES_SEATS(grant.seats)}` : ""}
										{grant.endsAt ? ` · ${m.MODULES_UNTIL(formatDate(grant.endsAt))}` : ""}
									</p>
								))}
							</div>
						</li>
					);
				})}
			</ul>
		</section>
	);
}
