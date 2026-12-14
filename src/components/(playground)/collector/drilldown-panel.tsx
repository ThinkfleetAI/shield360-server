"use client";

import { useEffect } from "react";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "@/components/ui/sheet";
import useFetchWrapper from "@/utils/hooks/useFetchWrapper";
import { getDisplayTimeZone } from "@/utils/date";
import { formatCompactNumber } from "@/components/(playground)/manage-dashboard/board-creator/utils/formatters";
import EntityLink from "@/components/(playground)/collector/entity-link";
import { ModuleTeaser, useCrossModuleLock } from "@/components/module-teaser";

const DRILLDOWN_API = "/api/visibility/drilldown";

// One row of the overview, opened.
//
// The same four answers whatever was clicked — who, which machine, what it
// relates to, and when — so the shape is learned once and reused.

export type DrilldownTarget = {
	kind: "model" | "project" | "tool" | "repository" | "app" | "service";
	value: string;
	tool?: string;
	title: string;
};

/** A figure the opener already knows, shown before the collector's answer. */
export type DrilldownFigure = { label: string; value: string; hint?: string };

type Slice = { label: string; primary: number; secondary?: number };

type Drilldown = {
	unit: "responses" | "hours";
	headline: {
		responses: number;
		outputTokens: number;
		inputTokens: number;
		cacheReadTokens: number;
		hours: number;
		machines: number;
		people: number;
	};
	byPerson: Slice[];
	byMachine: Slice[];
	related: { title: string; rows: Slice[] };
	overTime: { bucket: string; value: number }[];
};

function amount(value: number, unit: "responses" | "hours") {
	return unit === "hours"
		? `${Math.round(value * 10) / 10} h`
		: formatCompactNumber(value);
}

function Tile({ label, value }: { label: string; value: string }) {
	return (
		<div className="rounded-md border border-stone-200 px-3 py-2 dark:border-stone-800">
			<div className="text-xs text-stone-500 dark:text-stone-400">{label}</div>
			<div className="mt-0.5 font-semibold text-stone-900 dark:text-stone-100">
				{value}
			</div>
		</div>
	);
}

function SliceTable({
	title,
	rows,
	unit,
	linkKind,
}: {
	title: string;
	rows: Slice[];
	unit: "responses" | "hours";
	/** Rows that are people or computers link to their pages. */
	linkKind?: "person" | "computer";
}) {
	if (!title) return null;
	return (
		<section>
			<h3 className="mb-1 text-xs uppercase tracking-wide text-stone-400">{title}</h3>
			{rows.length === 0 ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">Nothing reported.</p>
			) : (
				<table className="w-full text-sm">
					<tbody>
						{rows.map((row) => (
							<tr
								key={row.label}
								className="border-b border-stone-100 last:border-0 dark:border-stone-900"
							>
								<td className="py-1.5 text-stone-700 dark:text-stone-200">
									{linkKind && row.label !== "—" ? <EntityLink kind={linkKind} name={row.label} /> : row.label}
								</td>
								<td className="py-1.5 text-right text-stone-500 dark:text-stone-400">
									{amount(row.primary, unit)}
								</td>
								{row.secondary === undefined ? null : (
									<td className="py-1.5 pl-4 text-right text-stone-400">
										{formatCompactNumber(row.secondary)} out
									</td>
								)}
							</tr>
						))}
					</tbody>
				</table>
			)}
		</section>
	);
}

export default function DrilldownPanel({
	target,
	window: timeWindow,
	subject,
	onClose,
	figures,
	children,
}: {
	target: DrilldownTarget | null;
	/** The dashboard's current filter, so the panel agrees with the page. */
	window: { start: string; end: string } | null;
	/** The person and computer the page is filtered to, applied here too. */
	subject?: { userName?: string; hostName?: string };
	onClose: () => void;
	// SHIELD: the Costs page opens a row with its money already known, and
	// puts the sessions behind it under the collector's answer.
	figures?: DrilldownFigure[];
	children?: React.ReactNode;
}) {
	const detail = useFetchWrapper<Drilldown[]>();
	// SHIELD: product modules — the collector's answer is Security's (its
	// discovery tier where that is open); without it the sheet shows a teaser
	// in its place, and the figures and sessions the page passed in.
	const locked = useCrossModuleLock(DRILLDOWN_API);

	useEffect(() => {
		if (!target || locked) return;
		detail.fireRequest({
			body: JSON.stringify({
				kind: target.kind,
				value: target.value,
				tool: target.tool,
				userName: subject?.userName,
				hostName: subject?.hostName,
				timezone: getDisplayTimeZone(),
				...(timeWindow ? { timeLimit: timeWindow } : {}),
			}),
			requestType: "POST",
			url: DRILLDOWN_API,
			responseDataKey: "data",
		});
		// fireRequest is stable per hook instance.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [
		locked,
		target?.kind,
		target?.value,
		target?.tool,
		timeWindow?.start,
		timeWindow?.end,
		subject?.userName,
		subject?.hostName,
	]);

	const data = Array.isArray(detail.data) ? detail.data[0] : null;
	const unit = data?.unit || "responses";
	const peak = Math.max(1, ...(data?.overTime || []).map((point) => point.value));

	return (
		<Sheet open={Boolean(target)} onOpenChange={(open) => !open && onClose()}>
			<SheetContent className={`w-full overflow-y-auto ${children ? "sm:max-w-3xl" : "sm:max-w-lg"}`}>
				{target ? (
					<>
						<SheetHeader>
							<SheetTitle>{target.value || "—"}</SheetTitle>
							<SheetDescription>
								{target.title}
								{target.tool ? ` · ${target.tool}` : ""}
							</SheetDescription>
						</SheetHeader>

						{figures && figures.length > 0 ? (
							<div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
								{figures.map((figure) => (
									<div key={figure.label} title={figure.hint}>
										<Tile label={figure.label} value={figure.value} />
									</div>
								))}
							</div>
						) : null}

						{locked ? <ModuleTeaser module={locked} what="drilldown" className="mt-4" /> : null}

						{data && !locked ? (
							<div className="mt-4 flex flex-col gap-4">
								<div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
									{unit === "responses" ? (
										<>
											<Tile label="Responses" value={formatCompactNumber(data.headline.responses)} />
											<Tile label="Output" value={formatCompactNumber(data.headline.outputTokens)} />
											<Tile label="Cache read" value={formatCompactNumber(data.headline.cacheReadTokens)} />
										</>
									) : (
										<Tile label="Hours" value={amount(data.headline.hours, "hours")} />
									)}
									<Tile label="People" value={String(data.headline.people)} />
									<Tile label="Machines" value={String(data.headline.machines)} />
								</div>

								<SliceTable title="By person" rows={data.byPerson} unit={unit} linkKind="person" />
								<SliceTable title="By machine" rows={data.byMachine} unit={unit} linkKind="computer" />
								<SliceTable
									title={data.related.title}
									rows={data.related.rows}
									unit={unit}
								/>

								<section>
									<h3 className="mb-1 text-xs uppercase tracking-wide text-stone-400">
										Over time
									</h3>
									{data.overTime.length === 0 ? (
										<p className="text-sm text-stone-500 dark:text-stone-400">
											Nothing reported.
										</p>
									) : (
										// A plain bar list rather than a chart: it reads the same at
										// four buckets as at forty, and needs no legend.
										<div className="flex flex-col gap-1">
											{data.overTime.map((point) => (
												<div key={point.bucket} className="flex items-center gap-2">
													<span className="w-28 shrink-0 text-xs text-stone-500 dark:text-stone-400">
														{point.bucket}
													</span>
													<span
														className="h-2 rounded-sm bg-stone-300 dark:bg-stone-600"
														style={{ width: `${Math.max(2, (point.value / peak) * 100)}%` }}
													/>
													<span className="text-xs text-stone-500 dark:text-stone-400">
														{amount(point.value, unit)}
													</span>
												</div>
											))}
										</div>
									)}
								</section>
							</div>
						) : locked ? null : (
							<p className="mt-6 text-sm text-stone-500 dark:text-stone-400">
								{detail.isLoading ? "Opening…" : "Nothing reported for this row."}
							</p>
						)}

						{children ? <div className="mt-4">{children}</div> : null}
					</>
				) : null}
			</SheetContent>
		</Sheet>
	);
}
