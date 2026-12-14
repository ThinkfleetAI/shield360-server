"use client";

// Which timezone this person reads times in.
//
// "Automatic" follows the browser — right for most people, and wrong for
// anyone who travels, works on a machine set to UTC, or wants the office's
// day rather than their own. Saving sets it for every page and every chart.

import { useEffect, useMemo, useState } from "react";
import { Check, ChevronsUpDown, Globe2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import getMessage from "@/constants/messages";
import { allTimeZones, localTimeZone, zoneOffsetLabel } from "@/lib/timezone";
import { formatDateTime } from "@/utils/date";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

const AUTOMATIC = "";
const TOAST_ID = "timezone-settings";

export default function TimezoneSettings({
	current,
	onSaved,
}: {
	/** The saved zone, or null/empty for automatic. */
	current: string | null | undefined;
	onSaved: () => void;
}) {
	const m = getMessage();
	const [open, setOpen] = useState(false);
	const save = useFetchWrapper();
	// SHIELD: the browser's zone and the clock are read after mount: the server
	// renders in its own zone, and reading them during render made the page's
	// text differ between server and browser (a hydration error).
	const [browserZone, setBrowserZone] = useState("");
	const [now, setNow] = useState<Date | null>(null);
	useEffect(() => {
		setBrowserZone(localTimeZone());
		setNow(new Date());
	}, []);
	const zones = useMemo(() => allTimeZones(), []);
	const selected = current || AUTOMATIC;

	const label = (zone: string) =>
		zone === AUTOMATIC
			? browserZone
				? `${m.TIMEZONE_AUTOMATIC} (${browserZone}, ${zoneOffsetLabel(browserZone)})`
				: m.TIMEZONE_AUTOMATIC
			: `${zone.replace(/_/g, " ")} (${zoneOffsetLabel(zone)})`;

	const choose = (zone: string) => {
		setOpen(false);
		if (zone === selected) return;
		save.fireRequest({
			body: JSON.stringify({ timezone: zone || null }),
			requestType: "POST",
			url: "/api/user/profile",
			successCb: () => {
				toast.success(m.TIMEZONE_SAVED, { id: TOAST_ID });
				onSaved();
			},
			failureCb: (err?: string) => toast.error(err || m.TIMEZONE_SAVE_FAILED, { id: TOAST_ID }),
		});
	};

	return (
		<Card className="border-0 shadow-none">
			<CardHeader className="px-6 pb-2">
				<CardTitle className="flex items-center gap-2 text-base">
					<Globe2 className="h-4 w-4" />
					{m.TIMEZONE_TITLE}
				</CardTitle>
				<CardDescription>{m.TIMEZONE_DESCRIPTION}</CardDescription>
			</CardHeader>
			<CardContent className="flex flex-col gap-2 px-6">
				<Popover open={open} onOpenChange={setOpen}>
					<PopoverTrigger asChild>
						<Button
							variant="outline"
							role="combobox"
							aria-expanded={open}
							disabled={save.isLoading}
							className="w-full max-w-md justify-between font-normal"
						>
							<span className="truncate">{label(selected)}</span>
							<ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
						</Button>
					</PopoverTrigger>
					<PopoverContent className="w-(--radix-popover-trigger-width) max-w-md p-0" align="start">
						<Command>
							<CommandInput placeholder={m.TIMEZONE_SEARCH} />
							<CommandList>
								<CommandEmpty>{m.TIMEZONE_NONE}</CommandEmpty>
								<CommandGroup>
									{[AUTOMATIC, ...zones].map((zone) => (
										<CommandItem
											key={zone || "automatic"}
											// Searchable by the name with spaces too: "new york".
											value={`${zone || "automatic"} ${zone.replace(/_/g, " ")}`}
											onSelect={() => choose(zone)}
										>
											<Check className={`mr-2 h-4 w-4 ${zone === selected ? "opacity-100" : "opacity-0"}`} />
											{label(zone)}
										</CommandItem>
									))}
								</CommandGroup>
							</CommandList>
						</Command>
					</PopoverContent>
				</Popover>
				<p className="min-h-4 text-xs text-stone-500 dark:text-stone-400">
					{now ? `${m.TIMEZONE_NOW} ${formatDateTime(now, { dateStyle: "full", timeStyle: "short" })}` : null}
				</p>
			</CardContent>
		</Card>
	);
}
