"use client";

// SHIELD: product modules — on Settings → Licence: the modules the licences
// grant together, and each module (add-on) licence with a way to remove an
// uploaded one. Presentation only: /api/license enforces who may change what.

import { Layers, Loader2, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import getMessage from "@/constants/messages";
import type { LicenseAddOnStatus, LicensedModules } from "@/lib/licensing/types";
import { cn } from "@/lib/utils";

const TONE: Record<LicenseAddOnStatus["state"], string> = {
	valid: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/40 dark:text-emerald-300",
	expiring: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200",
	grace: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/40 dark:text-amber-200",
	expired: "border-red-200 bg-red-50 text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300",
	invalid: "border-red-200 bg-red-50 text-red-700 dark:border-red-900/70 dark:bg-red-950/40 dark:text-red-300",
};

const formatDate = (iso?: string | null) => {
	if (!iso) return "—";
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString(undefined, { dateStyle: "medium" });
};

/** The modules in force, as badges: every module when the licence names none. */
export function LicensedModuleBadges({ modules }: { modules?: LicensedModules }) {
	const m = getMessage();
	if (!modules) return null;
	if (modules.allByDefault && modules.granted.length === 4) return <span>{m.LICENSE_MODULES_ALL}</span>;
	return (
		<span className="flex flex-wrap gap-1">
			{modules.entries.map((entry) => (
				<Badge key={entry.id} variant="secondary" className="text-[11px]" title={entry.expiresAt ? m.MODULES_UNTIL(formatDate(entry.expiresAt)) : undefined}>
					{m.MODULE_NAME(entry.id)}
					{entry.seats ? ` · ${m.MODULES_SEATS(entry.seats)}` : ""}
				</Badge>
			))}
		</span>
	);
}

export default function LicenseModules({
	addOns,
	canManage,
	busy,
	removing,
	onRemove,
}: {
	addOns: LicenseAddOnStatus[];
	canManage: boolean;
	busy: boolean;
	removing: string | null;
	onRemove: (licenseId: string) => void;
}) {
	const m = getMessage();
	return (
		<Card>
			<CardHeader className="pb-4">
				<CardTitle className="flex items-center gap-2 text-base">
					<Layers className="h-4 w-4" />
					{m.LICENSE_ADDONS_TITLE}
				</CardTitle>
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.LICENSE_ADDONS_HELP}</p>
			</CardHeader>
			<CardContent>
				{addOns.length === 0 ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.LICENSE_ADDONS_NONE}</p>
				) : (
					<ul className="divide-y divide-stone-200 dark:divide-stone-800">
						{addOns.map((addOn, index) => (
							<li key={addOn.licenseId || `invalid-${index}`} className="flex flex-wrap items-start justify-between gap-3 py-3">
								<div className="flex min-w-0 flex-col gap-1">
									<div className="flex flex-wrap items-center gap-2">
										<span className="font-mono text-xs text-stone-700 dark:text-stone-300">{addOn.licenseId || "—"}</span>
										<Badge variant="outline" className={cn("font-medium", TONE[addOn.state])}>
											{m.LICENSE_ADDON_STATE(addOn.state)}
										</Badge>
									</div>
									<span className="flex flex-wrap gap-1">
										{(addOn.license?.modules || []).map((entry) => (
											<Badge key={entry.id} variant="secondary" className="text-[11px]">
												{m.MODULE_NAME(entry.id)}
											</Badge>
										))}
									</span>
									<span className="text-xs text-stone-500 dark:text-stone-400">
										{m.LICENSE_FIELD_EXPIRES}: {formatDate(addOn.license?.expiresAt)} · {m.LICENSE_SOURCE_LABEL(addOn.source)}
									</span>
									{addOn.reason ? <span className="text-xs text-red-600 dark:text-red-400">{m.LICENSE_INVALID_REASON(addOn.reason)}</span> : null}
								</div>
								{canManage && addOn.source === "upload" && addOn.licenseId ? (
									<Button
										type="button"
										variant="outline"
										size="sm"
										disabled={busy}
										onClick={() => onRemove(addOn.licenseId as string)}
										className="text-red-700 dark:text-red-300"
									>
										{removing === addOn.licenseId ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Trash2 className="mr-2 h-4 w-4" />}
										{m.LICENSE_ADDON_REMOVE}
									</Button>
								) : null}
							</li>
						))}
					</ul>
				)}
			</CardContent>
		</Card>
	);
}
