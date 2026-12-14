"use client";

// SHIELD: app scope — pick one app (or all of them) by searching its name.
// The apps are the services that served requests in the last 24 hours (the
// Services list's own read), each with its environment and request count.
// Shared by the Telemetry hub (scope every list to the app) and an app's page
// (jump to another app).

import { useId, useState } from "react";
import { Check, ChevronsUpDown, Layers } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import getMessage from "@/constants/messages";
import type { ServiceRow, ServicesOverview } from "@/lib/apm/shared";
import { useApm } from "./use-apm";
import { fmtCount } from "./format";

export const APPS_URL = "/api/telemetry/services?range=24h";

/** One row per app name, the busiest environment first (an app can serve in several). */
export function appOptions(rows: ServiceRow[]): ServiceRow[] {
	const byName = new Map<string, ServiceRow>();
	for (const row of [...rows].sort((a, b) => b.requests - a.requests)) {
		if (!byName.has(row.service)) byName.set(row.service, row);
	}
	return [...byName.values()].sort((a, b) => a.service.localeCompare(b.service));
}

export default function AppPicker({
	value,
	onChange,
	allowAll = true,
	label,
}: {
	value: string | null;
	onChange: (app: ServiceRow | null) => void;
	/** Offer "All apps" (the hub); an app's page always has one. */
	allowAll?: boolean;
	label?: string;
}) {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	const listId = useId();
	const { data, error, loading } = useApm<ServicesOverview>(open || value ? APPS_URL : null);
	const apps = appOptions(data?.services || []);

	const pick = (app: ServiceRow | null) => {
		setOpen(false);
		onChange(app);
	};

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<button
					type="button"
					role="combobox"
					aria-expanded={open}
					aria-controls={listId}
					aria-label={label || m.APP_SCOPE_LABEL}
					className="inline-flex h-8 min-w-48 max-w-72 items-center gap-2 rounded-md border border-stone-200 bg-white px-2.5 text-xs font-medium text-stone-700 hover:bg-stone-50 dark:border-stone-700 dark:bg-stone-950 dark:text-stone-200 dark:hover:bg-stone-900"
				>
					<Layers className="h-3.5 w-3.5 shrink-0 text-stone-400" aria-hidden />
					<span className="truncate">{value || m.APP_SCOPE_ALL}</span>
					<ChevronsUpDown className="ml-auto h-3.5 w-3.5 shrink-0 text-stone-400" aria-hidden />
				</button>
			</PopoverTrigger>
			<PopoverContent id={listId} align="start" className="w-80 p-0">
				<Command>
					<CommandInput placeholder={m.APP_SCOPE_SEARCH} />
					<CommandList>
						<CommandEmpty>{loading ? m.CHART_LOADING : error || m.APP_SCOPE_EMPTY}</CommandEmpty>
						{allowAll ? (
							<CommandGroup>
								<CommandItem value="__all__ all apps" onSelect={() => pick(null)}>
									<Check className={`mr-2 h-3.5 w-3.5 ${value ? "opacity-0" : ""}`} aria-hidden />
									{m.APP_SCOPE_ALL}
								</CommandItem>
							</CommandGroup>
						) : null}
						{apps.length ? (
							<CommandGroup heading={m.APP_SCOPE_GROUP}>
								{apps.map((app) => (
									<CommandItem key={app.service} value={`${app.service} ${app.environment}`} onSelect={() => pick(app)}>
										<Check className={`mr-2 h-3.5 w-3.5 ${value === app.service ? "" : "opacity-0"}`} aria-hidden />
										<span className="truncate">{app.service}</span>
										<span className="ml-auto pl-2 text-[11px] text-stone-500 dark:text-stone-400">
											{app.environment} · {fmtCount(app.requests)}
										</span>
									</CommandItem>
								))}
							</CommandGroup>
						) : null}
					</CommandList>
				</Command>
			</PopoverContent>
		</Popover>
	);
}
