"use client";

/**
 * When the week happens: one 7x24 grid per machine, in that machine's own
 * timezone. Colour is what the machine was doing in the hour — in use, locked,
 * away — and brightness how much of it was in use. The outline marks business
 * hours; it never filters, because out-of-hours work is usually the point.
 */

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { Clock } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import IntermediateState from "@/components/(playground)/intermediate-state";
import type { Subject } from "@/components/(playground)/collector/subject-filter";
import getMessage from "@/constants/messages";
import { computerHref, personHref } from "@/lib/visibility/subject-links";
import { getFilterParamsForDashboard } from "@/helpers/client/filter";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";

type WeekHour = {
	day: number;
	hour: number;
	activeSeconds: number;
	lockedSeconds: number;
	awaySeconds: number;
	requests: number;
	outputTokens: number;
	topApps: { app: string; seconds: number }[];
};

type WeekMachine = {
	collectorId: string;
	hostName: string;
	userName: string;
	timezone: string;
	activeSeconds: number;
	hours: WeekHour[];
};

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Grids drawn before the reader asks for more: each is 168 cells. */
const PAGE = 8;
const BUSINESS = { start: 9, end: 17, days: [1, 2, 3, 4, 5] };

function duration(seconds: number) {
	if (seconds < 60) return `${Math.round(seconds)}s`;
	const minutes = Math.round(seconds / 60);
	return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export { personHref } from "@/lib/visibility/subject-links";

function Cell({ bucket, peak, inHours }: { bucket: WeekHour; peak: number; inHours: boolean }) {
	const { activeSeconds, lockedSeconds, awaySeconds } = bucket;
	const known = activeSeconds + lockedSeconds + awaySeconds;
	// The dominant state decides the colour: fifty minutes locked and ten in
	// use is a locked hour, and blending the two would make every cell alike.
	let fill = "bg-stone-200/60 dark:bg-stone-800/40";
	let opacity: number | undefined;
	if (known > 0) {
		if (activeSeconds >= lockedSeconds && activeSeconds >= awaySeconds) {
			fill = "bg-sky-500";
			// Floored so a brief but real hour stays visible.
			opacity = Math.max(0.25, activeSeconds / peak);
		} else if (lockedSeconds >= awaySeconds) {
			fill = "bg-amber-500/70";
		} else {
			fill = "bg-stone-400/50 dark:bg-stone-600/60";
		}
	}
	const title = [
		`${WEEKDAYS[bucket.day]} ${String(bucket.hour).padStart(2, "0")}:00`,
		activeSeconds > 0 ? `${duration(activeSeconds)} in use` : null,
		lockedSeconds > 0 ? `${duration(lockedSeconds)} locked` : null,
		awaySeconds > 0 ? `${duration(awaySeconds)} away` : null,
		bucket.requests > 0 ? `${bucket.requests.toLocaleString()} AI requests` : null,
		bucket.topApps.length ? bucket.topApps.map((a) => a.app).join(", ") : null,
	]
		.filter(Boolean)
		.join(" · ");
	return (
		<div
			title={title}
			style={opacity !== undefined ? { opacity } : undefined}
			className={`h-[18px] w-[24px] shrink-0 rounded-xs ${fill} ${inHours ? "ring-1 ring-inset ring-sky-400/50" : ""}`}
		/>
	);
}

function MachineWeek({ machine, linkPeople }: { machine: WeekMachine; linkPeople: boolean }) {
	// Scaled per machine: comparing intensity between people is another chart,
	// and a shared scale would flatten everyone beside the heaviest user.
	const peak = Math.max(1, ...machine.hours.map((h) => h.activeSeconds));
	return (
		<div>
			<div className="mb-1.5 flex flex-wrap items-baseline gap-2">
				{linkPeople && machine.userName ? (
					<Link href={personHref(machine.userName)} className="text-sm font-medium hover:underline">
						{machine.userName}
					</Link>
				) : (
					machine.userName ? <span className="text-sm font-medium">{machine.userName}</span> : null
				)}
				{machine.hostName && (
					<Link href={computerHref(machine.hostName)} className="text-xs text-stone-500 hover:underline dark:text-stone-400">
						{machine.hostName}
					</Link>
				)}
				<span className="text-xs text-stone-500 dark:text-stone-400">{machine.timezone}</span>
			</div>
			<div className="overflow-x-auto">
				<div className="min-w-[700px]">
					<div className="mb-1 flex gap-[2px] pl-[38px]">
						{Array.from({ length: 24 }, (_, h) => (
							<div key={h} className="w-[24px] shrink-0 text-center text-[10px] tabular-nums text-stone-500">
								{h % 3 === 0 ? String(h).padStart(2, "0") : ""}
							</div>
						))}
					</div>
					{WEEKDAYS.map((label, day) => (
						<div key={day} className="mb-[2px] flex items-center gap-[2px]">
							<div className="w-[36px] shrink-0 pr-1 text-right text-[10px] text-stone-500">{label}</div>
							{Array.from({ length: 24 }, (_, hour) => (
								<Cell
									key={hour}
									bucket={machine.hours[day * 24 + hour]}
									peak={peak}
									inHours={hour >= BUSINESS.start && hour < BUSINESS.end && BUSINESS.days.includes(day)}
								/>
							))}
						</div>
					))}
				</div>
			</div>
		</div>
	);
}

function Legend({ className, label }: { className: string; label: string }) {
	return (
		<span className="flex items-center gap-1.5">
			<span className={`inline-block h-2.5 w-2.5 rounded-xs ${className}`} />
			{label}
		</span>
	);
}

export default function WeekGrid({
	subject,
	linkPeople = true,
	bare = false,
}: {
	subject?: Subject;
	linkPeople?: boolean;
	/** Inside a page section that already names it: no title of its own. */
	bare?: boolean;
}) {
	const m = getMessage();
	const filter = useRootStore(getFilterDetails);
	const pingStatus = useRootStore(getPingStatus);
	const week = useFetchWrapper<{ machines: WeekMachine[]; total: number }[]>();
	const [query, setQuery] = useState("");
	const [limit, setLimit] = useState(PAGE);

	useEffect(() => {
		if (!filter.timeLimit.start || !filter.timeLimit.end || pingStatus !== "success") return;
		week.fireRequest({
			body: JSON.stringify({
				...getFilterParamsForDashboard(filter),
				userName: subject?.userName,
				hostName: subject?.hostName,
			}),
			requestType: "POST",
			url: "/api/visibility/week",
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [filter, pingStatus, subject?.userName, subject?.hostName]);

	const data = Array.isArray(week.data) ? week.data[0] : undefined;
	const machines = useMemo(() => {
		const q = query.trim().toLowerCase();
		const all = data?.machines ?? [];
		return q ? all.filter((mm) => `${mm.userName} ${mm.hostName}`.toLowerCase().includes(q)) : all;
	}, [data, query]);
	const shown = machines.slice(0, limit);

	return (
		<Card>
			<CardHeader className="pb-2">
				{!bare && (
					<CardTitle className="flex items-center gap-2 text-sm font-medium">
						<Clock className="h-4 w-4 text-sky-500" />
						{m.VISIBILITY_WEEK_TITLE}
					</CardTitle>
				)}
				<p className="text-xs text-stone-500 dark:text-stone-400">{m.VISIBILITY_WEEK_NOTE}</p>
			</CardHeader>
			<CardContent>
				{pingStatus === "pending" || (!week.isFetched && week.isLoading) ? (
					<IntermediateState type="loading" classNames="h-40" />
				) : !data || data.machines.length === 0 ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.VISIBILITY_WEEK_EMPTY}</p>
				) : (
					<>
						<div className="mb-4 flex flex-wrap items-center gap-4 text-xs text-stone-500 dark:text-stone-400">
							<Legend className="bg-sky-500" label={m.VISIBILITY_WEEK_IN_USE} />
							<Legend className="bg-amber-500/70" label={m.VISIBILITY_WEEK_LOCKED} />
							<Legend className="bg-stone-400/50" label={m.VISIBILITY_WEEK_AWAY} />
							<Legend className="bg-stone-200/60 dark:bg-stone-800/40" label={m.VISIBILITY_WEEK_NOTHING} />
							<Legend className="ring-1 ring-inset ring-sky-400/50" label={m.VISIBILITY_WEEK_BUSINESS_HOURS} />
						</div>
						{data.machines.length > PAGE && (
							<Input
								value={query}
								onChange={(e) => {
									setQuery(e.target.value);
									setLimit(PAGE);
								}}
								placeholder={m.VISIBILITY_WEEK_FIND}
								className="mb-4 h-8 w-64 text-xs"
							/>
						)}
						<div className="flex flex-col gap-6">
							{shown.map((machine) => (
								<MachineWeek key={machine.collectorId} machine={machine} linkPeople={linkPeople} />
							))}
						</div>
						<div className="mt-4 flex flex-wrap items-center gap-3 border-t border-stone-200 pt-3 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
							<span className="tabular-nums">
								{m.VISIBILITY_WEEK_SHOWING(shown.length, query.trim() ? machines.length : data.total)}
							</span>
							{shown.length < machines.length && (
								<button type="button" className="underline underline-offset-2" onClick={() => setLimit((l) => l + PAGE)}>
									{m.VISIBILITY_WEEK_MORE}
								</button>
							)}
						</div>
					</>
				)}
			</CardContent>
		</Card>
	);
}
